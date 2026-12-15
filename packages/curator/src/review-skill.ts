import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import {
  assetsRoot,
  git,
  github,
  binding,
  command,
  currentLogin,
  listTeamKnowledge,
  isMemberFile,
  locked,
  projectRemote,
  repoSlug,
  projectId as validId,
  writeJson,
} from '@superwiki/core';
import { readConfig } from './config.js';
import { paths as curatorPaths, readJson } from './state.js';

type Phase = 'running' | 'publishing' | 'failed' | 'ready' | 'published' | 'unchanged' | 'rejected';
interface Job {
  id: string;
  target: string;
  headRepository?: string;
  commit: string;
  phase: Phase;
  pid: number;
  startedAt: string;
  log: string;
  error?: string;
}
interface Config {
  projectDir?: string;
  target: string;
  latest?: string;
  retry?: string;
}
interface Outcome {
  baseline?: Record<string, number>;
  candidate?: Record<string, number>;
  cases?: string[];
  wikiCount?: number;
  prCount?: number;
  message?: string;
  changes?: { path: string; before: string | null; after: string | null }[];
  body?: string;
}
export interface ReviewSkillStatus {
  enabled: boolean;
  target: string;
  job?: Job;
  outcome?: Outcome;
  url?: string;
  retryCandidate?: string;
}
type ReviewScope = string | { repo: string; projectId: string; projectDir?: string };
async function wiki(project: ReviewScope) {
  const p = typeof project === 'string' ? await binding(project) : project;
  return { repo: repoSlug(p.repo), projectId: validId(p.projectId) };
}
function location(repo: string, projectId: string) {
  return join(
    process.env.SUPERWIKI_REVIEW_HOME || join(homedir(), '.superwiki', 'review-skill'),
    ...repoSlug(repo).toLowerCase().split('/'),
    validId(projectId),
  );
}
async function config(root: string): Promise<Config> {
  return (await readJson<Config>(join(root, 'config.json'))) ?? { target: '' };
}
async function status(
  root: string,
  settings: Config,
  repo: string,
  projectId: string,
  checkingLock = false,
): Promise<ReviewSkillStatus> {
  const { latest } = settings;
  const target = settings.projectDir ? settings.target : '';
  const enabled = (await readConfig(curatorPaths(repo, { projectId }).config)).tasks.reviewSkill.enabled;
  if (!latest) return { enabled, target };
  const dir = join(root, 'runs', latest);
  const job = await readJson<Job>(join(dir, 'job.json'));
  if (!job) return { enabled, target };
  const outcome = await readJson<Outcome & { phase: string }>(join(dir, 'outcome.json'));
  if (job.phase === 'running' || job.phase === 'publishing') {
    try {
      process.kill(job.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      job.phase = outcome?.phase === 'ready' ? 'ready' : 'failed';
      job.error = '上次进程已退出，可重新执行。';
    }
  }
  if (checkingLock && (job.phase === 'running' || job.phase === 'publishing'))
    throw Error('本机正在处理这项任务。');
  if (job.target !== target) return { enabled, target };

  const publication = await readJson<{ url: string }>(join(dir, 'published.json'));
  const retryCandidate = job.phase === 'failed' ? settings.retry : undefined;
  return { enabled, target, job, outcome, url: publication?.url, retryCandidate };
}
export async function reviewSkillStatus(project: ReviewScope) {
  const { repo, projectId } = await wiki(project);
  const root = location(repo, projectId);
  return status(root, await config(root), repo, projectId);
}
async function edit<T>(
  project: ReviewScope,
  fn: (root: string, settings: Config, current: ReviewSkillStatus) => Promise<T>,
) {
  const { repo, projectId } = await wiki(project);
  const root = location(repo, projectId);
  return locked(join(root, 'control.lock'), async () => {
    const settings = await config(root);
    const current = await status(root, settings, repo, projectId, true);
    return fn(root, settings, current);
  });
}
// The Wiki slug identifies the team's state. Only a bound code checkout can identify the PR destination.
async function mainRepository(project: ReviewScope, settings: Config) {
  const dir = (typeof project === 'string' ? project : project.projectDir) ?? settings.projectDir;
  if (!dir) throw Error('请先将本地代码项目接入这个 Wiki，以识别项目主仓。');
  const bound = await binding(dir);
  const targetWiki = await wiki(project);
  if (bound.repo.toLowerCase() !== targetWiki.repo.toLowerCase() || bound.projectId !== targetWiki.projectId)
    throw Error('本地项目的 Wiki 绑定已改变。');
  const upstream = (await git(dir, ['remote'])).split(/\r?\n/).includes('upstream');
  const remote = upstream
    ? await git(dir, ['config', '--get', 'remote.upstream.url'])
    : await projectRemote(dir);
  if (!remote) throw Error('无法识别项目主仓。请设置 GitHub upstream 或 origin，或只保留一个 GitHub 远端。');
  const slug = repoSlug(upstream ? remote : 'https://' + remote);
  const metadata = JSON.parse(await github(slug, ['api', 'repos/' + slug])) as {
    full_name: string;
    fork: boolean;
    parent?: { full_name: string };
  };
  const name = !upstream && metadata.fork ? metadata.parent?.full_name : metadata.full_name;
  if (!name) throw Error('GitHub 未返回项目主仓信息。');
  const target = repoSlug(name).toLowerCase();
  if (target === bound.repo.toLowerCase()) throw Error('当前检出指向团队 Wiki，请接入项目代码仓。');
  return { projectDir: bound.projectDir, target };
}
async function publicationHead(target: string, viaFork: boolean) {
  if (!viaFork) {
    const repo = JSON.parse(await github(target, ['api', 'repos/' + target]));
    if (repo.archived || !repo.permissions?.push)
      throw Error('当前账号无法向项目主仓推送。请检查仓库状态和写权限，或选择个人 fork。');
    return target;
  }
  const login = (await currentLogin()).toLowerCase();
  const matches = await github(target, [
    'api',
    '--paginate',
    'repos/' + target + '/forks?per_page=100',
    '--jq',
    '.[] | select((.owner.login | ascii_downcase) == "' + login + '") | .full_name',
  ]);
  if (!matches.trim()) throw Error('请先用当前 GitHub 账号 fork 项目主仓，再点「立即更新」。');
  const fork = repoSlug(matches.trim());
  const metadata = JSON.parse(await github(fork, ['api', 'repos/' + fork]));
  if (
    !metadata.fork ||
    metadata.owner?.login?.toLowerCase() !== login ||
    metadata.parent?.full_name?.toLowerCase() !== target ||
    !metadata.permissions?.push ||
    metadata.archived
  )
    throw Error('当前 GitHub 账号无法向该项目的个人 fork 推送更新分支。');
  return repoSlug(metadata.full_name).toLowerCase();
}
export async function rememberReviewProject(project: ReviewScope, action: 'enable' | 'update' = 'update') {
  return edit(project, async (root, settings) => {
    if (action === 'enable' && settings.projectDir && settings.target)
      return { projectDir: settings.projectDir, target: settings.target };
    const main = await mainRepository(project, settings);
    await writeJson(join(root, 'config.json'), {
      ...main,
      latest: main.target === settings.target ? settings.latest : undefined,
      retry: main.target === settings.target ? settings.retry : undefined,
    });
    return main;
  });
}
async function articles(project: ReviewScope) {
  const { repo, projectId } = await wiki(project);
  const local = typeof project === 'string' ? project : project.projectDir;
  const source = local
    ? await binding(local)
    : { repo, projectId, projectDir: join(location(repo, projectId), 'knowledge') };
  if (source.projectId !== projectId || source.repo.toLowerCase() !== repo.toLowerCase())
    throw Error('Wiki 绑定已更改。');
  const { snapshot, entries } = await listTeamKnowledge(source, '', true);
  return { snapshot, entries: entries.filter((entry) => !isMemberFile(projectId + '/' + entry.path)) };
}
export async function reviewSkillSources(project: ReviewScope) {
  const { snapshot, entries } = await articles(project);
  return { commit: snapshot.commit, entries: entries.map(({ path, title }) => ({ path, title })) };
}
// ARSI declares Node 24.x and its pinned Evaluator requires at least 24.19.
async function reviewNode(): Promise<string> {
  const supported = (version: string) =>
    /^v?24\.(\d+)\./.test(version) && Number(version.split('.')[1]) >= 19;
  if (!process.versions.electron && supported(process.versions.node)) return process.execPath;
  const current = await command('node', ['-p', 'JSON.stringify([process.version, process.execPath])'], {
    cwd: homedir(),
  }).catch(() => undefined);
  if (current) {
    const [version, file] = JSON.parse(current.toString()) as [string, string];
    if (supported(version)) return file;
  }
  const windows = process.platform === 'win32';
  const nvm = windows
    ? process.env.NVM_HOME
    : join(process.env.NVM_DIR ?? join(homedir(), '.nvm'), 'versions/node');
  if (nvm) {
    const versions = (await readdir(nvm).catch(() => [] as string[]))
      .filter((v) => /^v24\.\d+\.\d+$/.test(v) && supported(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (versions[0]) return join(nvm, versions[0], windows ? 'node.exe' : 'bin/node');
  }
  throw Error('检视 Skill 需要 Node.js 24.19 或更高的 24.x 版本，请将其加入 PATH。');
}
async function launch(
  root: string,
  settings: Config,
  job: Job,
  action: 'generate' | 'publish',
  repo: string,
  projectId: string,
) {
  const dir = join(root, 'runs', job.id);
  const log = await open(job.log, 'a', 0o600);
  try {
    const program = await reviewNode();
    const child = spawn(program, [join(assetsRoot(), 'review-skill', 'job.mjs'), action, dir], {
      cwd: dir,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log.fd, log.fd, 'ipc'],
      env: {
        ...process.env,
        PATH: dirname(program) + delimiter + process.env.PATH,
        GIT_TERMINAL_PROMPT: '0',
        GH_PROMPT_DISABLED: '1',
      },
    });
    await once(child, 'spawn');
    try {
      await writeJson(join(dir, 'job.json'), {
        ...job,
        pid: child.pid,
        error: undefined,
        phase: action === 'generate' ? 'running' : 'publishing',
      });
      await writeJson(join(root, 'config.json'), { ...settings, latest: job.id });
      await new Promise<void>((ok, fail) => child.send(true, (error) => (error ? fail(error) : ok())));
    } catch (error) {
      if (child.connected) child.disconnect();
      throw error;
    } finally {
      child.unref();
    }
  } finally {
    await log.close();
  }
  return status(root, { ...settings, latest: job.id }, repo, projectId);
}
export function generateReviewSkill(
  project: ReviewScope,
  stateDir?: string,
  manual = typeof project === 'string',
) {
  return edit(project, async (root, settings, current) => {
    const retry = current.job?.phase === 'ready' ? current.job.id : current.retryCandidate;
    // A scheduled run must not hide a candidate awaiting publication.
    if (retry && !manual) return current;
    const main = await mainRepository(project, settings);
    const { repo, projectId } = await wiki(project);
    if (typeof project !== 'string' && !project.projectDir && settings.target !== main.target)
      throw Error('项目主仓已变更，请从目标代码项目手动执行检视更新。');
    const preferences = await readConfig(curatorPaths(repo, { stateDir, projectId }).config);
    const headRepository = await publicationHead(main.target, preferences.reviewSkillViaFork === true);
    const { snapshot, entries } = await articles(project);
    const notes = entries.map(({ path, body }) => ({ path, body }));
    const id = 'review-' + randomUUID();
    const dir = join(root, 'runs', id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeJson(join(dir, 'request.json'), {
      id,
      target: main.target,
      headRepository,
      wiki: snapshot.repo,
      commit: snapshot.commit,
      notes,
    });
    return launch(
      root,
      { ...main, retry: main.target === current.target ? retry : undefined },
      {
        id,
        target: main.target,
        headRepository,
        commit: snapshot.commit,
        phase: 'running',
        startedAt: new Date().toISOString(),
        pid: 0,
        log: join(dir, 'job.log'),
      },
      'generate',
      repo,
      projectId,
    );
  });
}
export function publishReviewSkill(project: ReviewScope, id: string) {
  return edit(project, async (root, settings, current) => {
    const { repo, projectId } = await wiki(project);
    const job =
      current.retryCandidate && id === current.retryCandidate
        ? (await status(root, { ...settings, latest: id, retry: undefined }, repo, projectId)).job
        : current.job;
    if (!job || id !== job.id || job.phase !== 'ready') throw Error('请重新预览当前已通过评测的候选。');
    const main = await mainRepository(project, settings);
    if (main.target !== job.target) throw Error('候选不属于当前项目主仓，请重新生成。');
    const preferences = await readConfig(curatorPaths(repo, { projectId }).config);
    const head = await publicationHead(main.target, preferences.reviewSkillViaFork === true);
    if ((job.headRepository ?? job.target) !== head)
      throw Error('提交来源已改变，请点「立即更新」从新来源重新评测。');
    return launch(root, main, job, 'publish', repo, projectId);
  });
}
