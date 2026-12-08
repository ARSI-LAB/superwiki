import { lstat, readFile } from 'node:fs/promises';
import { currentLogin, defaultHead, git, gitBytes } from './adapters.js';
import {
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
import { validWikiSegment } from './wiki-format.js';
import { writeGitTree } from './git-tree.js';
import { publishWikiRevision } from './wiki-publish.js';

interface MemberState {
  base: string;
  published?: { oid: string; receipt: Awaited<ReturnType<typeof publishWikiRevision>> };
}
async function profileFolder(dir: string, commit: string, project: string, login: string) {
  if (login === 'inbox') {
    const prefix = project + '/members/';
    if (await git(dir, ['ls-tree', commit, '--', prefix + '@inbox/index.md'])) return '@inbox';
    const previous = await git(dir, ['ls-tree', commit, '--', prefix + 'inbox/index.md']);
    if (
      previous &&
      (await git(dir, ['show', commit + ':' + prefix + 'inbox/index.md'])).startsWith('# 成员投稿')
    )
      return '@inbox';
  }
  return login;
}
const template = 'templates/member';

export async function prepareMember(p: Project, login: string, commit: string) {
  const dir = await local(p, 'wiki-git');
  const memberDir = await local(p, 'members', login);
  const stateFile = await local(p, 'state/members', login + '.json');
  const previous = await readJson<MemberState>(stateFile);
  const official = p.projectId + '/members/' + (await profileFolder(dir, commit, p.projectId, login));
  const existing = await git(dir, ['ls-tree', commit, '--', official + '/index.md']);
  let profile: Buffer | undefined;
  async function seed(path: string, bytes: Buffer, mode = 0o644) {
    const target = await local(p, 'members', login, path);
    if (!(await writeNewFile(target, bytes, mode)) && !(await lstat(target)).isFile())
      throw Error('成员目录中的目标不是普通文件：' + target);
  }
  // Curator can collect member notes before the member publishes a profile.
  for (const source of existing ? [official] : [official, template]) {
    const entries = (await git(dir, ['ls-tree', '-rz', commit, '--', source])).split('\0').filter(Boolean);
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      const name = path.slice(source.length + 1);
      if (source === official && (name.includes('/') || !name.endsWith('.md'))) continue;
      const [mode, type, oid] = entry.slice(0, tab).split(' ');
      if (
        !path.startsWith(source + '/') ||
        !name.split('/').every(validWikiSegment) ||
        !['100644', '100755'].includes(mode) ||
        type !== 'blob'
      )
        throw Error('不支持的成员文件：' + path);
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
  if (
    !previous ||
    (existing && (await readFile(await local(p, 'members', login, 'index.md'))).equals(profile))
  )
    await writeJson(stateFile, { ...previous, base: commit });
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
    if (!text.toString('utf8').trim()) throw Error('请先填写个人首页。');
    const dir = await local(p, 'wiki-git');
    const folder = await profileFolder(dir, state.base, p.projectId, login);
    const path = p.projectId + '/members/' + folder;
    const oid = await git(dir, ['hash-object', '--stdin'], { input: text });
    if (state.published?.oid === oid) return state.published.receipt;
    let base = state.base;
    if (state.published) {
      // A later revision can build on the merged profile without requiring another join.
      const branch = await defaultHead(dir);
      const ref = 'refs/remotes/origin/' + branch;
      await git(dir, [
        'fetch',
        '--no-write-fetch-head',
        '--no-tags',
        'origin',
        '+refs/heads/' + branch + ':' + ref,
      ]);
      const latest = await git(dir, ['rev-parse', ref]);
      const authorPage = await git(dir, ['ls-tree', latest, '--', path + '/index.md']);
      if (authorPage.split(/[ \t]/)[2] === state.published.oid) base = latest;
    }
    const indexPath = p.projectId + '/members/index.md';
    const indexItem = await git(dir, ['ls-tree', base, '--', indexPath]);
    if (indexItem && !/^100(?:644|755) blob /.test(indexItem)) throw Error('成员索引必须是 Markdown 文件。');
    const index = indexItem
      ? (await gitBytes(dir, ['show', base + ':' + indexPath])).toString('utf8')
      : '# Members\n';
    const link = folder + '/index.md';
    const files = new Map([[path + '/index.md', text]]);
    if (!index.includes('](' + link + ')'))
      files.set(indexPath, Buffer.from(index.trimEnd() + '\n\n- [@' + login + '](' + link + ')\n'));

    const tree = await writeGitTree(
      dir,
      base,
      [...files].map(([path, body]) => ({ path, mode: '100644', body })),
    );
    if (tree === (await git(dir, ['rev-parse', base + '^{tree}']))) throw Error('个人首页与已收录版本一致。');
    const receipt = await publishWikiRevision(
      dir,
      { repo: p.repo, projectId: p.projectId, id: 'profile-' + login + '-' + base.slice(0, 12), base, tree },
      {
        title: '更新 @' + login + ' 的个人首页',
        target: p.repo,
        login,
        description: '由成员确认分享个人首页和成员索引。',
      },
    );
    await writeJson(stateFile, { base, published: { oid, receipt } });
    return receipt;
  });
}
