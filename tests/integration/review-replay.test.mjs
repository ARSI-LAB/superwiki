import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  apply,
  describeReplay,
  evaluatorSources,
  patchPath,
  readReviewInput,
  readSkill,
  withAccounting,
} from '../../apps/cli/dist/assets/review-skill/src/evaluator-plugin/index.mjs';

test('CLI 分发的回放插件按同一份变更准备缓存与评测，发起模型调用前先计量', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'superwiki-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
    }).trim();
  function commit(text) {
    git(
      '-c',
      'user.name=Team',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      text,
      '--allow-empty',
    );
    return git('rev-parse', 'HEAD');
  }
  git('init', '--quiet', '--template=');
  const baseSha = commit('base');
  await writeFile(join(dir, 'file.txt'), 'a\nb\n');
  git('add', 'file.txt');
  const headSha = commit('head');
  const config = {
    repositoryPath: dir,
    skillDirectory: dir,
    reviewContextPath: join(dir, 'context.json'),
    manifestPath: join(dir, 'manifest.json'),
    chargeTracked: true,
  };
  const cases = ['1', '2', '3'].map((id) => ({
    id,
    baseSha,
    headSha,
    labels: [{ id: 'fix', kind: 'confirmed_fix', description: 'fix', path: 'file.txt' }],
  }));
  await writeFile(config.manifestPath, JSON.stringify({ cases }));
  await writeFile(join(dir, 'SKILL.md'), '# Review');
  await writeFile(
    config.reviewContextPath,
    JSON.stringify({
      version: 1,
      incumbentIndex: '# Review',
      documents: { 'AGENTS.md': 'Rules' },
      routes: [],
    }),
  );
  const sources = evaluatorSources.map((url) => basename(fileURLToPath(url))).sort();
  assert.deepEqual(sources, (await readdir(new URL('.', evaluatorSources[0]))).sort());
  assert.match(await readFile(patchPath, 'utf8'), /name: \.\/index\.mjs/);
  const plugins = {};
  apply({
    evaluator: {
      register(kind, name, parse, create) {
        plugins[kind] = { name, instance: create(parse(config)) };
      },
    },
  });
  assert.equal(plugins.benchmark.name, 'pr-review-replay');
  assert.equal(plugins.solver.name, 'pr-review-skill');
  const { input } = await plugins.benchmark.instance.prepare(cases[0]);
  const replay = await describeReplay(dir, cases[0], await readReviewInput(config), await readSkill(dir));
  assert.equal(replay.changedLines, input.payload.changedLines);
  assert.equal(replay.changedLines, 2);
  assert.equal(replay.findingLimit, 3);
  const bin = join(dir, 'bin');
  const stub =
    process.platform === 'win32' ? join(bin, 'node_modules/@openai/codex/bin/codex.js') : join(bin, 'codex');
  await mkdir(dirname(stub), { recursive: true });
  await writeFile(
    stub,
    `#!/usr/bin/env node
    const fs = require('node:fs');
    fs.readFileSync(0);
    fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], '{"findings":[]}');
  `,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = bin + delimiter + path;
  t.after(() => {
    process.env.PATH = path;
  });
  const charges = [];
  const context = { charge: async (...args) => charges.push(args) };
  const solve = () => plugins.solver.instance.solve(input, null, {});
  await assert.rejects(solve(), /Missing RSI model-call accounting context/);
  const { observations } = await withAccounting(context, solve);
  assert.deepEqual(charges, [['modelCalls', 1]]);
  for (const key of ['changedLines', 'findingLimit', 'skillDigest', 'patchDigest', 'promptDigest'])
    assert.equal(observations[key], replay[key], key);
});
