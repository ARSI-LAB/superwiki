// Run only in the optional, installed ARSI runtime. All experiment state belongs to the selected team.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { createRuntime } from 'arsi';
import { format } from 'prettier';
import { collect } from './collect-github.mjs';
import { command, materializeIncumbent, publishSkill, sourceState } from './hub-git.mjs';
import { reviewBaseline, skillPath } from './review-baseline.mjs';
import { agentBinding, withExperimentEnv } from './experiment-env.mjs';
import { collectionRoles, loadRoles, reserve, saveRoles } from './pr-roles.mjs';
import { findingSummary, findingLimitSection, unmatchedSection } from './finding-report.mjs';
import { organizerStatus, readSelection } from './selection.mjs';
import { analyzerShards } from '../src/ingest/analyzer-shards.mjs';
import { atomicJson, digest, readJson, redact } from '../src/ingest/common.mjs';
import {
  effectiveRoutes,
  nativeTopics,
  reviewProtocol,
  routesPath,
  skillRoot,
} from '../src/review-layout.mjs';
import { defaultModel, defaultEffort } from '../src/codex.mjs';

const engine = fileURLToPath(new URL('../', import.meta.url));
const [action, dir] = process.argv.slice(2);
const request = await readJson(join(dir, 'request.json'));
const { target, id, headRepository = target } = request;
const state = join(dirname(dirname(dir)), 'targets', ...target.toLowerCase().split('/'));
await mkdir(state, { recursive: true });
const version = headRepository === target
  ? join(state, 'consumed.json')
  : join(state, 'forks', ...headRepository.split('/'), 'consumed.json');
const prior = (await readJson(version)) ?? { hashes: [], wikiPrs: [] };
const json = (name, data) => atomicJson(join(dir, name), data);
async function acknowledge(receipt) {
  await atomicJson(version, {
    ...prior,
    hashes: [...new Set([...prior.hashes, ...receipt.hashes])],
    cutoff: receipt.cutoff,
  });
}
async function publish() {
  const receipt = await readJson(join(dir, 'candidate.json'));
  if (receipt?.plan.target !== target || receipt.plan.id !== id) throw Error('候选与目标仓库不匹配。');
  const published =
    (await readJson(join(dir, 'published.json'))) ??
    (await publishSkill(
      await sourceState(state, target, headRepository),
      receipt.files,
      id,
      receipt.body,
      state,
      receipt.plan,
    ));
  await json('published.json', published);
  await acknowledge(receipt);
}
if (action === 'publish') await publish();
else {
  await evaluate();
  if ((await readJson(join(dir, 'outcome.json')))?.phase === 'ready') {
    const job = await readJson(join(dir, 'job.json'));
    await json('job.json', { ...job, phase: 'publishing' });
    await publish();
  }
}

