import { AsyncLocalStorage } from 'node:async_hooks';
import { projectId } from './wiki-format.js';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { command, repoSlug } from './adapters.js';
import { SuperWikiError } from './errors.js';

export async function maybeRead(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export async function readJson<T>(file: string): Promise<T | null> {
  const bytes = await maybeRead(file);
  return bytes === null ? null : (JSON.parse(bytes.toString()) as T);
}

// Windows readers (including file indexers) can briefly deny rename/delete sharing.
export async function renameLocal(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || !['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '') || attempt >= 6)
        throw error;
      await delay(20 * 2 ** attempt);
    }
  }
}

type FileContents = string | Buffer | ((stage: string) => Promise<void>);
async function stagedWrite<T>(
  file: string,
  body: FileContents,
  mode: number,
  install: (stage: string) => Promise<T>,
) {
  await mkdir(dirname(file), { recursive: true });
  const stage = join(dirname(file), '.' + basename(file) + '.' + randomUUID());
  const write = typeof body === 'function' ? body(stage) : writeFile(stage, body, { flag: 'wx', mode });
  await write.catch(async (error) => {
    if (error.code !== 'EEXIST') await rm(stage, { force: true });
    throw error;
  });
  try {
    return await install(stage);
  } finally {
    await rm(stage, { force: true });
  }
}

export function atomicWrite(file: string, body: string | Buffer) {
  return stagedWrite(file, body, 0o600, (stage) => renameLocal(stage, file));
}

/** Publish the complete contents only if the destination is still absent. */
export function writeNewFile(file: string, body: FileContents, mode = 0o600) {
  return stagedWrite(file, body, mode, async (stage) => {
    try {
      await link(stage, file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
  });
}

export async function writeJson(file: string, value: unknown) {
  await atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
}

export async function scratch<T>(fn: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'superwiki-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Existing project files and repository blobs must never redirect reads or writes through a symlink.
export async function checked(root: string, ...parts: string[]) {
  const target = resolve(root, ...parts);
  const path = relative(root, target);
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep) || resolve(root, path) !== target)
    throw new Error('路径超出项目目录。');
  let current = root;
  for (const part of path.split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error('路径含符号链接：' + current);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw e;
    }
  }
  return target;
}

export async function locked<T>(file: string, fn: () => Promise<T>) {
  await mkdir(dirname(file), { recursive: true });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  const deadline = Date.now() + 120_000;
  try {
    for (;;) {
      try {
        db.exec('BEGIN IMMEDIATE');
        break;
      } catch (err) {
        if (!String(err).includes('database is locked') || Date.now() >= deadline) throw err;
        await delay(100);
      }
    }
    return await fn();
  } finally {
    db.close();
  }
}

export interface Project {
  projectId: string;
  projectDir: string;
  repo: string;
  skillPath: string;
  memberLogin?: string;
}
export async function projectRoot(cwd: string) {
  const root = await command('git', ['-C', resolve(cwd), 'rev-parse', '--show-toplevel']).catch((error) => {
    if (/not a git repository/i.test(String(error)))
      throw new SuperWikiError('PROJECT_NOT_JOINED', '请选择 Git 代码目录，或使用 --project <代码目录>。', {
        cause: error,
      });
    throw error;
  });
  return realpath(root.toString().replace(/[\r\n]+$/, ''));
}

export const skillRelative = '.agents/skills/superwiki/SKILL.md';
export async function findBinding(cwd: string): Promise<Project | null> {
  return readBinding(await projectRoot(cwd));
}

export async function readBinding(projectDir: string): Promise<Project | null> {
  const bytes = await maybeRead(await checked(projectDir, '.superwiki/config.json'));
  if (!bytes) return null;
  try {
    const config = JSON.parse(bytes.toString());
    if (typeof config?.repo !== 'string' || !config.projectId) return null;
    if (
      config.memberLogin !== undefined &&
      (typeof config.memberLogin !== 'string' || !/^[a-z\d][a-z\d-]*$/.test(config.memberLogin))
    )
      return null;
    return {
      projectDir,
      memberLogin: config.memberLogin as string | undefined,
      repo: repoSlug(config.repo),
      projectId: projectId(config.projectId),
      skillPath: join(projectDir, skillRelative),
    };
  } catch (cause) {
    if (cause instanceof SyntaxError || cause instanceof SuperWikiError) return null;
    throw cause;
  }
}

type WikiProject = Pick<Project, 'repo' | 'projectId'>;
export function sameRepository(a: string, b: string) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}
export function sameWikiProject(a: WikiProject, b: WikiProject) {
  return a.projectId === b.projectId && sameRepository(a.repo, b.repo);
}

type BoundSelection = WikiProject & { dir: string; memberLogin?: string | null };
export function matchesSelection(project: Project, expected: BoundSelection) {
  return (
    project.projectDir === expected.dir &&
    sameWikiProject(project, expected) &&
    (expected.memberLogin === undefined ||
      (!!expected.memberLogin && project.memberLogin === expected.memberLogin.toLowerCase()))
  );
}
const selection = new AsyncLocalStorage<BoundSelection>();
export function withProjectSelection<T>(bound: BoundSelection, action: () => T) {
  return selection.run(bound, action);
}
export async function binding(cwd: string): Promise<Project> {
  const project = await findBinding(cwd);
  if (!project)
    throw new SuperWikiError(
      'PROJECT_NOT_JOINED',
      '本项目尚未加入团队知识库，先用 superwiki wiki projects <owner/repo> 查询标识，再执行 superwiki project join <owner/repo> --project-id <标识>。',
    );
  const expected = selection.getStore();
  if (expected && !matchesSelection(project, expected)) throw Error('当前项目绑定已变化，请重新打开该操作。');
  return project;
}

export function local(p: Pick<Project, 'projectDir' | 'repo' | 'projectId'>, ...paths: string[]) {
  return checked(
    p.projectDir,
    '.superwiki',
    'projects',
    ...repoSlug(p.repo).toLowerCase().split('/'),
    projectId(p.projectId),
    ...paths,
  );
}

export function sha(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}
