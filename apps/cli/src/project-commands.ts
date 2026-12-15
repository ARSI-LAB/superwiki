import * as personal from '@superwiki/collector';
import { readFile } from 'node:fs/promises';
import * as core from '@superwiki/core';
import { defineCommand } from './command.js';

export const projectCommands = [
  defineCommand({
    name: 'task list',
    description: '查看我的待办和团队待办',
    async run({ project }) {
      const result = await core.listActivity(project);
      return {
        mine: result.items.filter((i) => i.myAction),
        team: result.teamTasks ?? [],
        stale: result.stale,
        error: result.error,
      };
    },
    format({ mine, team, stale, error }) {
      const describe = (i: core.ActivityItem) =>
        (i.kind === 'submission' ? 'PR' : 'Issue') + ' #' + i.number + ' ' + i.title + '  ' + i.url;
      return [
        stale ? '活动暂未刷新 ' + error : '',
        '我的待办（' + mine.length + '）',
        ...mine.map(describe),
        '团队待办（' + team.length + '）',
        ...team.map(describe),
      ]
        .filter(Boolean)
        .join('\n');
    },
  }),
  ...(['claim', 'release', 'finish', 'transfer'] as const).map((action) =>
    defineCommand({
      name: 'task ' + action,
      argument: '<编号>',
      description: {
        claim: '认领团队待办',
        release: '退出人工分派',
        finish: '已回复，交回自动处理',
        transfer: '转交其他成员',
      }[action],
      requiredFlags: action === 'transfer' ? ['to'] : [],
      run: ({ project, argument, values }) => core.changeTask(project, Number(argument), action, values.to),
      format: (r) =>
        '已更新 #' + r.number + ' · ' + (r.human ? r.owners.join('、') || '等待认领' : '自动处理'),
    }),
  ),

  defineCommand({
    name: 'project join',
    requiredFlags: ['project-id'],
    flags: ['keep-local-skill'],
    argument: '<owner/repo>',
    description: '按 --project-id 绑定 Wiki 项目，安装 Skill 并同步',
    run: ({ project, argument, values }) =>
      core.join(project, argument, core.projectId(values['project-id']), values['keep-local-skill']),
    format(result) {
      const { snapshot } = result;
      return `已加入 ${result.repo} / ${result.projectId}\n项目  ${result.projectDir}${result.memberDir ? '\n个人目录  ' + result.memberDir : ''}\nSkill  ${result.skillPath}${result.preservedSkillFiles.length ? '\n已保留本地 Skill 文件  ' + result.preservedSkillFiles.join('、') : ''}\n知识版本  ${snapshot.commit}\n索引  ${snapshot.root}/PROJECT.md`;
    },
  }),
  defineCommand({
    name: 'project status',
    description: '查看当前检出、成员和知识快照',
    run: ({ project }) => core.getProject(project),
    format(result) {
      const { snapshot } = result;
      return [
        `团队仓库  ${result.repo} / ${result.projectId}`,
        `项目  ${result.projectDir}`,
        `成员  ${result.memberLogin || '接入未完成'}`,
        `知识版本  ${snapshot?.commit ?? '尚未同步'}`,
        snapshot?.stale && '上次同步使用了离线缓存',
      ]
        .filter(Boolean)
        .join('\n');
    },
  }),
  defineCommand({
    name: 'wiki projects',
    globalFlags: ['json', 'help', 'version'],
    argument: '<owner/repo>',
    description: '列出 Wiki 可绑定的项目',
    run: ({ argument }) => core.listWikiProjects(argument),
    format: (rows) =>
      rows.length
        ? rows.map((p) => p.id + '  ' + p.title).join('\n')
        : '知识库中还没有项目。维护者可以用 superwiki wiki add-project 添加项目。',
  }),
  defineCommand({
    name: 'wiki add-project',
    requiredFlags: ['project-id'],
    globalFlags: ['json', 'help', 'version'],
    argument: '<owner/repo>',
    flags: ['title'],
    description: '在现有 Wiki 创建项目',
    run: ({ argument, values }) =>
      core.addWikiProject(argument, core.projectId(values['project-id']), values.title),
    format: (r) =>
      '已创建项目 ' +
      r.title +
      '\n在本地代码目录执行 superwiki project join ' +
      r.repo +
      ' --project-id ' +
      r.projectId,
  }),
  defineCommand({
    name: 'wiki init',
    globalFlags: ['json', 'help', 'version'],
    argument: '<owner/repo>',
    description: '初始化团队 Wiki 仓库的公共文件',
    run: ({ argument }) => core.init(argument),
    format(result) {
      return `团队知识库已初始化 · ${result.repo}\n添加项目  superwiki wiki add-project ${result.repo} --project-id <项目标识>\n\n安装桌面客户端并接入\n${result.desktopPrompt}\n\n仅使用 CLI 接入\n${result.prompt}`;
    },
  }),
  defineCommand({
    name: 'wiki sync',
    description: '同步正式知识快照',
    flags: ['from-agent'],
    run: ({ project, values }) => core.sync(project, values['from-agent']),
    format(result) {
      return `${result.stale ? '使用上次成功同步的知识快照' : '知识已同步'} · ${result.repo} / ${result.projectId}\n版本  ${result.commit}\n目录  ${result.root}\n同步时间  ${result.syncedAt}${result.syncError ? '\n同步失败  ' + result.syncError + '\n重试  superwiki wiki sync' : ''}`;
    },
  }),
  defineCommand({
    name: 'wiki search',
    argument: '<关键词>',
    flags: ['limit'],
    description: '搜索团队知识和成员经验并返回固定版本链接',
    async run({ project, argument, values }) {
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
        throw new core.SuperWikiError('INVALID_ARGUMENT', '--limit 需要填写正整数。');
      const { snapshot, entries } = await core.listKnowledge(project, argument.trim());
      return {
        snapshot,
        entries: entries.slice(0, limit).map((entry) => core.knowledgeSource(snapshot, entry)),
        ...(limit !== undefined && entries.length > limit && { total: entries.length }),
      };
    },
    format(result) {
      const { snapshot, entries, total } = result;
      return [
        `知识快照 · ${snapshot.repo} @ ${snapshot.commit}`,
        snapshot.stale && '上次同步使用了离线缓存',
        total && `显示前 ${entries.length} 条，共 ${total} 条`,
        ...entries.map((entry) => entry.title + '\n  ' + entry.url),
        !entries.length && '没有匹配的正式知识条目',
      ]
        .filter(Boolean)
        .join('\n');
    },
  }),
  defineCommand({
    name: 'draft list',
    description: '列出待分享的 Markdown 和 Skill',
    async run({ project }) {
      const { drafts, warnings } = await personal.draftListing(project);
      return {
        ...(warnings.length && { warnings }),
        drafts: drafts.map(({ id, title, file }) => ({ id, title, file })),
      };
    },
    format(result) {
      const { drafts } = result;
      return [
        drafts.length
          ? drafts.map((draft) => draft.title + '\n  ' + draft.file).join('\n')
          : '没有待分享的草稿',
        ...(result.warnings ?? []),
      ].join('\n');
    },
  }),
  defineCommand({
    name: 'draft preview',
    argument: '<文件、目录或变更组 ID>',
    description: '预览目标仓库和分享内容',
    run: ({ project, argument }) => personal.previewForPublish(project, argument),
    format(result) {
      const { pr } = result;
      const channel = pr?.kind === 'issue' ? 'Issue' : 'PR';
      const details = pr
        ? '\n' + channel + ' 标题  ' + pr.title + '\n' + channel + ' 说明  ' + pr.body + '\n目标  ' + pr.path
        : '';
      return `目标仓库  ${result.repo}${details}\n草稿  ${result.id}\nSHA-256  ${result.hash}\n\n${result.changes?.length ? result.changes.map((c) => c.path + '\n' + c.reason + '\n修改前\n' + (c.before ?? '（尚未归档）') + (c.localBefore ? '\n本地原稿\n' + c.localBefore : '') + '\n修改后\n' + (c.after ?? '（撤回）')).join('\n\n') : result.files ? JSON.stringify(result.files, null, 2) : result.body}`;
    },
  }),
  defineCommand({
    name: 'draft publish',
    argument: '<文件、目录或变更组 ID>',
    description: '分享已确认的经验或争议',
    run: ({ project, argument }) => personal.publish(project, argument),
    format(result) {
      return `分享 ${result.kind === 'issue' ? 'Issue' : 'PR'} #${result.number} · ${result.repo}\n${result.url}`;
    },
  }),
  defineCommand({
    name: 'member activity',
    description: '查看个人分享和团队问题动态',
    run: ({ project }) => core.listActivity(project),
    format(result) {
      const { items } = result;
      const lines = items.map(
        (i) => `· ${i.title}  [${i.state}]\n  ${i.next}\n  ${i.entryUrl ?? i.url ?? ''}`,
      );
      return [
        result.stale ? '活动暂未刷新' : '项目活动',
        result.error,
        result.limited && '历史记录已截断，可按编号运行 superwiki question show 查看更早的问题。',
        ...lines,
        items.length ? '' : '尚无活动记录',
      ]
        .filter(Boolean)
        .join('\n');
    },
  }),
  defineCommand({
    name: 'member share-profile',
    description: '创建分享个人首页的 PR',
    run: ({ project }) => core.shareProfile(project),
    format(result) {
      return '个人首页 PR · ' + result.url;
    },
  }),
  defineCommand({
    name: 'question list',
    description: '查看团队问题',
    run: ({ project }) => core.listBounties(project),
    format(result) {
      return (
        [
          ...result.items.map((i) => `#${i.number}  ${i.title}  [${i.state}]`),
          result.limited && '历史记录最多显示 100 条，另含开放的人工待办',
        ]
          .filter(Boolean)
          .join('\n') || '暂无团队问题'
      );
    },
  }),
  defineCommand({
    name: 'question show',
    argument: '<编号>',
    description: '查看问题正文、最近回复和处理状态',
    run: ({ project, argument }) => core.getBounty(project, Number(argument)),
    format(result) {
      return [
        `#${result.number}  ${result.title}  [${result.state}]`,
        result.body,
        result.recentReply,
        result.next,
        result.url,
      ]
        .filter(Boolean)
        .join('\n');
    },
  }),
  defineCommand({
    name: 'question create',
    argument: '<JSON 文件>',
    description: '确认将文件中的 title 和自由格式的 body 发布为团队 Issue',
    async run({ project, argument }) {
      const source = await readFile(argument, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT')
          throw new core.SuperWikiError('INVALID_ARGUMENT', '问题文件不存在，请检查路径：' + argument);
        throw new core.SuperWikiError('INVALID_ARGUMENT', '无法读取问题文件，请检查路径与权限：' + argument);
      });
      let draft;
      try {
        draft = JSON.parse(source.replace(/^\uFEFF/, ''));
      } catch {
        throw new core.SuperWikiError('INVALID_ARGUMENT', '问题文件 JSON 语法无效：' + argument);
      }
      if (
        typeof draft?.title !== 'string' ||
        !draft.title.trim() ||
        typeof draft.body !== 'string' ||
        !draft.body.trim()
      )
        throw new core.SuperWikiError('INVALID_ARGUMENT', '问题文件需要非空文本字段 title 和 body。');
      return { url: await core.createBounty(project, draft) };
    },
    format(result) {
      return '团队问题已创建 · ' + result.url;
    },
  }),
];
