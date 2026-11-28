import { link, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { currentLogin, defaultHead, git, gitBytes } from './adapters.js';
import { binding, local, locked, readJson, scratch, sha, writeJson, type Project } from './local.js';
import { isMemberInbox, validWikiSegment } from './wiki-format.js';
import { publishTree } from './wiki-editor.js';

interface MemberState {
  base: string;
  published?: { oid: string; receipt: Awaited<ReturnType<typeof publishTree>> };
}
const template = 'templates/member';

export async function prepareMember(p: Project, login: string, commit: string) {
  const dir = await local(p, 'wiki-git');
  const memberDir = await local(p, 'members', login);
  const stateFile = await local(p, 'state/members', login + '.json');
  const previous = await readJson<MemberState>(stateFile);
  const official = 'wiki/members/' + login;
  const existing = await git(dir, ['ls-tree', commit, '--', official + '/index.md']);
  let profile: Buffer | undefined;
  async function seed(path: string, bytes: Buffer, mode = 0o644) {
    const target = await local(p, 'members', login, path);
    await mkdir(dirname(target), { recursive: true });
    // Publish a complete file exclusively, preserving edits even if a previous join was interrupted.
    const stage = join(dirname(target), '.seed-' + randomUUID());
    try {
      await writeFile(stage, bytes, { mode, flag: 'wx' });
      await link(stage, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(target)).isFile()) throw err;
    } finally { await rm(stage, { force: true }); }
  }
  // Curator can collect member notes before the member publishes a profile.
  for (const source of existing ? [official] : [official, template]) {
    const entries = (await git(dir, ['ls-tree', '-rz', commit, '--', source])).split('\0').filter(Boolean);
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      if (isMemberInbox(path)) continue;
      const name = path.slice(source.length + 1);
      const [mode, type, oid] = entry.slice(0, tab).split(' ');
      if (!path.startsWith(source + '/') || !name.split('/').every(validWikiSegment) ||
          !['100644', '100755'].includes(mode) || type !== 'blob') throw Error('不支持的成员文件：' + path);
      let bytes = await gitBytes(dir, ['cat-file', 'blob', oid]);
      if (name === 'index.md') {
        if (source === template) bytes = Buffer.from(bytes.toString('utf8').replaceAll('{{login}}', login));
        profile = bytes;
      }
      await seed(name, bytes, mode === '100755' ? 0o755 : 0o644);
    }
  }
  if (!profile) throw Error('成员模板缺少 templates/member/index.md。');
  await seed('inbox/.gitkeep', Buffer.alloc(0));
  // Keep the original PR base while there are unpublished local edits.
  if (!previous || (existing && (await readFile(await local(p, 'members', login, 'index.md'))).equals(profile)))
    await writeJson(stateFile, { ...previous, base: commit });
  return memberDir;
}

export async function shareProfile(projectDir: string) {
  const p = await binding(projectDir);
  const login = (await currentLogin()).toLowerCase();
  if (p.memberLogin !== login) throw Error('请使用当前 GitHub 账号重新执行 join，确认个人目录。');
  return locked(await local(p, 'state/join.lock'), async () => {
    const stateFile = await local(p, 'state/members', login + '.json');
    const state = await readJson<MemberState>(stateFile);
    if (!state || !sha(state.base)) throw Error('请先执行 join 生成个人目录。');
    const text = await readFile(await local(p, 'members', login, 'index.md'));
    if (!text.toString('utf8').trim()) throw Error('请先填写个人首页。');
    const dir = await local(p, 'wiki-git');
    const path = 'wiki/members/' + login;
    const oid = await git(dir, ['hash-object', '--stdin'], { input: text });
    if (state.published?.oid === oid) return state.published.receipt;
    let base = state.base;
    if (state.published) {
      // A later revision can build on the merged profile without requiring another join.
      const branch = await defaultHead(dir);
      const ref = 'refs/remotes/origin/' + branch;
      await git(dir, ['fetch', '--no-write-fetch-head', '--no-tags', 'origin', '+refs/heads/' + branch + ':' + ref]);
      const latest = await git(dir, ['rev-parse', ref]);
      const authorPage = await git(dir, ['ls-tree', latest, '--', path + '/index.md']);
      if (authorPage.split(/[ \t]/)[2] === state.published.oid) base = latest;
    }
    const indexPath = 'wiki/members/index.md';
    const indexItem = await git(dir, ['ls-tree', base, '--', indexPath]);
    if (indexItem && !/^100(?:644|755) blob /.test(indexItem)) throw Error('成员索引必须是 Markdown 文件。');
    const index = indexItem ? (await gitBytes(dir, ['show', base + ':' + indexPath])).toString('utf8') : '# Members\n';
    const link = login + '/index.md';
    const files = new Map([[path + '/index.md', text]]);
    if (!index.includes('](' + link + ')'))
      files.set(indexPath, Buffer.from(index.trimEnd() + '\n\n- [@' + login + '](' + link + ')\n'));
    if (!await git(dir, ['ls-tree', base, '--', path + '/inbox/.gitkeep']))
      files.set(path + '/inbox/.gitkeep', Buffer.alloc(0));

    const tree = await scratch(async tmp => {
      const env = { GIT_INDEX_FILE: join(tmp, 'index') };
      await git(dir, ['read-tree', base], { env });
      for (const [name, body] of files) {
        const oid = await git(dir, ['hash-object', '-w', '--stdin'], { input: body });
        await git(dir, ['update-index', '--add', '--cacheinfo', '100644', oid, name], { env });
      }
      return git(dir, ['write-tree'], { env });
    });
    if (tree === await git(dir, ['rev-parse', base + '^{tree}'])) throw Error('个人首页与已收录版本一致。');
    const receipt = await publishTree(dir, { repo: p.repo, id: 'profile-' + login + '-' + base.slice(0, 12), base, tree },
      '更新 @' + login + ' 的个人首页', p.repo, login, '由成员确认分享个人首页和成员索引。');
    await writeJson(stateFile, { base, published: { oid, receipt } });
    return receipt;
  });
}
