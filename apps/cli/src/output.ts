type Result = Record<string, unknown>;
function printable(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}
export function human(command: string, value: unknown): string {
  const result = value as Result;
  switch (command) {
    case 'wiki init':
      return `团队知识库已初始化 · ${result.repo}\n\n安装桌面客户端并接入\n${result.desktopPrompt}\n\n仅使用 CLI 接入\n${result.prompt}`;
    case 'project status': {
      const snapshot = result.snapshot as Result | null;
      return [
        `团队仓库  ${result.repo}`,
        `项目  ${result.projectDir}`,
        `成员  ${result.memberLogin || '只读接入'}`,
        `知识版本  ${snapshot?.commit ?? '尚未同步'}`,
        snapshot?.stale && '上次同步使用了离线缓存',
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'project join': {
      const snapshot = result.snapshot as Result;
      return `已加入 ${result.repo}\n项目  ${result.projectDir}${result.memberDir ? '\n个人目录  ' + result.memberDir : ''}\nSkill  ${result.skillPath}\n知识版本  ${snapshot.commit}\n索引  ${snapshot.root}/index.md`;
    }
    case 'member share-profile':
      return '个人首页 PR · ' + result.url;
    case 'wiki sync':
      return `${result.stale ? '使用上次成功同步的知识快照' : '知识已同步'} · ${result.repo}\n版本  ${result.commit}\n目录  ${result.root}\n同步时间  ${result.syncedAt}`;
    case 'wiki search': {
      const { snapshot, entries } = value as {
        snapshot: { repo: string; commit: string; stale: boolean };
        entries: { title: string; url: string }[];
      };
      return [
        `知识快照 · ${snapshot.repo} @ ${snapshot.commit}`,
        snapshot.stale && '上次同步使用了离线缓存',
        ...entries.map((entry) => entry.title + '\n  ' + entry.url),
        !entries.length && '没有匹配的正式知识条目',
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'draft list': {
      const { drafts } = value as { drafts: { title: string; file: string }[] };
      return drafts.length
        ? drafts.map((draft) => draft.title + '\n  ' + draft.file).join('\n')
        : '没有待分享的草稿';
    }
    case 'draft preview': {
      const pr = result.pr as Result | undefined;
      const details = pr ? '\nPR 标题  ' + pr.title + '\nPR 说明  ' + pr.body + '\n新增路径  ' + pr.path : '';
      return `目标仓库  ${result.repo}${details}\n草稿  ${result.id}\nSHA-256  ${result.hash}\n\n${result.files ? printable(result.files) : result.body}`;
    }
    case 'draft publish':
      return `分享 PR #${result.number} · ${result.repo}\n${result.url}`;
    case 'member activity': {
      const items = result.items as Result[];
      const lines = items.map(
        (i) => `· ${i.title}  [${i.state}]\n  ${i.next}\n  ${i.entryUrl ?? i.url ?? ''}`,
      );
      return [
        result.stale ? '活动暂未刷新' : '项目活动',
        result.error,
        ...lines,
        items.length ? '' : '尚无活动记录',
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'question list':
      return (
        [
          ...(result.items as Result[]).map((i) => `#${i.number}  ${i.title}  [${i.state}]`),
          result.limited && '仅显示最近 100 条问题',
        ]
          .filter(Boolean)
          .join('\n') || '暂无团队问题'
      );
    case 'question show':
      return [
        `#${result.number}  ${result.title}  [${result.state}]`,
        result.body,
        result.recentReply,
        result.next,
        result.url,
      ]
        .filter(Boolean)
        .join('\n');
    case 'question create':
      return '团队问题已创建 · ' + result.url;
    case 'curator':
      if (result.requested)
        return `已请求本机 Curator ${result.requested === 'stop' ? '停止' : result.requested === 'dreaming' ? '整理 Wiki' : '补扫'} · ${result.repo}`;
      return [
        `Curator · ${result.repo ?? ''}`,
        result.running ? `运行中 · PID ${result.pid}` : '本轮已结束或进程未启动',
        (result.dreaming as Result | undefined)?.summary,
        result.lastError,
        result.logFile,
      ]
        .filter(Boolean)
        .join('\n');
    default:
      return printable(result);
  }
}
