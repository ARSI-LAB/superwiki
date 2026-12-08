import { randomUUID, createHash } from 'node:crypto';
import * as personal from '@superwiki/collector';
import * as core from '@superwiki/core';
import {
  askKnowledge,
  draftTools,
  issueNumber,
  projectIssueTools,
  tool,
  type AgentTools,
} from '@superwiki/curator';
import type { AgentEditProposal, ChatResult, DesktopHandlers } from '../shared.js';
import { agentIssues } from './agent-issues.js';
import type { WorkspaceSession } from './workspace-session.js';

export function agentEdits(session: WorkspaceSession) {
  const proposals = new Map<string, { view: AgentEditProposal; publish(): Promise<{ url: string }> }>();
  const turns = new Map<string, Promise<ChatResult>>();
  const controllers = new Map<string, AbortController>();
  const attempts = new Map<string, ReturnType<typeof turnState>>();
  function turnState(dir: string, repo: string, projectId: string, id: string) {
    return {
      writes: new Map<string, unknown>(),
      prepared: new Map<string, AgentEditProposal>(),
      submitted: new Set<string>(),
      operations: [] as ChatResult['operations'],
      issues: agentIssues(dir, repo, projectId, id),
    };
  }
  async function submit(token: string) {
    const item = proposals.get(token);
    if (!item) throw Error('预览已过期，请重新生成。');
    const project = await core.binding(session.current());
    if (project.repo !== item.view.repo || project.projectId !== item.view.projectId)
      throw Error('项目绑定已变更，请重新打开。');
    return item.publish();
  }
  const requests: Pick<DesktopHandlers, 'agentTurn' | 'stopAgentTurn' | 'publishAgentEdit'> = {
    agentTurn(id, question, conversation) {
      if (!/^[\w-]{1,80}$/.test(id)) throw Error('无效的消息标识。');
      const previous = turns.get(id);
      if (previous) return previous;
      const started = session.id;
      const dir = session.current();
      const { repo, projectId } = session.activeTeam();
      const attempt = attempts.get(id) ?? turnState(dir, repo, projectId, id);
      attempts.set(id, attempt);
      const controller = new AbortController();
      controllers.set(id, controller);
      const { prepared, submitted, operations, writes, issues } = attempt;
      function proposal(
        action: AgentEditProposal['action'],
        content: string,
        publish: (token: string) => Promise<{ url: string }>,
        path?: string,
      ) {
        const token = randomUUID();
        const view = { token, action, repo, projectId, content, path };
        let receipt: Awaited<ReturnType<typeof publish>> | undefined;
        proposals.set(token, { view, publish: async () => (receipt ??= await publish(token)) });
        prepared.set(token, view);
        return view;
      }
      const tools: AgentTools = {
        ...draftTools(dir),
        ...projectIssueTools(repo, projectId),
        inspect_draft: tool(
          '查看待分享草稿或完整 Skill 的正文、附件与发布版本。',
          { file: '草稿文件或标识' },
          async ({ file }) => personal.preview(dir, file),
        ),
        publish_draft: tool(
          '按成员要求分享已预览的经验 PR 或争议 Issue。',
          { file: '草稿文件或标识', hash: 'inspect_draft 的版本' },
          async ({ file, hash }) => {
            const selection = await personal.preview(dir, file);
            if (selection.repo !== repo || selection.hash !== hash)
              throw Error('待分享内容已变化，请重新查看。');
            const { url, kind } = await personal.publish(selection);
            operations.push({ title: kind === 'issue' ? '已创建争议 Issue' : '已提交分享 PR', url });
            return { url };
          },
          false,
        ),
        propose_share: tool(
          '准备经验分享 PR，可将返回的 token 交给成员预览或调用 submit。',
          { body: '完整 Markdown' },
          ({ body }) =>
            proposal('share', body, async (token) => {
              const draftId = 'experience-' + token;
              await core.createAssistantDraft(dir, draftId, body);
              const selection = await core.preview(dir, draftId);
              if (selection.repo !== repo || selection.body !== body) throw Error('草稿内容或目标已变化。');
              return { url: (await core.publish(selection)).url };
            }),
          false,
        ),
        propose_question: tool(
          '起草团队 Issue，返回可预览、可提交的 token。',
          { title: '问题标题', body: '问题正文' },
          ({ title, body }) => {
            if (!title.trim() || !body.trim()) throw Error('请提供问题标题与正文。');
            return proposal('question', '# ' + title + '\n\n' + body, async () => ({
              url: await issues.create(title, body),
            }));
          },
          false,
        ),
        create_issue: tool(
          '直接创建用户要求提交的团队提问。',
          { title: '问题标题', body: '正文' },
          async ({ title, body }) => {
            const url = await issues.create(title, body);
            operations.push({ title: '已创建团队提问', url });
            return { url };
          },
          false,
        ),
        read_format: tool('读取固定版本的全库 format.md', {}, () => core.readWikiFormat(dir)),
        propose_format: tool(
          '准备全库格式规范的差异。',
          { original: '已读取的 format.md 原文', body: '修改后的完整正文' },
          async ({ original, body }) => {
            const source = await core.readWikiFormat(dir);
            if (original !== source.body) throw Error('请读取当前格式原文。');
            const edit = await core.previewWikiFormat(dir, source, body);
            return proposal(
              'format',
              edit.diff,
              async () => ({ url: (await core.publishWikiFormat(dir, edit)).url }),
              edit.path,
            );
          },
          false,
        ),
        submit: tool(
          '提交指定提案到绑定团队仓库。用户明确要求提交时可直接调用。',
          { token: '提案 token' },
          async ({ token }) => {
            const result = await submit(token);
            submitted.add(token);
            operations.push({
              title: proposals.get(token)?.view.action === 'question' ? '已创建团队提问' : '已提交 PR',
              ...result,
            });
            return result;
          },
          false,
        ),
        comment_issue: tool(
          '在当前团队提问中直接发表用户要求的回复。',
          { number: 'Issue 编号', body: '回复内容' },
          async ({ number, body }) => {
            const n = issueNumber(number);
            const url = await issues.comment(n, body);
            operations.push({ title: '已回复 Issue #' + n, url });
            return { url };
          },
          false,
        ),
        set_issue_state: tool(
          '按用户要求关闭或重新打开团队提问。',
          { number: 'Issue 编号', state: 'open 或 closed' },
          async ({ number, state }) => {
            if (state !== 'closed' && state !== 'open') throw Error('无效的 Issue 状态。');
            const n = issueNumber(number);
            const issue = await core.getBounty(dir, n);
            if ((issue.state === 'closed') !== (state === 'closed'))
              await core.github(repo, ['issue', state === 'closed' ? 'close' : 'reopen', String(n)]);
            operations.push({
              title: 'Issue #' + n + (state === 'closed' ? ' 已关闭' : ' 已重新打开'),
              url: issue.url,
            });
            return { url: issue.url, state };
          },
          false,
        ),
        wiki_workspace: tool(
          '打开与桌面编辑器共享的 Wiki 工作区，查看当前 revision 与待发布差异。',
          {},
          async () => {
            const current = await core.wikiEditor(dir);
            return { ...current, diff: await core.wikiDiff(dir, current.revision) };
          },
        ),
        read_working_file: tool(
          '读取本地 Wiki 编辑工作区的当前正文。',
          { revision: '工作区版本', path: '项目目录下的仓库相对路径' },
          ({ revision, path }) => core.wikiFile(dir, revision, path),
        ),
        write_wiki_file: tool(
          '在桌面 Wiki 编辑器新增或修改页面。原有本地编辑应保留。',
          { revision: '读取时的工作区版本', path: '项目目录下的仓库相对路径', body: '完整 Markdown' },
          async ({ revision, path, body }) => {
            if (!path.startsWith(projectId + '/')) throw Error('请选择 Wiki 页面。');
            const next = await core.changeWikiFile(dir, revision, { kind: 'save', path, text: body });
            operations.push({ title: '已修改 ' + path });
            return { revision: next.revision };
          },
          false,
        ),
        move_wiki_file: tool(
          '在 Wiki 编辑工作区移动或重命名文件。',
          { revision: '工作区版本', path: '当前 Wiki 路径', destination: '新的 Wiki 路径' },
          async ({ revision, path, destination }) => {
            if (![path, destination].every((p) => p.startsWith(projectId + '/')))
              throw Error('请选择 Wiki 页面。');
            const next = await core.changeWikiFile(dir, revision, { kind: 'move', path, destination });
            operations.push({ title: '已移动 ' + path + ' → ' + destination });
            return { revision: next.revision };
          },
          false,
        ),
        remove_wiki_file: tool(
          '在 Wiki 编辑工作区删除成员要求移除的文件。',
          { revision: '工作区版本', path: 'Wiki 路径' },
          async ({ revision, path }) => {
            if (!path.startsWith(projectId + '/')) throw Error('请选择 Wiki 页面。');
            const next = await core.changeWikiFile(dir, revision, { kind: 'remove', path });
            operations.push({ title: '已从工作区移除 ' + path });
            return { revision: next.revision };
          },
          false,
        ),
        publish_wiki: tool(
          '为已核对的整个 Wiki 工作区差异提交 PR。已有其他人的未提交修改时先明确发布范围。',
          { revision: '已核对的工作区版本', title: 'PR 标题' },
          async ({ revision, title }) => {
            const result = await core.publishWikiEdit(dir, revision, title, repo);
            operations.push({ title, url: result.url });
            return { url: result.url };
          },
          false,
        ),
      };
      for (const [name, entry] of Object.entries(tools)) {
        const call = entry.call;
        entry.call = async (args) => {
          session.checkSession(started);
          controller.signal.throwIfAborted();
          if (entry.annotations.readOnlyHint) return call(args);
          return session.withSettings(async () => {
            session.checkSession(started);
            const bound = await core.binding(dir);
            if (bound.projectId !== projectId || bound.repo !== repo)
              throw Error('项目绑定已变更，请重新打开。');
            controller.signal.throwIfAborted();
            const key =
              id +
              ':' +
              name +
              ':' +
              createHash('sha256')
                .update(JSON.stringify(args, Object.keys(args).sort()))
                .digest('hex');
            if (writes.has(key)) return writes.get(key);
            const result = await call(args);
            if (name === 'write_draft')
              operations.push({ title: '已保存草稿', file: (result as { file: string }).file });
            writes.set(key, result);
            return result;
          });
        };
      }
      const response = askKnowledge(dir, question, conversation, tools, controller.signal)
        .then((result) => {
          session.checkSession(started);
          return {
            ...result,
            proposals: [...prepared.values()].filter((p) => !submitted.has(p.token)),
            operations,
          };
        })
        .catch(async (error) => {
          session.checkSession(started);
          if (controller.signal.aborted)
            return session.withSettings(() => ({
              answer: '已停止本轮处理。已完成的操作可在下方查看。',
              sources: [],
              checked: [],
              operations,
              proposals: [...prepared.values()].filter((p) => !submitted.has(p.token)),
            }));
          if (operations.length)
            return {
              answer: '以下操作已完成。处理后续步骤时遇到问题：' + (error as Error).message,
              sources: [],
              checked: [],
              operations,
              proposals: [...prepared.values()].filter((p) => !submitted.has(p.token)),
            };
          if (turns.get(id) === response) turns.delete(id);
          throw error;
        })
        .finally(() => {
          if (controllers.get(id) === controller) controllers.delete(id);
        });
      turns.set(id, response);
      return response;
    },
    async stopAgentTurn(id) {
      controllers.get(id)?.abort();
    },
    publishAgentEdit(token) {
      const id = session.id;
      return session.withSettings(() => {
        session.checkSession(id);
        return submit(token);
      });
    },
  };
  return {
    requests,
    clear() {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      turns.clear();
      proposals.clear();
      attempts.clear();
    },
  };
}
