import { homedir } from 'node:os';
import path from 'node:path';
import { repoSlug, sameWikiProject, projectId as validateId } from '@superwiki/core';
import type { Appearance, ProjectSelection, Workspace } from '../shared.js';

interface TeamSettings {
  title?: string;
  projectId: string;
  repo: string;
  dirs: string[];
  notified: string[];
}
export interface Settings {
  version: 3;
  appearance: Appearance;
  teams: TeamSettings[];
  active: ProjectSelection | null;
}

export function emptySettings(): Settings {
  return { version: 3, appearance: 'system', teams: [], active: null };
}
export function readAppearance(value: unknown): Appearance {
  if (value === 'system' || value === 'light' || value === 'dark') return value;
  throw Error('请选择有效的外观。');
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
  return settings.teams.find((team) => sameWikiProject(team, { repo, projectId }));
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
function registeredTeam(settings: Settings, repo: string, projectId: string, dir: string) {
  const team = findTeam(settings, repo, projectId);
  if (!team?.dirs.includes(dir)) throw Error('工作台中找不到这个项目。');
  return team;
}
export function select(settings: Settings, repo: string, projectId: string, dir: string): Settings {
  const team = registeredTeam(settings, repo, projectId, dir);
  return { ...settings, active: { repo: team.repo, projectId, dir } };
}
export function remember(
  settings: Settings,
  repo: string,
  projectId: string,
  dir: string,
  details: { title?: string } = {},
): Settings {
  const existing = findTeam(settings, repo, projectId);
  const team = existing ?? { repo, projectId, dirs: [], notified: [] };
  const dirs = !team.dirs.includes(dir) ? [...team.dirs, dir] : team.dirs;
  const next = { ...team, dirs, ...details };
  const teams = existing
    ? settings.teams.map((item) => (item === existing ? next : item))
    : [...settings.teams, next];
  return select(
    {
      ...settings,
      teams: teams
        .map((t) => (t !== next ? { ...t, dirs: t.dirs.filter((d) => d !== dir) } : t))
        .filter((t) => t.dirs.length),
    },
    repo,
    projectId,
    dir,
  );
}
function firstSelection(teams: TeamSettings[], preferred?: TeamSettings): ProjectSelection | null {
  const team = preferred
    ? (teams.find((item) => sameWikiProject(item, preferred)) ??
      teams.find((item) => item.repo.toLowerCase() === preferred.repo.toLowerCase()) ??
      teams[0])
    : teams[0];
  return team ? { repo: team.repo, projectId: team.projectId, dir: team.dirs[0]! } : null;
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
  return {
    ...settings,
    teams,
    active: removingActive ? firstSelection(teams, teamToRemove) : settings.active,
  };
}
function wikiNames(repos: string[]) {
  return [...new Map(repos.map((repo) => [repo.toLowerCase(), repo])).values()];
}
export function workspace(settings: Settings, active: ProjectSelection | null): Workspace {
  const team = active && findTeam(settings, active.repo, active.projectId);
  return {
    wikis: wikiNames(settings.teams.map((team) => team.repo)),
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
    project: active,
    team: team
      ? {
          repo: team.repo,
          projectId: team.projectId,
          title: team.title ?? team.projectId,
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
    };
  });
  const result: Settings = {
    version: 3,
    appearance: readAppearance(data.appearance ?? 'system'),
    teams: teams.filter((team) => team.dirs.length),
    active: null,
  };
  const active = data.active === null ? null : object(data.active);
  if (!active || active.dir === null) return { ...result, active: firstSelection(result.teams) };
  return select(result, repoName(active.repo), validateId(active.projectId), directory(active.dir));
}
