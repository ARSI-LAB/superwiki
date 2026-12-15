import { isUtf8 } from 'node:buffer';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { currentLogin, defaultHead, git, gitBytes, writeGitBlob } from './adapters.js';
import {
  atomicWrite,
  binding,
  checked,
  local,
  locked,
  readJson,
  sha,
  writeJson,
  writeNewFile,
  type Project,
} from './local.js';
import { memberDirectory, validWikiSegment } from './wiki-format.js';
import { writeGitTree } from './git-tree.js';
import { ClosedWikiPull, publishWikiRevision, verifyWikiReceipt } from './wiki-publish.js';

interface MemberState {
  base: string;
  published?: { oid: string; receipt: Awaited<ReturnType<typeof publishWikiRevision>> };
}
const template = 'templates/member';
function personalize(bytes: Buffer, login: string) {
  return Buffer.from(bytes.toString('utf8').replaceAll('{{login}}', login));
}

async function profileAt(dir: string, path: string, commit: string) {
  return (await git(dir, ['ls-tree', commit, '--', path + '/index.md'])).split(/\s+/)[2];
}

export async function prepareMember(p: Project, login: string, commit: string) {
  const dir = await local(p, 'wiki-git');
  const memberDir = await local(p, 'members', login);
  const stateFile = await local(p, 'state/members', login + '.json');
  const previous = await readJson<MemberState>(stateFile);
  const official = memberDirectory(p.projectId, login);
  const existing = await profileAt(dir, official, commit);
  let profile: Buffer | undefined;
  // Shared notes may exist before the first profile.
  for (const source of existing ? [official] : [official, template]) {
    const entries = (await git(dir, ['ls-tree', '-rzl', commit, '--', source])).split('\0').filter(Boolean);
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      const name = path.slice(source.length + 1);
      const [mode, type, oid, size] = entry.slice(0, tab).split(/\s+/);
      if (
        !path.startsWith(source + '/') ||
        !name.split('/').every(validWikiSegment) ||
        !['100644', '100755'].includes(mode) ||
        type !== 'blob'
      )
        throw Error('不支持的成员文件：' + path);
      const target = await local(p, 'members', login, name);
      const permissions = mode === '100755' ? 0o755 : 0o644;
      if (name === 'index.md') {
        const bytes = await gitBytes(dir, ['cat-file', 'blob', oid]);
        profile = source === template ? personalize(bytes, login) : bytes;
      }
      const contents =
        name === 'index.md'
          ? profile!
          : (stage: string) => writeGitBlob(dir, { oid, size: Number(size) }, stage, permissions);
      if (!(await writeNewFile(target, contents, permissions)) && !(await lstat(target)).isFile())
        throw Error('成员目录中的目标不是普通文件：' + target);
    }
  }
  if (!profile) throw Error('成员模板缺少 templates/member/index.md。');
  await mkdir(await local(p, 'member-drafts', login), { recursive: true });
  // Refresh only an untouched seed or a revision known to have reached the Wiki.
  const file = await local(p, 'members', login, 'index.md');
  const current = await readFile(file);
  if (previous && !current.equals(profile)) {
    const currentOid = await git(dir, ['hash-object', '--stdin'], { input: current });
    const old = await profileAt(dir, official, previous.base);
    const untouched = old
      ? currentOid === old
      : current.equals(
          personalize(await gitBytes(dir, ['show', previous.base + ':' + template + '/index.md']), login),
        );
    if (!untouched) {
      if (currentOid !== previous.published?.oid) return memberDir;
      const verified = await verifyWikiReceipt(dir, p.repo, p.repo, previous.published.receipt).catch(
        () => null,
      );
      if (!verified?.merged) return memberDir;
    }
    if (!(await readFile(file)).equals(current)) return memberDir;
    await atomicWrite(file, profile);
  }
  // Keep a template submission recoverable across a rejoin until it reaches the Wiki.
  await writeJson(stateFile, { base: commit, published: existing ? undefined : previous?.published });
  return memberDir;
}

export async function shareProfile(projectDir: string) {
  const p = await binding(projectDir);
  const login = (await currentLogin()).toLowerCase();
  if (p.memberLogin !== login) throw Error('请使用当前 GitHub 账号重新执行 join，确认个人目录。');
  return locked(await checked(p.projectDir, '.superwiki/state/join.lock'), async () => {
    const stateFile = await local(p, 'state/members', login + '.json');
    const state = await readJson<MemberState>(stateFile);
    if (!state || !sha(state.base)) throw Error('请先执行 join 生成个人目录。');
    const text = await readFile(await local(p, 'members', login, 'index.md'));
    if (!isUtf8(text) || text.includes(0)) throw Error('请将个人首页保存为 UTF-8 文本后再分享。');
    if (!text.toString('utf8').trim()) throw Error('请先填写个人首页。');
    const dir = await local(p, 'wiki-git');
    const path = memberDirectory(p.projectId, login);
    const oid = await git(dir, ['hash-object', '--stdin'], { input: text });
    const branch = await defaultHead(dir);
    let retry = '';
    if (state.published?.oid === oid) {
      try {
        await verifyWikiReceipt(dir, p.repo, p.repo, state.published.receipt, branch);
        return state.published.receipt;
      } catch (error) {
        if (!(error instanceof ClosedWikiPull)) throw error;
        // A fresh, explicit share after closure must not pick up the closed PR.
        retry = '-after-' + error.number;
      }
    }
    const ref = 'refs/remotes/origin/' + branch;
    await git(dir, [
      'fetch',
      '--no-write-fetch-head',
      '--no-tags',
      'origin',
      '+refs/heads/' + branch + ':' + ref,
    ]);
    const latest = await git(dir, ['rev-parse', ref]);
    const official = await profileAt(dir, path, latest);
    const last = await profileAt(dir, path, state.base);
    if (official !== last && (!official || official !== state.published?.oid))
      throw Error('团队库中的个人首页已更新，请先核对本地修改与已收录版本。');
    const base = official === last ? state.base : latest;
    const tree = await writeGitTree(dir, base, [{ path: path + '/index.md', mode: '100644', body: text }]);
    if (tree === (await git(dir, ['rev-parse', base + '^{tree}']))) throw Error('个人首页与已收录版本一致。');
    const receipt = await publishWikiRevision(
      dir,
      {
        repo: p.repo,
        projectId: p.projectId,
        id: 'profile-' + login + '-' + base.slice(0, 12) + retry,
        base,
        tree,
      },
      {
        title: '更新 @' + login + ' 的个人首页',
        target: p.repo,
        login,
        description: '由成员确认分享个人首页。',
      },
    );
    await writeJson(stateFile, { base, published: { oid, receipt } });
    return receipt;
  });
}
