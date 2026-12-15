import { realpath } from 'node:fs/promises';
import { relative, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CodeRepositories,
  boundRepositoryDirectories,
  currentLogin,
  experienceDigest,
  findBinding,
  git,
  gitRemoteId,
  knownProjectLocations,
  local,
  projectRemote,
  readJson,
  writeJson,
  SuperWikiError,
  type CodeProject,
  type Project,
} from '@superwiki/core';
import type { SessionFile } from './sessions.js';

async function codeIdentity(dir: string) {
  const [common, remote] = await Promise.all([
    git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    projectRemote(dir),
  ]);
  return { common: await realpath(resolve(dir, common)), remote };
}
function localDirectory(hint: string) {
  if (hint.startsWith('file://')) {
    const url = URL.parse(hint);
    if (!url || (url.host && url.host !== 'localhost')) return null;
    try {
      hint = fileURLToPath(url);
    } catch {
      return null;
    }
  }
  if (process.platform === 'win32') hint = hint.replace(/^\/mnt\/([a-z])\//i, '$1:/');
  return isAbsolute(hint) ? hint : null;
}

export interface SessionProject {
  project: Project;
  remote: string | null;
  codeProject: CodeProject | null;
}
type Header = SessionFile['meta'];
export class SessionProjects {
  private readonly repos: CodeRepositories;
  private readonly rules = new Map<string, Promise<Map<number, string>>>();
  private readonly resolved = new Map<string, Promise<SessionProject>>();
  private locations?: ReturnType<typeof knownProjectLocations>;
  private login?: Promise<string | null>;
  constructor(
    private readonly signal?: AbortSignal,
    private readonly expected?: Project,
  ) {
    this.repos = new CodeRepositories(signal);
  }
  get(meta: Header) {
    const key = JSON.stringify([meta.cwd, meta.remote]);
    let result = this.resolved.get(key);
    if (!result) {
      result = this.locate(meta);
      this.resolved.set(key, result);
    }
    return result;
  }
  async forProject(meta: Header) {
    try {
      const result = await this.get(meta);
      return result.project.projectDir === this.expected?.projectDir &&
        result.project.repo === this.expected.repo &&
        result.project.projectId === this.expected.projectId &&
        result.project.memberLogin === this.expected.memberLogin
        ? result
        : null;
    } catch (error) {
      if (error instanceof SuperWikiError && ['INVALID_ARGUMENT', 'PROJECT_NOT_JOINED'].includes(error.code))
        return null;
      throw error;
    }
  }
  private async match(project: Project, bound: string | null, remote: string | null, local: boolean) {
    const bindingKey = JSON.stringify([project.projectDir, project.repo, project.projectId]);
    let rules = this.rules.get(bindingKey);
    if (!rules) {
      rules = boundRepositoryDirectories(project);
      this.rules.set(bindingKey, rules);
    }
    const dirs = await rules;
    const source = await this.repos.lookup(remote);
    const codeProject = await this.repos.project(source, dirs);
    if (bound !== remote) {
      let candidates = [bound];
      if (local && !bound) {
        // A checkout without origin can still have several explicitly configured remotes.
        const names = (await git(project.projectDir, ['remote'])).split('\n').filter(Boolean);
        candidates = await Promise.all(
          names.map(async (name) =>
            gitRemoteId(await git(project.projectDir, ['config', '--get', 'remote.' + name + '.url'])),
          ),
        );
      }
      if (candidates.length && !candidates.includes(remote)) {
        if (!codeProject) return null;
        const matches = await Promise.all(
          candidates.map(
            async (candidate) =>
              (await this.repos.project(await this.repos.lookup(candidate), dirs))?.id === codeProject.id,
          ),
        );
        if (!matches.some(Boolean)) return null;
      }
    }
    return { project, remote, codeProject };
  }
  private async select(dirs: Iterable<string>, remote: string | null, common?: string) {
    const matches: { route: SessionProject; exact: boolean }[] = [];
    for (const dir of new Set(dirs)) {
      const identity = await codeIdentity(dir).catch(() => null);
      if (!identity || (common && common !== identity.common)) continue;
      const project = await findBinding(dir);
      if (!project?.memberLogin || relative(project.projectDir, await realpath(dir)) !== '') continue;
      const route = await this.match(project, identity.remote, remote, false);
      if (route) {
        const actual = await this.repos.lookup(remote);
        const exact =
          identity.remote === remote ||
          (!!actual && actual.actual.id === (await this.repos.lookup(identity.remote))?.actual.id);
        matches.push({ route, exact });
      }
    }
    if (!matches.length) return null;
    const bindings = new Set(
      matches.map(({ route: { project: p } }) =>
        JSON.stringify([p.repo.toLowerCase(), p.projectId, p.memberLogin]),
      ),
    );
    const exact = matches.filter((m) => m.exact);
    const choices = exact.length ? exact : matches;
    if (bindings.size !== 1 || choices.length !== 1)
      throw new SuperWikiError(
        'INVALID_ARGUMENT',
        '同一代码项目有多个已接入的检出，无法确定成员目录。请在会话原检出接入对应的团队 Wiki。',
      );
    const { route } = choices[0]!;
    if (!common) await this.confirmMember(route);
    return route;
  }
  private async confirmMember(route: SessionProject) {
    // A matching repository alone cannot identify the author of another checkout.
    const { project, remote, codeProject } = route;
    const timeout = AbortSignal.timeout(5000);
    this.login ??= currentLogin(this.signal ? AbortSignal.any([this.signal, timeout]) : timeout).catch(() => {
      this.signal?.throwIfAborted();
      return null;
    });
    const login = await this.login;
    const file = await local(
      project,
      'state',
      'fork-bindings',
      experienceDigest([remote, project.repo.toLowerCase(), project.projectId, codeProject?.id]) + '.json',
    );
    const saved = await readJson<string>(file);
    if (!project.memberLogin || (login ?? saved)?.toLowerCase() !== project.memberLogin.toLowerCase())
      throw new SuperWikiError(
        'PROJECT_NOT_JOINED',
        '跨 fork 查找时无法确认当前成员目录。请在会话原检出接入自己的团队 Wiki。',
      );
    if (login && saved !== project.memberLogin) await writeJson(file, project.memberLogin);
  }
  private async locate(meta: Header) {
    this.signal?.throwIfAborted();
    const cwd = localDirectory(meta.cwd);
    const identity = cwd ? await codeIdentity(cwd).catch(() => null) : null;
    const remote = meta.remote ?? identity?.remote ?? null;
    const mismatch = () =>
      new SuperWikiError('INVALID_ARGUMENT', 'Codex 会话记录的代码仓库与原工作目录的当前仓库不匹配。');
    if (cwd && identity) {
      const direct = await findBinding(cwd);
      if (direct) {
        if (this.expected && direct.projectDir !== this.expected.projectDir)
          return { project: direct, remote, codeProject: null };
        const route = await this.match(direct, identity.remote, remote, true);
        if (!route) throw mismatch();
        return route;
      }
      if (remote && identity.remote && remote !== identity.remote) {
        const original = await this.repos.lookup(remote),
          current = await this.repos.lookup(identity.remote);
        if (!original || original.actual.id !== current?.actual.id) throw mismatch();
      }
      const list = await git(cwd, ['worktree', 'list', '--porcelain', '-z']);
      const dirs = list
        .split('\0')
        .filter((f) => f.startsWith('worktree '))
        .map((f) => f.slice(9));
      const linked = await this.select(dirs, remote, identity.common);
      if (linked) return linked;
    }
    if (remote) {
      this.locations ??= knownProjectLocations();
      const dirs = new Set(await this.locations);
      if (this.expected) dirs.add(this.expected.projectDir);
      const registered = await this.select(dirs, remote);
      if (registered) return registered;
    }
    throw new SuperWikiError(
      'PROJECT_NOT_JOINED',
      '未找到这条 Codex 会话所属代码项目的 Wiki 绑定。请在该项目的本地检出执行 superwiki project join <owner/wiki> 后重试。',
    );
  }
}