async function evaluate() {
  const source = await sourceState(state, target, headRepository);
  if (headRepository !== target && source.oldBranch && !source.pr &&
      !source.api.alreadyClosed(source.oldBranch, source.base))
    throw Error('个人 fork 中已有同名分支，且找不到对应的更新 PR。请先确认该分支的用途。');
  const { files, trustedEntry, context } = reviewBaseline(source.git, source.trustedSha, source.parent);
  const roles = await loadRoles(state, target, target);
  const wikiPrs = new Set(prior.wikiPrs);
  for (const note of request.notes) {
    // Recognize target PR URLs and owner/repo#123 citations in the Wiki evidence.
    for (const match of note.body.matchAll(
      /(?:https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)|([\w.-]+\/[\w.-]+)#(\d+))/gi,
    )) {
      if ((match[1] ?? match[3]).toLowerCase() === target.toLowerCase())
        wikiPrs.add(Number(match[2] ?? match[4]));
    }
  }
  // Wiki citations are excluded from the current and future replay cohorts by collect().
  const history = join(state, 'target.git');
  const input = join(dir, 'input');
  await collect({
    repo: history,
    github: target,
    out: input,
    cacheDir: state,
    since: prior.cutoff,
    'state-dir': state,
    'require-confirmed': true,
    wikiPrs: [...wikiPrs],
  });
  const metadata = await readJson(join(input, 'collection.json'));
  const replay = await readJson(join(input, 'replay.json'));
  const wiki = request.notes.map((n) => ({
    id: 'wiki/' + digest(n.path),
    text: redact(n.body, { preserveMarkup: true }),
  }));
  const github = await readJson(join(input, 'github-shards.json'));
  const fresh = [...wiki, ...github].filter((s) => !prior.hashes.includes(digest(JSON.stringify(s))));
  if (!fresh.length) return json('outcome.json', { phase: 'unchanged', message: '没有新增学习材料。' });
  const prRoles = collectionRoles(
    metadata,
    replay,
    fresh.map((s) => s.id),
    target,
  );
  await saveRoles(state, target, reserve(roles, prRoles));
  await atomicJson(version, { ...prior, wikiPrs: [...wikiPrs] });
  prior.wikiPrs = [...wikiPrs];
  const checkpoint = { cutoff: metadata.trainingBefore, hashes: fresh.map((s) => digest(JSON.stringify(s))) };
  const skill = join(dir, 'incumbent');
  await materializeIncumbent(source.git, files, skill);
  const trustedEntryPath = join(dir, 'trusted-entry.md'),
    reviewContextPath = join(dir, 'review-context.json');
  await writeFile(trustedEntryPath, trustedEntry);
  await json('review-context.json', context);
  const extension = join(engine, 'src/arsi-plugin');
  const policy = parse(await readFile(join(extension, 'policies/cc-memory/policy.yaml'), 'utf8'));
  const recipe = parse(await readFile(join(engine, 'recipes/daily-cc-memory.recipe.yaml'), 'utf8'));
  Object.assign(recipe.application.config, {
    directory: skill,
    trustedEntryPath,
    routedTopics: nativeTopics(context.routes),
  });
  const paths = source.git(['ls-tree', '-r', '--name-only', '-z', source.parent]).split('\0').filter(Boolean);
  Object.assign(recipe.policy.config, {
    shards: analyzerShards(fresh),
    taskIds: replay.cases.map((c) => c.id),
    repositoryPaths: [...new Set(paths.map((p) => p.split('/').slice(0, 3).join('/')))].sort(),
  });
  recipe.bindings.agent = agentBinding(policy.defaults.bindings.agent, defaultModel, defaultEffort);
  Object.assign(recipe.bindings.evaluator.config, {
    manifestPath: join(input, 'replay.json'),
    repositoryPath: history,
    reviewContextPath,
    cacheDirectory: join(state, 'replay-cache'),
  });
  const recipePath = join(dir, 'recipe.yaml');
  await writeFile(recipePath, stringify(recipe));
  // Keep the CLI and fact reader rooted at the same writable ARSI project.
  const cli = join(engine, 'node_modules/arsi/dist/src/entries/cli/main.js');
  await withExperimentEnv(dir, (env) =>
    command(process.execPath, [cli, '--plugin-dir', extension, 'run', recipePath, '--id', id], {
      cwd: engine,
      env: { ...env, CC_MEMORY_MODEL: defaultModel, CC_MEMORY_EFFORT: defaultEffort },
      stdio: 'inherit',
      timeout: 7 * 3600000,
    }),
  );
  const runtime = await createRuntime({ rootDirectory: engine, homeDirectory: false });
  try {
    const record = await runtime.manager.get(id);
    const metrics = await readSelection(record, runtime.manager.facts);
    const report = {
      baseline: metrics.baseline,
      candidate: metrics.last ?? metrics.selected,
      cases: replay.cases.map((c) => c.id),
      wikiCount: fresh.filter((s) => s.id.startsWith('wiki/')).length,
      prCount: prRoles.learning.length,
    };
    if (!record.output.accepted) {
      const unchanged = (await organizerStatus(record, runtime.manager.facts)) === 'no-change';
      if (unchanged) await acknowledge(checkpoint);
      return json('outcome.json', { phase: unchanged ? 'unchanged' : 'rejected', ...report });
    }
    const summary = await findingSummary(record.output.measurementRef, runtime.manager);
    if (
      !summary ||
      summary.overLimitPrCount !== 0 ||
      metrics.selected.overLimitPrCount !== 0 ||
      metrics.selected.maxFindingsPerPr !== summary.maxFindingsPerPr
    )
      throw Error('候选未通过发布所需的回放检查。');
    const fact = await runtime.manager.facts.read('candidates', record.output.candidateRef);
    const tree = await runtime.manager.artifacts.readJson(fact.artifactRef);
    if (tree.kind !== 'file-tree') throw Error('ARSI 返回了无效的候选。');
    const next = Object.fromEntries(
      tree.files.map((f) => [
        skillRoot + '/' + skillPath(f.path),
        Buffer.from(f.base64, 'base64').toString('utf8'),
      ]),
    );
    const before = Object.fromEntries(
      files.map((f) => [skillRoot + '/' + f.path, source.git(['cat-file', 'blob', f.blob])]),
    );
    const oldRoutes = source.git(['show', source.parent + ':' + routesPath]);
    const routes = effectiveRoutes(context.routes, next[skillRoot + '/SKILL.md']);
    if (JSON.stringify(routes) !== JSON.stringify(JSON.parse(oldRoutes))) {
      before[routesPath] = oldRoutes;
      next[routesPath] = await format(JSON.stringify(routes), { parser: 'json' });
    }
    const changes = [...new Set([...Object.keys(before), ...Object.keys(next)])]
      .sort()
      .filter((path) => before[path] !== next[path])
      .map((path) => ({ path, before: before[path] ?? null, after: next[path] ?? null }));
    const body = [
      'ARSI 检视 Skill 更新',
      '<!-- superwiki:review-skill -->',
      '',
      '| 回放指标 | 现有 | 候选 |',
      '| --- | ---: | ---: |',
      ...Object.keys(metrics.baseline).map(
        (k) => '| ' + k + ' | ' + metrics.baseline[k] + ' | ' + metrics.selected[k] + ' |',
      ),
      '',
      findingLimitSection(summary),
      '',
      unmatchedSection(summary, target),
    ].join('\n');
    const plan = {
      id,
      target,
      headRepository,
      reviewProtocol,
      trustedSha: source.trustedSha,
      parent: source.parent,
      oldBranch: source.oldBranch,
      base: source.base,
      prNumber: source.pr?.number ?? null,
    };
    await json('candidate.json', { plan, body, files: tree.files, ...checkpoint });
    const perFile = changes.map(
      (c) =>
        '- ' + (c.before === null ? 'Added' : c.after === null ? 'Removed' : 'Updated') + ' `' + c.path + '`',
    );
    await json('outcome.json', {
      phase: 'ready',
      ...report,
      changes,
      body: [body, '## Skill files', perFile.join('\n')].join('\n\n'),
    });
  } finally {
    await runtime.dispose();
  }
}
