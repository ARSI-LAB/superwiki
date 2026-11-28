import { mkdir, access } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { git, gitBytes, isMemberInbox, memberInbox, validWikiSegment } from '@superwiki/core';
import type { Meta, Pull } from './github.js';
import { InvalidDecision, type Proposal } from './agent.js';
import { memoryPath } from './memory.js';

const shaPattern = /^[a-f0-9]{40,64}$/;
export function checkSha(s: string) {
  if (!shaPattern.test(s)) throw new Error('GitHub 返回无效的提交版本');
  return s;
}
export async function checkout(dir: string, meta: Meta) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await access(join(dir, '.git', 'HEAD'));
  } catch {
    await git(dir, ['init', '--quiet']);
  }
  await git(dir, ['check-ref-format', 'refs/heads/' + meta.default_branch]);
  const ref = 'refs/heads/' + meta.default_branch;
  await git(dir, ['fetch', '--quiet', '--no-tags', '--', meta.clone_url, ref]);
  const base = checkSha(await git(dir, ['rev-parse', 'FETCH_HEAD']));
  const config = JSON.parse(await git(dir, ['show', base + ':superwiki.json']));
  if (config.formatVersion !== 1) throw new Error('Curator 需要 formatVersion 1 的团队知识库');
  return base;
}
export async function fetchSubmission(dir: string, meta: Meta, pr: Pull) {
  checkSha(pr.head.sha);
  const ref = 'refs/heads/' + pr.head.ref;
  await git(dir, ['check-ref-format', ref]);
  await git(dir, ['fetch', '--quiet', '--no-tags', '--', meta.clone_url, ref]);
  if ((await git(dir, ['rev-parse', 'FETCH_HEAD'])) !== pr.head.sha)
    throw new Error('投稿正在变化，下轮重新读取');
}
interface BlobEntry {
  path: string;
  sha: string;
  size: number;
  regular: boolean;
}
interface WikiContext {
  pages: Record<string, string>;
  paths: Set<string>;
  omitted: number;
}
export async function wikiAt(dir: string, commit: string, query = ''): Promise<WikiContext> {
  const raw = await git(dir, ['ls-tree', '-rzl', commit, '--', 'wiki']);
  const entries: BlobEntry[] = [];
  const paths = new Set<string>();
  for (const line of raw.split('\0')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const path = line.slice(tab + 1);
    if (isMemberInbox(path)) continue;
    paths.add(path);
    if (!path.toLowerCase().endsWith('.md')) continue;
    const [mode, type, sha, length] = line.slice(0, tab).split(/\s+/);
    entries.push({
      path,
      sha,
      size: Number(length),
      regular: type === 'blob' && ['100644', '100755'].includes(mode) && !/[\r\n]/.test(path),
    });
  }
  if (!paths.has('wiki/index.md')) throw new Error('Wiki 缺少总索引');
  const requested = query.toLowerCase();
  function priority(path: string) {
    if (path === 'wiki/project/index.md' || path === 'wiki/index.md') return 0;
    if (requested.includes(path.toLowerCase())) return 1;
    if (path.endsWith('/index.md')) return 2;
    if (path.startsWith('wiki/members/')) return 3;
    const name = posix.basename(path, '.md').toLowerCase();
    return name.length > 2 && requested.includes(name) ? 4 : 5;
  }
  const ordered = entries
    .map((entry) => ({ entry, rank: priority(entry.path) }))
    .sort((a, b) => a.rank - b.rank);
  const selected: BlobEntry[] = [];
  let total = 0;
  for (const { entry } of ordered) {
    if (!entry.regular || entry.size > 150000 || total + entry.size > 420000 || selected.length >= 200)
      continue;
    selected.push(entry);
    total += entry.size;
  }
  // Read all selected blobs in one plumbing call. File lengths are bytes; UTF-8 Markdown
  // can include Git-looking line prefixes and multi-byte characters.
  const pages: Record<string, string> = Object.create(null);
  if (selected.length) {
    const batch = await gitBytes(dir, ['cat-file', '--batch'], {
      input: selected.map((e) => e.sha).join('\n') + '\n',
    });
    let offset = 0;
    for (const entry of selected) {
      const eol = batch.indexOf(10, offset);
      if (eol < 0 || batch.subarray(offset, eol).toString() !== entry.sha + ' blob ' + entry.size)
        throw new Error('Git 批量读取结果与知识快照不符');
      offset = eol + 1;
      const bytes = batch.subarray(offset, offset + entry.size);
      offset += entry.size + 1;
      try {
        pages[entry.path] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        /* Omit non-UTF-8 Markdown and require human review of completeness. */
      }
    }
  }
  return { pages, paths, omitted: entries.length - Object.keys(pages).length };
}
interface Original {
  head: string;
  path: string;
  body: string;
  parent: string;
  files: { path: string; mode: string; oid: string }[];
  skill: boolean;
  references: Record<string, string>;
  unreadAttachments: number;
}
export async function rawDraft(dir: string, pr: Pull, base: string): Promise<Original | undefined> {
  const head = checkSha(pr.head.sha);
  const parents = (await git(dir, ['rev-list', '--parents', '-n', '1', head])).split(' ');
  if (parents.length !== 2) return;
  const parent = parents[1];
  try { await git(dir, ['merge-base', '--is-ancestor', parent, base]); }
  catch { return; }
  const [, login, id] = pr.head.ref.split('/');
  const root = memberInbox(login) + '/' + id;
  const changes = (await git(dir, ['diff-tree', '--no-renames', '-r', '--no-commit-id',
    '--name-status', '-z', parent, head])).split('\0');
  changes.pop();
  const files: Original['files'] = [];
  const names = changes.filter((_, i) => i % 2 === 1);
  if (!names.length || changes.some((value,i) => i % 2 === 0 && value !== 'A')) return;
  const skill = names.every(path => path.startsWith(root + '/'));
  const path = skill ? root + '/SKILL.md' : names[0];
  if (skill) {
    if (!names.includes(path) || await git(dir, ['ls-tree', parent, '--', root])) return;
  } else if (names.length !== 1 || path !== root + '.md') return;
  const entries = (await git(dir, ['ls-tree', '-rzl', head, '--', skill ? root : path])).split('\0').filter(Boolean);
  const unique = new Set<string>();
  const references: Record<string, string> = Object.create(null);
  let unreadAttachments = 0;
  let remaining = 420000;
  for (const item of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/s.exec(item);
    if (!match || !match[4].split('/').every(validWikiSegment)) return;
    const key = match[4].normalize('NFC').toLowerCase();
    if (unique.has(key)) return;
    unique.add(key);
    if (match[4] === path && Number(match[3]) > 120000) return;
    files.push({ path: match[4], mode: match[1], oid: match[2] });
    if (match[4] !== path) {
      const size = Number(match[3]);
      if (match[4].endsWith('.md') && match[1] === '100644' && size <= 150000 && size <= remaining) {
        const data = await gitBytes(dir, ['cat-file', 'blob', match[2]]);
        try {
          references[posix.relative(root, match[4])] = new TextDecoder('utf-8', { fatal: true }).decode(data);
          remaining -= size;
          continue;
        } catch { /* Keep the original bytes for maintainer review. */ }
      }
      unreadAttachments++;
    }
  }
  if (!files.length) return;
  const entry = files.find(file => file.path === path);
  if (!entry) return;
  const bytes = await gitBytes(dir, ['cat-file', 'blob', entry.oid]);
  try { return { head, path, body: new TextDecoder('utf-8', { fatal: true }).decode(bytes), parent, files, skill, references, unreadAttachments }; }
  catch { return; }
}
export async function wikiTree(dir: string, base: string) {
  return git(dir, ['rev-parse', checkSha(base) + ':wiki']);
}
export function reviewReason(proposal: Proposal, original: string, wiki: Record<string, string>) {
  if (proposal.review) return proposal.reason;
  if (!proposal.verified) return '投稿缺少已验证的观察。';
  const evidence = proposal.evidence.trim().replace(/\s+/g, ' ');
  if (evidence.length < 6 || !original.replace(/\s+/g, ' ').includes(evidence))
    return '整理结果引用的验证观察未能在原稿中核实。';
  if (!proposal.path.startsWith('wiki/domains/')) return '项目规则和成员记录需要维护者确认。';
  if (Object.hasOwn(wiki, proposal.path)) return '这次投稿改动已有正式条目，请核对更正范围。';
  if (
    /(?:建议归类|建议位置|suggested (?:path|category))[^#]{0,200}wiki\/(?:project|members)\//i.test(original)
  )
    return '原稿建议收录到项目或成员知识，需核对归类。';
  if (
    /(?:全体成员|所有成员|团队成员|全团队|本项目|团队统一).{0,28}(?:必须|一律|不得|强制)|(?:all (?:team )?members|every contributor).{0,28}(?:must|required)/i.test(
      original + '\n' + proposal.body,
    )
  )
    return '原稿或整理后的正文包含对项目成员的强制性约定。';
}
export async function prepareCommit(
  dir: string,
  actor: string,
  pr: Pull,
  original: Original,
  p: Proposal,
  wiki: WikiContext,
  source: string,
  proposedMemory?: string,
) {
  const sourceLine = '来源：' + pr.html_url;
  const title = p.title.replace(/[\[\]\\]/g, ' ').trim();
  const skillEntry = p.path.endsWith('/SKILL.md');
  const body = original.skill ? original.body : p.body;
  const entryBody = (skillEntry || /^#\s/m.test(body) ? body.trimEnd() : '# ' + p.title + '\n\n' + body.trim()) +
    '\n\n' + sourceLine + '\n';
  const files: Record<string, string> = { [p.path]: entryBody };
  if (proposedMemory !== undefined) {
    const parent = await git(dir, ['ls-tree', original.head, '--', 'curator']);
    if (parent && !parent.startsWith('040000 tree ')) throw new InvalidDecision('curator 路径已被其他文件占用。');
    files[memoryPath] = proposedMemory;
  }
  function link(index: string, destination: string, label: string) {
    const relative = posix.relative(posix.dirname(index), destination);
    if (wiki.paths.has(index) && !Object.hasOwn(wiki.pages, index))
      throw new InvalidDecision('索引无法完整读取，请维护者核对 ' + index);
    const current = files[index] ?? wiki.pages[index] ?? '# ' + posix.basename(posix.dirname(index)) + '\n';
    if (!current.includes('](' + relative + ')')) files[index] = current.trimEnd() + '\n\n- [' + label + '](' + relative + ')\n';
  }
  function linkEntry(directory: string, path: string, label: string) {
    for (;;) {
      const index = directory + '/index.md';
      link(index, path, label);
      if (directory === 'wiki') break;
      path = index;
      label = posix.basename(directory);
      directory = posix.dirname(directory);
    }
  }
  const directory = posix.dirname(skillEntry ? posix.dirname(p.path) : p.path);
  linkEntry(directory, p.path, title);
  if (p.path.startsWith('wiki/members/')) {
    const marker = memberInbox(p.path.split('/')[2]) + '/.gitkeep';
    if (!await git(dir, ['ls-tree', original.head, '--', marker])) files[marker] = '';
  }
  // Construct exactly the reviewed tree in a private index. No filters, hooks or code in
  // the submitted branch are executed, and no member workspace is modified.
  const opts = {
    env: {
      GIT_INDEX_FILE: join(dir, '.git', 'curator-index'),
      GIT_AUTHOR_NAME: actor,
      GIT_AUTHOR_EMAIL: actor + '@users.noreply.github.com',
      GIT_COMMITTER_NAME: actor,
      GIT_COMMITTER_EMAIL: actor + '@users.noreply.github.com',
    },
  };
  await git(dir, ['read-tree', original.head], opts);
  const expected = new Set(Object.keys(files));
  for (const file of original.files) {
    await git(dir, ['update-index', '--force-remove', '--', file.path], opts);
    expected.add(file.path);
    if (original.skill && file.path !== original.path) {
      const target = posix.join(posix.dirname(p.path), posix.relative(posix.dirname(original.path), file.path));
      await git(dir, ['update-index', '--add', '--cacheinfo', file.mode, file.oid, target], opts);
      expected.add(target);
    }
  }
  for (const [path, body] of Object.entries(files)) {
    const hash = await git(dir, ['hash-object', '-w', '--stdin'], { ...opts, input: body });
    await git(dir, ['update-index', '--add', '--cacheinfo', '100644,' + hash + ',' + path], opts);
  }
  const tree = await git(dir, ['write-tree'], opts);
  const sha = checkSha(
    await git(dir, ['-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', pr.head.sha], {
      ...opts,
      input:
        '整理投稿 #' +
        pr.number +
        '：' +
        title +
        '\n\nSuperWiki-Curator: v1\nSuperWiki-Input: ' +
        source +
        '\n',
    }),
  );
  const diff = (
    await git(dir, [
      'diff-tree',
      '--no-renames',
      '--no-commit-id',
      '-r',
      '--name-only',
      '-z',
      original.head,
      sha,
    ])
  )
    .split('\0')
    .filter(Boolean);

  if (diff.length !== expected.size || !diff.every((x) => expected.has(x)))
    throw new Error('整理结果的 Git 差异超出了已审阅文件');
  return sha;
}
