import path from 'node:path';
import type { Workspace } from '../shared.js';

export interface Settings extends Workspace {
  notified: string[];
}

type Team = NonNullable<Workspace['team']>;
type Project = NonNullable<Workspace['project']>;

function isTeam(value: unknown): value is Team {
  return typeof value === 'object' && value !== null && 'repo' in value &&
    typeof value.repo === 'string' && value.repo.length > 0;
}

function isProject(value: unknown): value is Project {
  return isTeam(value) && 'dir' in value && typeof value.dir === 'string' && path.isAbsolute(value.dir);
}

export function readSettings(value: unknown): Settings {
  if (!value || typeof value !== 'object') throw Error('工作台配置格式无效。');
  const { project, team, notified, adminMode } = value as Record<string, unknown>;
  if ((project !== null && !isProject(project)) || (team !== null && !isTeam(team)))
    throw Error('工作台配置格式无效。');
  const repo = project?.repo ?? team?.repo;
  const prompt = team?.repo.toLowerCase() === repo?.toLowerCase() && typeof team?.prompt === 'string'
    ? team.prompt : undefined;
  const prefix = repo?.toLowerCase() + '#';
  return {
    adminMode: !!repo && adminMode === true,
    project: project ? { dir: project.dir, repo: project.repo } : null,
    team: repo ? { repo, ...(prompt ? { prompt } : {}) } : null,
    notified: Array.isArray(notified) && repo
      ? notified.filter((key): key is string => typeof key === 'string' && key.toLowerCase().startsWith(prefix))
        .map((key) => repo + key.slice(repo.length))
      : []
  };
}
