import { appendFile, cp, mkdir, readFile } from 'node:fs/promises';
import { dirname, join as pathJoin, resolve } from 'node:path';
import {
  assetsRoot,
  command,
  commitIdentity,
  currentLogin,
  defaultHead,
  git,
  github,
  memberPrompt,
  repoSlug,
  repoURL,
} from './adapters.js';
import { cached, syncBound } from './knowledge.js';
import { projectId } from './wiki-format.js';
import { wikiProjectsAt, readWikiTree } from './wiki-tree.js';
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

import { desktopPrompt, onboardingOptions, wikiFromRemote } from './onboarding.js';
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

export async function wikiFromCheckout(dir: string) {
  const root = await projectRoot(dir);
  const origin = await git(root, ['config', '--get', 'remote.origin.url']).catch(() => '');
  const repo = wikiFromRemote(origin);
  if (!repo)
    throw Error('这个目录没有可识别的 GitHub origin 地址。请选择团队知识库的克隆，或输入 GitHub 地址。');
  if (!(await wikiProjectsAt(root, 'HEAD')).length) throw Error('知识库中没有项目。');
  return repo;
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
export function listWikiProjects(input: string) {
  return scratch(async (dir) => {
    await git(dir, ['clone', '--quiet', '--bare', '--depth=1', repoURL(repoSlug(input)) + '.git', '.']);
    return wikiProjectsAt(dir, 'HEAD');
  });
}
export function addWikiProject(input: string, id: string, title = id) {
  const repo = repoSlug(input);
  projectId(id);
  return scratch(async (dir) => {
    await git(dir, ['clone', '--quiet', '--depth=1', repoURL(repo) + '.git', '.']);
    const projects = await wikiProjectsAt(dir, 'HEAD');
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
    await git(dir, ['add', '--', id, '.github/ISSUE_TEMPLATE/' + id + '.yml', 'README.md']);
    await commitIdentity(dir, await currentLogin());
    await git(dir, ['commit', '-m', '添加 Wiki 项目 ' + id]);
    await projectLabel(repo, id);
    await git(dir, ['push', 'origin', 'HEAD']);
    return { repo, projectId: id, title };
  });
}
export async function init(input: string, id: string, title = id) {
  projectId(id);
  const repo = repoSlug(input);
  const url = repoURL(repo);
  const details = JSON.parse(
    await github(repo, ['repo', 'view', repo, '--json', 'hasIssuesEnabled,defaultBranchRef']),
  );
  if (!details.hasIssuesEnabled) throw new Error('请为团队 Wiki 仓库启用 GitHub Issues。');
  const result = await scratch(async (dir) => {
    await git(dir, ['init', '--quiet']);
    await git(dir, ['remote', 'add', 'origin', url + '.git']);
    const refs = await git(dir, ['ls-remote', '--refs', 'origin']);
    if (refs) {
      const name = await defaultHead(dir);
      await git(dir, ['fetch', '--depth=1', 'origin', 'refs/heads/' + name]);
      const projects = await wikiProjectsAt(dir, 'FETCH_HEAD');
      await readWikiTree(dir, 'FETCH_HEAD', id);
      return {
        branch: name,
        prompt: await promptAtCommit(repo, dir, 'FETCH_HEAD'),
        title: projects.find((p) => p.id === id)!.title,
      };
    }
    const prompt = memberPrompt(repo, process.env.SUPERWIKI_INSTALL_URL || undefined);
    const name: string = details.defaultBranchRef?.name || 'main';
    await git(dir, ['check-ref-format', 'refs/heads/' + name]);
    await git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/' + name]);
    await cp(pathJoin(assetsRoot(), 'wiki-template'), dir, { recursive: true });
    await seedProject(dir, id, title);
    await atomicWrite(
      pathJoin(dir, 'README.md'),
      '# 团队知识库\n\n## 项目\n\n' +
        projectLink(id, title) +
        '\n\n## 开始使用\n\n选择一种接入方式，将对应提示词粘贴到本地代码项目的 Agent 会话。\n\n' +
        onboardingOptions(prompt) +
        '\n',
    );
    await commitIdentity(dir, await currentLogin());
    await git(dir, ['add', '--', '.github', id, 'format.md', 'templates', 'README.md']);
    await git(dir, ['commit', '-m', '初始化团队 Wiki']);
    await git(dir, ['push', 'origin', 'HEAD:refs/heads/' + name]);
    return { branch: name, prompt, title: title.trim() };
  });
  await projectLabel(repo, id);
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
  return { repo, projectId: id, url, ...result, desktopPrompt: desktopPrompt(result.prompt) };
}

export async function createWiki(
  name: string,
  id: string,
  title: string,
  visibility: 'private' | 'public' = 'private',
) {
  projectId(id);
  if (!title?.trim() || /[\r\n]/.test(title)) throw Error('请填写单行项目名称。');
  if (!['private', 'public'].includes(visibility)) throw new Error('请选择 private 或 public。');
  const repo = repoSlug(name.includes('/') ? name : (await currentLogin()) + '/' + name);
  await command('git', ['--version']);
  await command('gh', ['repo', 'create', repo, '--' + visibility]);
  try {
    return await init(repo, id, title);
  } catch (err) {
    throw new Error(
      `已创建 ${repo}。初始化未完成，可用 superwiki wiki init ${repo} --project-id ${id} 继续。\n${err instanceof Error ? err.message : String(err)}`,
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
