import { appendFile, cp, mkdir, readFile } from 'node:fs/promises';
import { dirname, join as pathJoin, resolve } from 'node:path';
import {
  assetsRoot,
  command,
  commitIdentity,
  currentLogin,
  parseDefaultHead,
  git,
  github,
  memberPrompt,
  repoSlug,
  repoURL,
} from './adapters.js';
import { cached, syncBound } from './knowledge.js';
import { projectId } from './wiki-format.js';
import { InvalidWikiTree, wikiProjectsAt } from './wiki-tree.js';
import { writeGitTree, type TreeEdit } from './git-tree.js';
import {
  atomicWrite,
  binding,
  checked,
  local,
  locked,
  maybeRead,
  projectRoot,
  readBinding,
  readJson,
  scratch,
  skillRelative,
  writeJson,
  writeNewFile,
  type Project,
} from './local.js';

import { desktopPrompt, onboardingOptions } from './onboarding.js';
import { prepareMember } from './member-profile.js';
import { inspectMemberSkill, installMemberSkill } from './member-skill.js';
import { rememberProjectLocation } from './project-locations.js';

const labels = [
  ['bounty', '007F85', '团队知识缺口和证据征集'],
  ['superwiki-submission', '4168AF', '成员确认分享的知识内容'],
  ['superwiki-review', 'C07923', '需要审阅的知识变更'],
];

