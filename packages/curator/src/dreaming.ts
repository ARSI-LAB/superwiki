import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assetsRoot,
  repositoryFileUrl,
  commitGitTree,
  git,
  isMemberInbox,
  readGitBlobs,
  readWikiTree,
  validWikiSegment,
  writeGitTree,
} from '@superwiki/core';
import { runCodex } from './agent.js';
import { checkout } from './repository.js';
import { discussion } from './bounty.js';
import type { Host } from './github.js';
import { digest, readJson, storeJson } from './state.js';

interface Decision {
  summary: string;
  edits: { path: string; body: string }[];
  questions: { title: string; body: string }[];
}
export interface DreamReport {
  commit: string;
  remaining?: string[];
  discussionVersion: string;
  summary: string;
}
export async function readDreamReport(root: string) {
  const saved = await readJson<DreamReport & { handoff?: string }>(join(root, 'dreaming.json'));
  if (!saved || saved.handoff) return;
  const { commit, remaining, summary, discussionVersion } = saved;
  return { commit, remaining, summary, discussionVersion };
}
const string = { type: 'string' };
export async function askDreaming(context: unknown) {
  return runCodex<Decision>(
    await readFile(join(assetsRoot(), 'curator/dreaming.md'), 'utf8'),
    {
      summary: string,
      questions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: { title: string, body: string },
          required: ['title', 'body'],
        },
      },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['path', 'body'],
          properties: { path: string, body: string },
        },
      },
    },
    context,
  );
}
export async function dream(
  repo: string,
  root: string,
  host: Pick<Host, 'meta' | 'login' | 'otherBounties' | 'comments' | 'createQuestion'>,
  manual: boolean,
  decide = askDreaming,
): Promise<DreamReport> {
  const dir = join(root, 'dreaming-git'),
    file = join(root, 'dreaming.json');
  const meta = await host.meta();
  const base = await checkout(dir, meta);
  const outbox = join(root, 'dreaming-questions.json');
  const deliver = async (questions: Decision['questions']) => {
    for (const question of questions) {
      const marker = '<!-- superwiki:dream-question ' + digest(question) + ' -->';
      const existing = await host.otherBounties(question.title);
      if (!existing.some((issue) => issue.body?.includes(marker))) {
        await host.createQuestion(question.title, question.body + '\n\n' + marker);
      }
    }
    await rm(outbox, { force: true });
  };
  const waiting = await readJson<Decision['questions']>(outbox);
  if (waiting) await deliver(waiting);
  const previous = await readDreamReport(root);
  const issues = await host.otherBounties('');
  const discussionVersion = digest(
    issues.map(({ number, title, state, updated_at, comments }) => [
      number,
      title,
      state,
      updated_at,
      comments,
    ]),
  );
  if (
    !manual &&
    previous?.commit === base &&
    previous.discussionVersion === discussionVersion &&
    !previous.remaining?.length
  )
    return previous;
  const discussions = [];
  let budget = 120000;
  for (const issue of issues) {
    const detailLimit = Math.min(8000, budget);
    const body = (issue.body ?? '').slice(0, detailLimit);
    budget -= body.length;
    const replies = budget && issue.comments ? await host.comments(issue.number) : [];
    const detail = discussion(replies, () => false, Math.min(16000, budget));
    budget -= detail.comments.reduce((n, c) => n + c.body.length, 0);
    discussions.push({
      title: issue.title,
      body,
      state: issue.state,
      url: issue.html_url,
      replies: detail.comments,
    });
  }
  const entries = (await git(dir, ['ls-tree', '-rzl', base, '--', 'wiki', 'curator/memory.md']))
    .split('\0')
    .filter(Boolean);
  const paths = entries.map((line) => line.slice(line.indexOf('\t') + 1));
  const texts = entries.flatMap((line) => {
    const match = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t(.+)$/s.exec(line);
    return match && match[4].endsWith('.md') && Number(match[3]) <= 150000
      ? [{ path: match[4], mode: match[1], oid: match[2], size: Number(match[3]) }]
      : [];
  });
  const context = {
    repo,
    sourceURL: repositoryFileUrl(repo, base, ''),
    files: paths,
  };
  const pending =
    previous?.commit === base && previous.remaining?.length ? previous.remaining : texts.map((f) => f.path);
  let selected = texts;
  if (texts.reduce((total, f) => total + f.size, 0) > 420000) {
    const selection = await runCodex<{ paths: string[] }>(
      '为本轮 Dreaming 整理选取相关 Markdown 原文。围绕 focus 选取所需原文，兼顾材料、已有正文、索引及整理约定。按优先级给出路径，总量限 420000 字节。',
      { paths: { type: 'array', items: string } },
      { ...context, focus: pending[0], pages: texts.map(({ path, size }) => ({ path, size })) },
    );
    const byPath = new Map(texts.map((f) => [f.path, f]));
    let remaining = 420000;
    selected = [...new Set([pending[0], ...selection.paths])].flatMap((path) => {
      const entry = byPath.get(path);
      if (!entry || entry.size > remaining) return [];
      remaining -= entry.size;
      return [entry];
    });
  }
  const readable = new Map<string, string>();
  const pages: Record<string, string> = Object.create(null);
  for await (const [entry, bytes] of readGitBlobs(dir, selected)) {
    try {
      pages[entry.path] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      continue;
    }
    readable.set(entry.path, entry.mode);
  }
  const decision = await decide({ ...context, pages, discussions });
  if (
    !decision ||
    typeof decision.summary !== 'string' ||
    !Array.isArray(decision.edits) ||
    !Array.isArray(decision.questions)
  )
    throw Error('Dreaming 返回的整理结果无效。');
  const names = new Set<string>();
  const edits = decision.edits.map(({ path, body }) => {
    if (
      typeof path !== 'string' ||
      !path.startsWith('wiki/') ||
      !path.endsWith('.md') ||
      !path.split('/').every(validWikiSegment) ||
      isMemberInbox(path) ||
      names.has(path) ||
      typeof body !== 'string' ||
      !body.trim() ||
      (paths.includes(path) && !readable.has(path))
    )
      throw Error('Dreaming 修改超出可编辑的正式 Markdown 范围：' + path);
    names.add(path);
    return { path, body, mode: readable.get(path) ?? '100644' };
  });
  const questions = decision.questions.map(({ title, body }) => {
    if (
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 256 ||
      /[\r\n]/.test(title) ||
      typeof body !== 'string' ||
      !body.trim() ||
      body.length > 60000
    )
      throw Error('Dreaming 返回的求证问题无效。');
    return { title: title.trim(), body: body.trim() };
  });
  let commit = base;
  if (edits.length) {
    const tree = await writeGitTree(dir, base, edits);
    await readWikiTree(dir, tree);
    if (tree !== (await git(dir, ['rev-parse', base + '^{tree}']))) {
      commit = await commitGitTree(dir, {
        tree,
        parent: base,
        title: 'Dreaming：整理团队 Wiki',
        login: await host.login(),
      });
      const ref = 'refs/heads/' + meta.default_branch;
      // A concurrent update or a rejected push leaves the last successful checkpoint intact.
      await git(dir, [
        'push',
        '--force-with-lease=' + ref + ':' + base,
        '--',
        meta.clone_url,
        commit + ':' + ref,
      ]);
    }
  }
  if (questions.length) {
    await storeJson(outbox, questions);
    await deliver(questions);
  }
  const inspected = new Set(selected.map((f) => f.path));
  const result = {
    commit,
    remaining: pending.filter((path) => !inspected.has(path)),
    summary: decision.summary,
    discussionVersion,
  };
  await storeJson(file, result);
  return result;
}
