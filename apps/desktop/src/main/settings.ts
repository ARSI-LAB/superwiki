import { homedir } from 'node:os';
import path from 'node:path';
import { repoSlug, projectId as validateId } from '@superwiki/core';
import type { ProjectSelection, Workspace } from '../shared.js';

interface TeamSettings {
  title?: string;
  projectId: string;
  repo: string;
  prompt?: string;
  dirs: string[];
  notified: string[];
}
export interface Settings {
  version: 3;
  teams: TeamSettings[];
  active: ProjectSelection | null;
  pendingSetup?: Workspace['pendingSetup'];
  wikis: string[];
}

export function emptySettings(): Settings {
  return { version: 3, teams: [], active: null, wikis: [] };
}
function invalid(): never {
  throw Error('工作台配置格式无效。');
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function repoName(value: unknown) {
  return typeof value === 'string' && repoSlug(value) === value ? value : invalid();
}
function directory(value: unknown) {
  return typeof value === 'string' && path.isAbsolute(value) ? value : invalid();
}
export function findTeam(settings: Settings, repo: string, projectId: string) {
  return settings.teams.find(
    (team) => team.repo.toLowerCase() === repo.toLowerCase() && team.projectId === projectId,
  );
}
export function reviewScope(settings: Settings, repo: string, projectId: string) {
  const team = findTeam(settings, repo, projectId);
  if (!team) throw Error('工作台中找不到这个项目。');
  const active = settings.active;
  const dir = active?.repo === team.repo && active.projectId === projectId ? active.dir : null;
  return {
    repo: team.repo,
    projectId,
    projectDir: dir ?? (team.dirs.length === 1 ? team.dirs[0] : undefined),
  };
}
function registeredTeam(settings: Settings, repo: string, projectId: string, dir: string | null) {
  const team = findTeam(settings, repo, projectId);
  if (!team || (dir === null ? team.dirs.length > 0 : !team.dirs.includes(dir)))
    throw Error('工作台中找不到这个项目。');
  return team;
}
export function select(settings: Settings, repo: string, projectId: string, dir: string | null): Settings {
  const team = registeredTeam(settings, repo, projectId, dir);
  return { ...settings, pendingSetup: undefined, active: { repo: team.repo, projectId, dir } };
}
export function remember(
  settings: Settings,
  repo: string,
  projectId: string,
  dir: string | null,
  details: { prompt?: string; title?: string } = {},
): Settings {
  const existing = findTeam(settings, repo, projectId);
  const team = existing ?? { repo, projectId, dirs: [], notified: [] };
  const dirs = dir && !team.dirs.includes(dir) ? [...team.dirs, dir] : team.dirs;
  const next = { ...team, dirs, ...details };
  const teams = existing
    ? settings.teams.map((item) => (item === existing ? next : item))
    : [...settings.teams, next];
  return select(
    {
      ...settings,
      teams: teams.map((t) => (dir && t !== next ? { ...t, dirs: t.dirs.filter((d) => d !== dir) } : t)),
    },
    repo,
    projectId,
    dir ?? dirs[0] ?? null,
  );
}
function firstSelection(teams: TeamSettings[], preferredRepo?: string): ProjectSelection | null {
  const team = teams.find((team) => team.repo === preferredRepo) ?? teams[0];
  return team ? { repo: team.repo, projectId: team.projectId, dir: team.dirs[0] ?? null } : null;
}
export function removeProject(settings: Settings, selection = settings.active): Settings {
  if (!selection) throw Error('请先选择项目。');
  const { repo, projectId, dir } = selection;
  const teamToRemove = registeredTeam(settings, repo, projectId, dir);
  const teams = settings.teams.flatMap((team) => {
    if (team !== teamToRemove) return [team];
    const dirs = team.dirs.filter((item) => item !== dir);
    return dirs.length ? [{ ...team, dirs }] : [];
  });
  const removingActive =
    settings.active?.repo === teamToRemove.repo &&
    settings.active.projectId === projectId &&
    settings.active.dir === dir;
  const pending = settings.pendingSetup;
  return {
    ...settings,
    teams,
    ...(pending?.repo === teamToRemove.repo && pending.projectId === projectId
      ? { pendingSetup: undefined }
      : {}),
    active: removingActive ? firstSelection(teams, teamToRemove.repo) : settings.active,
  };
}
function wikiNames(repos: string[]) {
  return [...new Map(repos.map((repo) => [repo.toLowerCase(), repo])).values()];
}
export function rememberWiki(settings: Settings, repo: string, dir: string | null): Settings {
  return {
    ...settings,
    wikis: wikiNames([...settings.wikis, repo]),
    ...(!settings.active && { pendingSetup: { repo, dir } }),
  };
}
export function workspace(settings: Settings): Workspace {
  const active = settings.active;
  const team = active && findTeam(settings, active.repo, active.projectId);
  return {
    ...(settings.pendingSetup ? { pendingSetup: settings.pendingSetup } : {}),
    wikis: wikiNames([...settings.wikis, ...settings.teams.map((team) => team.repo)]),
    parentLabels: Object.fromEntries(
      settings.teams.flatMap(({ dirs }) =>
        dirs.map((dir) => {
          const parent = path.dirname(dir);
          const relative = path.relative(homedir(), parent);
          const outsideHome =
            relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
          return [dir, outsideHome ? parent : path.join('~', relative)];
        }),
      ),
    ),
    project: active?.dir ? { dir: active.dir, repo: active.repo, projectId: active.projectId } : null,
    team: team
      ? {
          repo: team.repo,
          projectId: team.projectId,
          title: team.title ?? team.projectId,
          ...(team.prompt ? { prompt: team.prompt } : {}),
        }
      : null,
    teams: settings.teams.map(({ repo, projectId, title, dirs }) => ({
      repo,
      projectId,
      title: title ?? projectId,
      dirs,
    })),
  };
}
function notifications(value: unknown, repo: string) {
  return Array.isArray(value)
    ? value
        .filter(
          (key): key is string =>
            typeof key === 'string' && key.toLowerCase().startsWith(repo.toLowerCase() + '#'),
        )
        .map((key) => repo + key.slice(repo.length))
    : [];
}
export function readSettings(value: unknown): Settings {
  const data = object(value);
  if (data.version !== 3 || !Array.isArray(data.teams)) return invalid();
  const dirs = new Set<string>();
  const repos = new Set<string>();
  const teams = data.teams.map((value) => {
    const team = object(value);
    const repo = repoName(team.repo);
    const projectId = validateId(team.projectId);
    if (repos.has(repo.toLowerCase() + '/' + projectId) || !Array.isArray(team.dirs)) return invalid();
    repos.add(repo.toLowerCase() + '/' + projectId);
    const paths = team.dirs.map(directory);
    for (const dir of paths) {
      if (dirs.has(dir)) return invalid();
      dirs.add(dir);
    }
    return {
      repo,
      dirs: paths,
      projectId,
      notified: notifications(team.notified, repo),
      ...(typeof team.title === 'string' && team.title.trim() ? { title: team.title } : {}),
      ...(typeof team.prompt === 'string' ? { prompt: team.prompt } : {}),
    };
  });
  const wikis =
    data.wikis === undefined ? [] : Array.isArray(data.wikis) ? data.wikis.map(repoName) : invalid();
  const result: Settings = { version: 3, teams, active: null, wikis };
  if (data.active === null) {
    if (!data.pendingSetup) return { ...result, active: firstSelection(teams) };
    const pending = object(data.pendingSetup);
    const repo = repoName(pending.repo);
    const projectId = pending.projectId === undefined ? undefined : validateId(pending.projectId);
    if (projectId) registeredTeam(result, repo, projectId, null);
    return {
      ...result,
      pendingSetup: { repo, projectId, dir: pending.dir === null ? null : directory(pending.dir) },
    };
  }
  const active = object(data.active);
  return select(
    result,
    repoName(active.repo),
    validateId(active.projectId),
    active.dir === null ? null : directory(active.dir),
  );
}