function onboardingPrompt(readme: string) {
  const heading = /^## 开始使用[ \t]*\r?$/m.exec(readme);
  if (!heading) return;
  const start = heading.index + heading[0].length;
  const section = readme.slice(start).split(/^## /m, 1)[0]!;
  const fence = /^`{3}text\r?\n([\s\S]*?)\r?\n`{3}(?=\r?$)/gm;
  const cliSection = section.split(/^### 仅使用 CLI 接入[ \t]*\r?$/m)[1];
  return cliSection && fence.exec(cliSection)?.[1];
}

export function memberPromptFromCache(repo: string, block = '') {
  const target = /^superwiki wiki projects (\S+) --json\r?$/m.exec(block)?.[1];
  if (target?.toLowerCase() === repoURL(repo).toLowerCase()) {
    const guide = /^若本机缺少支持 project join 的 CLI，请先按此指南安装：(https:\/\/\S+)\s*$/m.exec(
      block,
    )?.[1];
    return memberPrompt(repo, guide);
  }
  return memberPrompt(repo);
}

async function promptAtCommit(repo: string, checkout: string, commit: string): Promise<string> {
  const readme = await git(checkout, ['show', commit + ':README.md']).catch(() => '');
  return memberPromptFromCache(repo, onboardingPrompt(readme));
}

export async function projectPrompt(projectDir: string): Promise<string> {
  const p = await binding(projectDir);
  const snapshot = await cached(p);
  return snapshot
    ? promptAtCommit(p.repo, await local(p, 'wiki-git'), snapshot.commit)
    : memberPrompt(p.repo);
}

export async function publishedPrompt(repo: string): Promise<string> {
  return scratch(async (dir) => {
    await git(dir, [
      'clone',
      '--bare',
      '--depth=1',
      '--filter=blob:none',
      '--no-tags',
      repoURL(repo) + '.git',
      '.',
    ]);
    return promptAtCommit(repo, dir, 'HEAD');
  });
}

async function projectLabel(repo: string, id: string) {
  await github(repo, [
    'label',
    'create',
    'project:' + id,
    '--color',
    '4168AF',
    '--description',
    'Wiki 项目 ' + id,
    '--force',
  ]);
}
function projectLink(id: string, title: string) {
  const label = title.trim().replace(/[\\[\]*_`<>~&]/g, '\\$&');
  return '- [' + label + '](' + id + '/PROJECT.md)';
}
async function seedProject(dir: string, id: string, title: string) {
  if (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title)) throw Error('请填写单行项目名称。');
  const target = pathJoin(dir, projectId(id));
  await mkdir(target);
  await cp(pathJoin(assetsRoot(), 'project-template'), target, { recursive: true });
  const formPath = '.github/ISSUE_TEMPLATE/' + id + '.yml';
  const form =
    (await maybeRead(await checked(dir, 'templates/bounty.yml')))?.toString() ??
    (await readFile(pathJoin(assetsRoot(), 'wiki-template/templates/bounty.yml'), 'utf8'));
  if (!(await writeNewFile(await checked(dir, formPath), form.replaceAll('{{projectId}}', id))))
    throw Error('团队提问表单已存在：' + formPath);
  const marker = pathJoin(target, 'PROJECT.md');
  await atomicWrite(
    marker,
    (await readFile(marker, 'utf8')).replace('{{title}}', () => title.trim()),
  );
}
async function fetchWikiHead(dir: string, repo: string) {
  await git(dir, ['init', '--quiet']);
  await git(dir, ['remote', 'add', 'origin', repoURL(repo) + '.git']);
  const head = await git(dir, ['ls-remote', '--symref', 'origin', 'HEAD']);
  if (!head && !(await git(dir, ['ls-remote', '--refs', 'origin']))) return null;
  const branch = parseDefaultHead(head);
  await git(dir, ['fetch', '--no-tags', '--depth=1', 'origin', 'refs/heads/' + branch]);
  return branch;
}

async function availableProjects(dir: string, commit: string) {
  const projects = await wikiProjectsAt(dir, commit);
  if (!projects.length) {
    const member = await git(dir, ['ls-tree', commit, '--', 'templates/member/index.md']);
    if (!/^100(?:644|755) blob /.test(member))
      throw new InvalidWikiTree('知识库缺少可用的成员模板 templates/member/index.md。');
  }
  return projects;
}
async function wikiCatalog(dir: string, branch: string | null) {
  if (!branch) return { projects: [], initializationReason: '这个仓库还没有提交。' };
  try {
    return { projects: await availableProjects(dir, 'FETCH_HEAD') };
  } catch (cause) {
    if (cause instanceof InvalidWikiTree) return { projects: [], initializationReason: cause.message };
    throw cause;
  }
}

export function inspectWikiRepository(input: string) {
  const repo = repoSlug(input);
  return scratch(async (dir) => wikiCatalog(dir, await fetchWikiHead(dir, repo)));
}

export async function listWikiProjects(input: string) {
  const catalog = await inspectWikiRepository(input);
  if (catalog.initializationReason) throw new InvalidWikiTree(catalog.initializationReason);
  return catalog.projects;
}
export function addWikiProject(input: string, id: string, title = id) {
  const repo = repoSlug(input);
  projectId(id);
  return scratch(async (dir) => {
    await git(dir, ['clone', '--quiet', '--depth=1', repoURL(repo) + '.git', '.']);
    const projects = await availableProjects(dir, 'HEAD');
    if (projects.some((p) => p.id === id)) throw Error('此项目已存在，请选择已有项目或更换项目名称。');
    await seedProject(dir, id, title);
    const readme = await checked(dir, 'README.md');
    const original = (await maybeRead(readme))?.toString() ?? '';
    const link = projectLink(id, title);
    await atomicWrite(
      readme,
      /^## 项目\r?$/m.test(original)
        ? original.replace(/^## 项目\r?$/m, () => '## 项目\n\n' + link)
        : original.trimEnd() + '\n\n## 项目\n\n' + link + '\n',
    );
    await git(dir, ['add', '-f', '--', id, '.github/ISSUE_TEMPLATE/' + id + '.yml', 'README.md']);
    await commitIdentity(dir, await currentLogin());
    await git(dir, ['commit', '-m', '添加 Wiki 项目 ' + id]);
    await projectLabel(repo, id);
    await git(dir, ['push', 'origin', 'HEAD']);
    return { repo, projectId: id, title };
  });
}

async function treeEntries(dir: string, tree: string) {
  return (await git(dir, ['ls-tree', '-rtz', tree]))
    .split('\0')
    .filter(Boolean)
    .map((row) => {
      const tab = row.indexOf('\t');
      const [mode, , oid] = row.slice(0, tab).split(' ');
      return { path: row.slice(tab + 1), mode: mode!, oid: oid! };
    });
}

// Overlay only missing template files on the fetched commit, without checking out the user's files.
async function completeWikiTree(dir: string, base: string, template: string) {
  const pathKey = (name: string) => name.normalize('NFC').toLowerCase();
  const entries = await treeEntries(dir, template);
  const expected = new Map(entries.map((entry) => [pathKey(entry.path), entry]));
  const present = new Set<string>();
  for (const entry of await treeEntries(dir, base)) {
    const target = expected.get(pathKey(entry.path));
    if (!target) continue;
    const compatible =
      target.mode === '040000' ? entry.mode === '040000' : /^100(?:644|755)$/.test(entry.mode);
    if (!compatible || target.path !== entry.path)
      throw Error('初始化需要路径 ' + target.path + '，请先处理仓库中的冲突路径：' + entry.path);
    present.add(entry.path);
  }
  const missing: TreeEdit[] = entries.filter((entry) => entry.mode !== '040000' && !present.has(entry.path));
  return writeGitTree(dir, base, missing);
}

export async function init(input: string) {
  const repo = repoSlug(input);
  const url = repoURL(repo);
  const details = JSON.parse(
    await github(repo, ['repo', 'view', repo, '--json', 'hasIssuesEnabled,defaultBranchRef']),
  );
  if (!details.hasIssuesEnabled) throw new Error('请为团队 Wiki 仓库启用 GitHub Issues。');
  const result = await scratch(async (dir) => {
    const branch = await fetchWikiHead(dir, repo);
    const prompt = memberPrompt(repo, process.env.SUPERWIKI_INSTALL_URL || undefined);
    const name: string = branch || details.defaultBranchRef?.name || 'main';
    await git(dir, ['check-ref-format', 'refs/heads/' + name]);
    await git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/' + name]);
    await cp(pathJoin(assetsRoot(), 'wiki-template'), dir, { recursive: true });
    await atomicWrite(
      pathJoin(dir, 'README.md'),
      '# 团队知识库\n\n## 项目\n\n维护者可以在桌面选择此知识库，点「添加项目」。\n\n## 开始使用\n\n选择一种接入方式，将对应提示词粘贴到本地代码项目的 Agent 会话。\n\n' +
        onboardingOptions(prompt) +
        '\n',
    );
    await git(dir, ['add', '-f', '--', 'format.md', 'templates', 'README.md']);
    if (branch) {
      const tree = await completeWikiTree(dir, 'FETCH_HEAD', await git(dir, ['write-tree']));
      await wikiProjectsAt(dir, tree);
      if (tree === (await git(dir, ['rev-parse', 'FETCH_HEAD^{tree}'])))
        return { branch, prompt: await promptAtCommit(repo, dir, 'FETCH_HEAD') };
      await git(dir, ['read-tree', tree]);
      await git(dir, ['update-ref', 'HEAD', 'FETCH_HEAD']);
    }
    await commitIdentity(dir, await currentLogin());
    await git(dir, ['commit', '-m', '初始化团队 Wiki']);
    await git(dir, ['push', 'origin', 'HEAD:refs/heads/' + name]);
    return {
      branch: name,
      prompt: branch ? await promptAtCommit(repo, dir, 'HEAD') : prompt,
    };
  });
  for (const [name, color, description] of labels) {
    await github(repo, [
      'label',
      'create',
      name!,
      '--color',
      color!,
      '--description',
      description!,
      '--force',
    ]);
  }
  return { repo, url, ...result, desktopPrompt: desktopPrompt(result.prompt) };
}

export async function createWiki(name: string, visibility: 'private' | 'public' = 'private') {
  if (!['private', 'public'].includes(visibility)) throw new Error('请选择 private 或 public。');
  const repo = repoSlug(name.includes('/') ? name : (await currentLogin()) + '/' + name);
  await command('git', ['--version']);
  await command('gh', ['repo', 'create', repo, '--' + visibility]);
  try {
    return await init(repo);
  } catch (err) {
    throw new Error(
      `已创建 ${repo}。初始化未完成，可用 superwiki wiki init ${repo} 继续。\n${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

async function excludeLocal(projectDir: string) {
  if (await git(projectDir, ['ls-files', '--', '.superwiki']))
    throw new Error('代码仓库已经跟踪 .superwiki 文件，请先处理这些文件。');
  const file = resolve(projectDir, await git(projectDir, ['rev-parse', '--git-path', 'info/exclude']));
  const hasRule = /^\/\.superwiki\/\r?$/m;
  const readExclude = async () => (await maybeRead(file))?.toString() ?? '';
  if (hasRule.test(await readExclude())) return;
  // Linked worktrees share info/exclude, but each has its own project-level join lock.
  await locked(pathJoin(dirname(file), 'superwiki-exclude.lock'), async () => {
    const body = await readExclude();
    if (hasRule.test(body)) return;
    await appendFile(file, (body && !body.endsWith('\n') ? '\n' : '') + '/.superwiki/\n');
  });
}

export async function inspectDirectory(cwd: string) {
  const dir = await projectRoot(cwd);
  const binding = await readBinding(dir);
  return {
    dir,
    repo: binding?.repo ?? null,
    projectId: binding?.projectId ?? null,
    personal: !!binding?.memberLogin,
    skillConflicts: await inspectMemberSkill(dir),
  };
}

export async function join(projectDir: string, input: string, id: string, keepLocalSkill = false) {
  const root = await projectRoot(projectDir);
  const candidate = repoSlug(input);
  projectId(id);
  const state = await checked(root, '.superwiki/state/join.lock');
  await excludeLocal(root);
  const result = await locked(state, async () => {
    const config = await checked(root, '.superwiki/config.json');
    const stored = await readJson<{ repo?: string; projectId?: string; memberLogin?: string }>(config);
    const prior = stored?.projectId ? stored : undefined;
    if (prior && prior.repo?.toLowerCase() !== candidate.toLowerCase()) {
      throw new Error('本项目绑定的知识库与请求不符。请检查 ' + config);
    }
    const repo = prior?.repo ?? candidate;
    const project: Project = {
      projectDir: root,
      projectId: id,
      repo,
      skillPath: pathJoin(root, skillRelative),
    };
    await inspectMemberSkill(root, keepLocalSkill === true);
    // A first-time member needs a GitHub identity before fetching the Wiki.
    const firstLogin = !prior?.memberLogin ? await currentLogin() : undefined;
    await mkdir(await local(project, 'drafts'), { recursive: true });
    const snapshot = await syncBound(project);
    const memberLogin = (
      firstLogin ??
      (await currentLogin().catch((err) => {
        if (snapshot.stale && prior?.memberLogin && /^[a-z\d][a-z\d-]*$/.test(prior.memberLogin))
          return prior.memberLogin;
        throw err;
      }))
    ).toLowerCase();

    const memberDir = await prepareMember(project, memberLogin, snapshot.commit);
    const preservedSkillFiles = await installMemberSkill(root, keepLocalSkill === true);
    await writeJson(config, { repo, projectId: id, memberLogin });
    return {
      ...project,
      memberLogin,
      memberDir,
      preservedSkillFiles,
      draftDir: await local(project, 'drafts'),
      snapshot,
    };
  });
  await rememberProjectLocation(root);
  return result;
}
