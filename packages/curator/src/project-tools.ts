import {
  createAssistantDraft,
  hasLabel,
  projectIssue,
  tool,
  github,
  knowledgeSource,
  trackWikiUsage,
  type KnowledgeSource,
  type Project,
  type Snapshot,
  type WorkSnapshot,
} from '@superwiki/core';
import { knowledgeMatch, searchKnowledge } from '@superwiki/core/wiki-links';
import { listDrafts, readDraft, saveDraft } from '@superwiki/collector';
import { digest } from './runtime-files.js';

export function draftTools(dir: string, changed = new Set<string>()) {
  const observed = new Map<string, string>();
  return {
    list_drafts: tool('列出成员的待分享草稿。', {}, async () =>
      (await listDrafts(dir)).map(({ file, title }) => ({ file, title })),
    ),
    read_draft: tool('读取一份待分享草稿，取得编辑版本。', { file: '草稿文件或标识' }, async ({ file }) => {
      const draft = await readDraft(dir, file);
      const version = digest(draft.body);
      observed.set(draft.file, version);
      return { ...draft, version };
    }),
    write_draft: tool(
      '直接新建或修订本地草稿。已有草稿请保留成员编辑。',
      {
        file: '新草稿用稳定的英文标识，已有草稿用读取时的 file',
        body: '完整 Markdown',
        version: '新建用空串，修改用 read_draft 返回的版本',
      },
      async ({ file, body, version }) => {
        if (!body.trim()) throw Error('草稿不能为空。');
        if (version) {
          const current = await readDraft(dir, file);
          if (current.body === body) return { file: current.file, version: digest(body) };
          if (observed.get(current.file) !== version || digest(current.body) !== version)
            throw Error('草稿已变化，请重新读取。');
          await saveDraft(dir, current.file, body, current.body);
        } else if (!(await createAssistantDraft(dir, file, body))) {
          if ((await readDraft(dir, file)).body !== body) throw Error('草稿已存在，请读取后合并。');
          return { file, version: digest(body) };
        }
        const updated = await readDraft(dir, file);
        observed.set(updated.file, digest(body));
        changed.add(updated.file);
        return { file: updated.file, version: digest(body) };
      },
      false,
    ),
  };
}

// Offsets are UTF-16 code units. A supplementary code point spans two of them.
function splitsCodePoint(text: string, offset: number) {
  return (text.codePointAt(offset - 1) ?? 0) > 0xffff;
}

const wikiPageSize = 16000;

function readStart(body: string, query: string) {
  if (body.length <= wikiPageSize || !query.trim()) return 0;
  const hit = knowledgeMatch(body, query)?.start ?? -1;
  if (hit < 0 || hit + query.length <= wikiPageSize || hit >= body.length) return 0;
  // Include the lead-in to a deep match without reading every preceding page.
  const start = Math.max(0, hit - 400);
  return splitsCodePoint(body, start) ? start - 1 : start;
}

export function wikiTools(
  project: Project,
  load: () => Promise<{
    snapshot: Pick<Snapshot, 'repo' | 'projectId' | 'commit' | 'stale'>;
    entries: { path: string; title: string; body: string }[];
  }>,
  checked = new Map<string, KnowledgeSource>(),
) {
  async function loadCatalog() {
    const { snapshot, entries } = await load();
    return { snapshot, entries, catalog: new Map(entries.map((entry) => [entry.path, entry])) };
  }
  let pending: ReturnType<typeof loadCatalog> | undefined;
  const getCatalog = () =>
    (pending ??= loadCatalog().catch((error) => {
      pending = undefined;
      throw error;
    }));
  const track = <T extends { stale: boolean }>(call: () => Promise<T>) =>
    trackWikiUsage(project, 'assistant', call);
  return {
    search_wiki: tool(
      '在固定版本 Wiki 搜索，空查询列目录，可换关键词或分页。长文命中附带 readOffset 时可直接从该位置阅读。',
      { query: '关键词或路径', offset: '结果起点，首次填 0' },
      ({ query, offset }) =>
        track(async () => {
          const { entries, snapshot } = await getCatalog();
          const start = Number(offset);
          if (!Number.isSafeInteger(start) || start < 0) throw Error('无效的起点。');
          const matches = searchKnowledge(entries, query);
          return {
            commit: snapshot.commit,
            stale: snapshot.stale,
            matches: matches.slice(start, start + 50).map(({ path, title, body }) => {
              const readOffset = readStart(body, query);
              return readOffset ? { path, title, readOffset } : { path, title };
            }),
            nextOffset: start + 50 < matches.length ? start + 50 : null,
          };
        }),
    ),
    read_wiki: tool(
      '读取 Wiki 正文、固定引用和后续分页位置。',
      { path: '搜索结果的 path', offset: '字符起点，可用搜索返回的 readOffset，默认填 0' },
      ({ path, offset }) =>
        track(async () => {
          const { catalog, snapshot } = await getCatalog();
          const entry = catalog.get(path);
          const start = Number(offset);
          if (
            !entry ||
            !Number.isSafeInteger(start) ||
            start < 0 ||
            (start !== 0 && start >= entry.body.length) ||
            splitsCodePoint(entry.body, start)
          )
            throw Error('路径或读取位置无效。');
          let end = Math.min(start + wikiPageSize, entry.body.length);
          if (splitsCodePoint(entry.body, end)) end--;
          const source = knowledgeSource(snapshot, entry);
          // Empty files can be opened at offset zero but supply no text to cite.
          if (entry.body.length) checked.set(path, source);
          return {
            ...source,
            stale: snapshot.stale,
            text: entry.body.slice(start, end),
            nextOffset: end < entry.body.length ? end : null,
          };
        }),
    ),
  };
}
export function issueNumber(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw Error('请输入有效的 Issue 编号。');
  return number;
}
export function projectIssueTools(repo: string, projectId: string) {
  const isQuestion = (issue: WorkSnapshot) => hasLabel(issue, 'bounty') && projectIssue(issue, projectId);
  return {
    search_issues: tool(
      '按 GitHub 查询搜索团队提问，可以使用关键词、状态或编号。',
      { query: '查询；空串列出最近的提问' },
      async ({ query }) => {
        const issues: (WorkSnapshot & { title: string; url: string })[] = JSON.parse(
          await github(repo, [
            'issue',
            'list',
            '--state',
            'all',
            '--label',
            'bounty',
            '--label',
            'project:' + projectId,
            ...(query ? ['--search', query] : []),
            '--json',
            'number,title,url,state,labels',
          ]),
        );
        return issues
          .filter(isQuestion)
          .map(({ number, title, url, state }) => ({ number, title, url, state }));
      },
    ),
    read_issue: tool('查看绑定仓库的团队提问和讨论。', { number: 'Issue 编号' }, async ({ number }) => {
      const n = issueNumber(number);
      const issue = JSON.parse(
        await github(repo, [
          'issue',
          'view',
          String(n),
          '--json',
          'number,title,url,body,state,assignees,comments,labels',
        ]),
      );
      if (!isQuestion(issue)) throw Error('请选择当前项目的团队提问。');
      return issue;
    }),
  };
}
