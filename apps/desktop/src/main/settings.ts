import { homedir } from 'node:os';
import path from 'node:path';
import { repoSlug } from '@superwiki/core';
import type { ProjectSelection, Workspace } from '../shared.js';

interface TeamSettings {
  repo: string;
  prompt?: string;
  dirs: string[];
  notified: string[];
}
export interface Settings {
  version: 2;
  teams: TeamSettings[];
  active: ProjectSelection | null;
}

export function emptySettings(): Settings {
  return { version: 2, teams: [], active: null };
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
export function findTeam(settings: Settings, repo: string) {
  return settings.teams.find((team) => team.repo.toLowerCase() === repo.toLowerCase());
}
export function reviewScope(settings: Settings, repo: string) {
  const team = findTeam(settings, repo);
  if (!team) throw Error('工作台中找不到这个项目。');
  const active = settings.active;
  const dir = active?.repo === team.repo ? active.dir : null;
  return { repo: team.repo, projectDir: dir ?? (team.dirs.length === 1 ? team.dirs[0] : undefined) };
}
function registeredTeam(settings: Settings, repo: string, dir: string | null) {
  const team = findTeam(settings, repo);
  if (!team || (dir === null ? team.dirs.length > 0 : !team.dirs.includes(dir)))
    throw Error('工作台中找不到这个项目。');
  return team;
}
export function select(settings: Settings, repo: string, dir: string | null): Settings {
  const team = registeredTeam(settings, repo, dir);
  return { ...settings, active: { repo: team.repo, dir } };
}
export function remember(settings: Settings, repo: string, dir: string | null, prompt?: string): Settings {
  const existing = findTeam(settings, repo);
  const team = existing ?? { repo, dirs: [], notified: [] };
  if (dir && settings.teams.some((other) => other !== existing && other.dirs.includes(dir)))
    throw Error('这个本地目录已登记到另一个知识库。请先从工作台移除旧记录。');
  const dirs = dir && !team.dirs.includes(dir) ? [...team.dirs, dir] : team.dirs;
  const next = { ...team, dirs, ...(prompt ? { prompt } : {}) };
  const teams = existing
    ? settings.teams.map((item) => (item === existing ? next : item))
    : [...settings.teams, next];
  return select({ ...settings, teams }, repo, dir ?? dirs[0] ?? null);
}
export function removeProject(settings: Settings, selection = settings.active): Settings {
  if (!selection) throw Error('请先选择项目。');
  const { repo, dir } = selection;
  const teamToRemove = registeredTeam(settings, repo, dir);
  const teams = settings.teams.flatMap((team) => {
    if (team !== teamToRemove) return [team];
    const dirs = team.dirs.filter((item) => item !== dir);
    return dirs.length ? [{ ...team, dirs }] : [];
  });
  const removingActive = settings.active?.repo === teamToRemove.repo && settings.active.dir === dir;
  return { ...settings, teams, active: removingActive ? null : settings.active };
}
export function workspace(settings: Settings): Workspace {
  const active = settings.active;
  const team = active && findTeam(settings, active.repo);
  return {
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
    project: active?.dir ? { dir: active.dir, repo: active.repo } : null,
    team: team ? { repo: team.repo, ...(team.prompt ? { prompt: team.prompt } : {}) } : null,
    teams: settings.teams.map(({ repo, dirs }) => ({ repo, dirs })),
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
  if (data.version !== 2 || !Array.isArray(data.teams)) return invalid();
  const dirs = new Set<string>();
  const repos = new Set<string>();
  const teams = data.teams.map((value) => {
    const team = object(value);
    const repo = repoName(team.repo);
    if (repos.has(repo.toLowerCase()) || !Array.isArray(team.dirs)) return invalid();
    repos.add(repo.toLowerCase());
    const paths = team.dirs.map(directory);
    for (const dir of paths) {
      if (dirs.has(dir)) return invalid();
      dirs.add(dir);
    }
    return {
      repo,
      dirs: paths,
      notified: notifications(team.notified, repo),
      ...(typeof team.prompt === 'string' ? { prompt: team.prompt } : {}),
    };
  });
  const result: Settings = { version: 2, teams, active: null };
  if (data.active === null) return result;
  const active = object(data.active);
  return select(result, repoName(active.repo), active.dir === null ? null : directory(active.dir));
}
