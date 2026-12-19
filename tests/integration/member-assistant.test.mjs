import { draftTools } from '../../packages/curator/dist/project-tools.js';
import { callAgentTool } from './fixtures/agent-tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  appendFile,
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  readdir,
  realpath,
  rm,
  utimes,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  collectorService,
  rollout,
  exampleExperience,
  extraction,
  jsonl,
  output,
} from './fixtures/collector-service.mjs';
import { installGh } from './fixtures/install-gh.mjs';
import {
  configAt,
  memberDefaults,
  optionsFor,
  reviewSlot,
} from '../../packages/curator/dist/member-state.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
test('整理时间使用本地日历，周末也按每天指定时间触发', () => {
  const now = new Date(2026, 10, 28, 12);
  const previous = new Date(reviewSlot(memberDefaults, now));
  const next = new Date(reviewSlot(memberDefaults, now, true));
  assert.equal(previous.getDate(), 27);
  assert.equal(previous.getHours(), 18);
  assert.equal(next.getDate(), 28);
  assert.equal(reviewSlot({ ...memberDefaults, reviewEnabled: false }, now), undefined);
  assert.throws(() => optionsFor(memberDefaults, { time: '24:10' }));
});

test('无效的个人自动化配置恢复为关闭状态', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'superwiki-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = path.join(root, 'config.json');
  for (const invalid of [{ frequency: 'unknown' }, { enabled: 'false' }, { login: 'other' }]) {
    await writeFile(config, JSON.stringify({ ...memberDefaults, login: 'demo', enabled: true, ...invalid }));
    const result = await configAt({ config, project: { memberLogin: 'demo' } });
    assert.deepEqual(result, {
      ...memberDefaults,
      enabled: false,
      login: 'demo',
      enabledAt: result.enabledAt,
    });
  }
});

test('成员助手在读取配置和取锁前核对启动时的仓库、项目和成员', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-worker-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exec('git', ['init', '-q', dir]);
  await mkdir(path.join(dir, '.superwiki'));
  const project = { repo: 'example/wiki', projectId: 'storefront', memberLogin: 'demo' };
  await writeFile(path.join(dir, '.superwiki/config.json'), JSON.stringify(project));
  const start = ({ repo, projectId, memberLogin }) =>
    exec(
      process.execPath,
      [
        path.join(path.dirname(cli), 'curator.js'),
        '--member-project',
        dir,
        '--member-task',
        'review',
        '--repo',
        repo,
        '--project-id',
        projectId,
        '--member-login',
        memberLogin,
      ],
      { env: { ...process.env, SUPERWIKI_MEMBER_HOME: path.join(dir, 'assistants') } },
    );
  for (const changed of [{ repo: 'other/wiki' }, { projectId: 'other' }, { memberLogin: 'other' }])
    await assert.rejects(start({ ...project, ...changed }), /项目绑定已变化/);
  await start({ ...project, repo: 'Example/Wiki' });
});

test('分钟间隔从开启时间起算，跳过休眠期间错过的重复触发', () => {
  const now = new Date(2026, 10, 28, 12, 13, 42);
  const interval = {
    ...memberDefaults,
    frequency: 'interval',
    enabledAt: now.toISOString(),
    reviewMinutes: 7,
  };
  const first = new Date(now.getTime() + 7 * 60_000);
  assert.equal(reviewSlot(interval, now), undefined);
  assert.equal(reviewSlot(interval, now, true), first.toISOString());
  assert.equal(reviewSlot(interval, first), first.toISOString());
  assert.equal(reviewSlot(interval, first, true), new Date(first.getTime() + 7 * 60_000).toISOString());
  assert.throws(() => optionsFor(memberDefaults, { reviewMinutes: 0 }));
  const afterSleep = new Date(now.getTime() + 30 * 60_000);
  assert.equal(reviewSlot(interval, afterSleep), new Date(now.getTime() + 28 * 60_000).toISOString());
});

// 这条流程会反复启动 CLI 和 Git 子进程。Windows 上预留启动时间，单步仍由 until 限时。
const flowTimeout = process.platform === 'win32' ? 300_000 : 150_000;
test('后台助手整理、分享预览、定时和手动检查、版本检查及确认回复', { timeout: flowTimeout }, async (t) => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-assistant-')));
  const project = path.join(temp, 'project');
  const bin = path.join(temp, 'bin');
  const repo = 'example/team-wiki';
  const bare = path.join(temp, 'remote.git');
  const model = await collectorService(t);
  const env = {
    ...process.env,
    ...model.env,
    SUPERWIKI_PROJECTS_HOME: path.join(temp, 'joined-projects'),
    PATH: bin + path.delimiter + process.env.PATH,
    GH_STATE: path.join(temp, 'gh.json'),
    SUPERWIKI_MEMBER_HOME: path.join(temp, 'assistants'),
    CODEX_HOME: path.join(temp, 'codex-home'),
    SUPERWIKI_TEST_REPO: repo,
    GH_BARE: bare,
    GIT_CONFIG_GLOBAL: path.join(temp, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    CALLS: path.join(temp, 'calls'),
  };
  const run = (cmd, args) => exec(cmd, args, { env, cwd: project });
  const call = async (...args) => JSON.parse((await run(process.execPath, [cli, ...args, '--json'])).stdout);
  const store = async () => JSON.parse(await readFile(env.GH_STATE, 'utf8'));
  const save = (data) => writeFile(env.GH_STATE, JSON.stringify(data));
  const status = () => call('assistant', 'status');
  const until = async (condition, timeout = 12_000) => {
    const end = Date.now() + timeout;
    let state;
    do {
      state = await status();
      if (condition(state)) return state;
      await wait(150);
    } while (Date.now() < end);
    assert.fail('助手状态 ' + JSON.stringify(state));
  };
  async function scan() {
    const before = (await status()).progress.lastScan;
    await call('assistant', 'scan');
    // 回复可在扫描中途出现；lastScan 在工作器完成整轮扫描后才更新。
    return until((s) => !s.taskBusy.scan && s.progress.lastScan > (before ?? ''));
  }
  await Promise.all([mkdir(project), mkdir(bin)]);
  t.after(async () => {
    await call('assistant', 'disable').catch(() => {});
    await rm(temp, { recursive: true, force: true });
  });
  await installGh(bin, new URL('./fixtures/member-gh.mjs', import.meta.url));
  const fake = `
    import { writeFileSync, readFileSync, appendFileSync } from 'node:fs';
    const args=process.argv.slice(2);
    if(args.includes('mcp')) { console.log('[{"name":"remote","enabled":true}]'); process.exit(0); }
    if(args[args.indexOf('--sandbox')+1]!=='read-only') process.exit(3);
    const prompt=readFileSync(0,'utf8');
    if(prompt.startsWith('审查以下')) {
      if(!args.includes('--ignore-user-config') || !args.includes('--ephemeral') ||
        !args.includes('shell_tool') || args.includes('-C') || process.env.SUPERWIKI_AGENT_TOKEN) process.exit(3);
      const fields=JSON.parse(prompt.trim().split('\\n').at(-1));
      appendFileSync(process.env.CALLS,fields.length===1?'comment-check\\n':'check\\n');
      const field=fields.find(({text})=>text.startsWith('# 模拟敏感内容'))?.field;
      writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({findings:field===undefined?[]:[{field,category:'confidential'}]}));
      process.exit(0);
    }
    if(!args.includes('mcp_servers.remote.enabled=false') || args.includes('--ignore-user-config') ||
      args[args.indexOf('-C')+1]!==process.cwd()) process.exit(3);
    if(!prompt.includes('原生记忆')) process.exit(4);
    const bounty=prompt.includes('根据以下团队提问');
    appendFileSync(process.env.CALLS,(bounty?'bounty':'review')+'\\n');
    const call = ${callAgentTool};
    if(bounty) {
      const {detail}=JSON.parse(prompt.trim().split('\\n').at(-1));
      if(detail.comments.at(-1)?.body==='模型不可用') {
        console.error('ERROR: The model is not supported. private-input');
        process.exit(1);
      }
      if(detail.comments.at(-1)?.body==='敏感自动回复') {
        try { await call('send_reply',{body:'ghp_'+'A'.repeat(32)}); } catch {}
      }
      else if(detail.comments.at(-1)?.body==='敏感转交') {
        try { await call('request_human',{reason:'# 模拟敏感内容'}); } catch {}
      }
      else if (prompt.includes('本轮任务是修订本人投稿') && detail.comments.at(-1)?.body!=='请按意见修订') {
        try { await call('revise_submission',{edits:JSON.stringify([{path:detail.thread.files[0],body:'# 模拟敏感内容'}])}); } catch {}
      }
      else if (detail.comments.at(-1)?.body==='请按意见修订') await call('revise_submission',{edits:JSON.stringify([{path:detail.thread.files[0],body:'# 已按意见修订并验证'}])});
      else if (detail.comments.at(-1)?.body==='已经解决') {}
      else if(detail.comments.findLast(c=>c.author?.login==='alice')?.body==='需要现场验证') await call('request_human',{reason:'请在 Windows 现场补充日志。'});
      else if(detail.comments.some(c=>c.body==='请自动回复')) await call('send_reply',{body:'已核实当前版本。'});
      else if (prompt.includes('本次仅允许使用 prepare_reply')) await call('prepare_reply',{body:'回放检查通过，请核对版本。'});
      else await call('send_reply',{body:'自动核验回放通过。'});
    }
    else await call('write_draft',{file:'checkpoint',body:'# 恢复检查点\\n临时项目回放检查通过。',version:''});
    writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({summary:'完成'}));`;
  if (process.platform === 'win32') {
    const dir = path.join(bin, 'node_modules/@openai/codex/bin');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(bin, 'codex.cmd'), '');
    await writeFile(path.join(dir, 'codex.js'), fake);
  } else await writeFile(path.join(bin, 'codex'), '#!/usr/bin/env node\n' + fake, { mode: 0o755 });
  await run('git', ['init', '-q', '-b', 'main']);
  await run('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  await run('git', [
    'config',
    '--file',
    env.GIT_CONFIG_GLOBAL,
    'url.' + bare + '.insteadOf',
    'https://github.com/' + repo + '.git',
  ]);
  const issue = {
    number: 7,
    url: 'https://github.com/' + repo + '/issues/7',
    title: '如何恢复？',
    body: '请验证重放。',
    updatedAt: new Date().toISOString(),
    labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
    assignees: [{ login: 'demo' }],
    comments: [],
    author: { login: 'alice' },
    state: 'OPEN',
  };
  await save({ issues: [issue], pulls: {}, labels: [] });
  await call('wiki', 'init', repo);
  await call('wiki', 'add-project', repo, '--project-id', 'storefront');
  await call('project', 'join', repo, '--project-id', 'storefront');
  assert.equal((await status()).config.enabled, false);
  await assert.rejects(
    call('assistant', 'configure', '--bounty-mode', 'daily', '--bounty-time', '24:10'),
    /HH:MM/,
  );
  const target = new Date(Date.now() + 3600_000);
  const clock = [target.getHours(), target.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  const daily = await call(
    'assistant',
    'enable',
    '--review-enabled',
    'off',
    '--bounty-mode',
    'daily',
    '--bounty-time',
    clock,
  );
  assert.equal(daily.config.bountyTime, clock);
  assert.ok(Date.parse(daily.progress.nextScan) > Date.now());
  await wait(1100);
  assert.equal((await status()).progress.lastScan, undefined);
  await call('assistant', 'disable');
  // Resume as if the machine was off during yesterday's scheduled check.
  const [assistantDir] = (await readdir(env.SUPERWIKI_MEMBER_HOME, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  const dailyFile = path.join(env.SUPERWIKI_MEMBER_HOME, assistantDir.name, 'config.json');
  const dailyConfig = JSON.parse(await readFile(dailyFile, 'utf8'));
  await writeFile(
    dailyFile,
    JSON.stringify({
      ...dailyConfig,
      enabled: true,
      bountyEnabledAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
    }),
  );
  await call('assistant', 'enable');
  const caughtUp = await until((s) => s.progress.lastScan && !s.taskBusy.scan);
  await wait(1100);
  assert.equal((await status()).progress.lastScan, caughtUp.progress.lastScan);
  await call('assistant', 'configure', '--bounty-mode', 'poll', '--poll-minutes', '60');
  const polled = await until((s) => !s.taskBusy.scan && s.progress.lastScan > caughtUp.progress.lastScan);
  assert.deepEqual(polled.workers, { review: false, scan: true });
  assert.equal(polled.replies.length, 0);
  assert.equal(polled.progress.scanManualAt, undefined);
  assert.equal((await store()).issues[0].comments.length, 1);
  assert.match((await store()).issues[0].comments[0].body, /自动核验回放通过/);
  const memory = path.join(env.CODEX_HOME, 'memories_v2');
  await mkdir(memory, { recursive: true });
  await writeFile(path.join(memory, 'memory_summary.md'), '# 本地记忆\n');
  const stateDir = path.dirname(dailyFile);
  const workerToken = async (task) =>
    JSON.parse(await readFile(path.join(stateDir, 'worker-' + task, 'process.lock'), 'utf8')).token;
  await call('assistant', 'configure', '--review-enabled', 'on');
  const originalReview = await workerToken('review');
  await call('assistant', 'configure', '--bounty-enabled', 'off');
  assert.equal(await workerToken('review'), originalReview);
  const changed = await store();
  changed.issues[0].body += ' 补充核对。';
  await save(changed);
  const manualScan = await scan();
  const [first] = manualScan.replies;
  assert.match(first.body, /请核对版本/);
  assert.ok(manualScan.progress.scanManualAt);
  const manualHistory = manualScan.runs.find((run) => run.task === 'scan');
  assert.equal(manualHistory.status, 'completed');
  assert.equal(manualHistory.manual, true);
  assert.ok(
    manualHistory.discussions.some((item) => item.kind === 'Issue' && item.url.endsWith('/issues/7')),
  );
  assert.equal((await status()).progress.reviewManualAt, undefined);
  assert.deepEqual((await status()).workers, { review: true, scan: false });
  await call('assistant', 'configure', '--bounty-enabled', 'on');
  assert.equal(await workerToken('review'), originalReview);
  await until((s) => !s.taskBusy.scan && s.progress.lastScan > manualScan.progress.lastScan);
  const scanToken = await workerToken('scan');
  await call('assistant', 'configure', '--review-enabled', 'off');
  assert.equal(await workerToken('scan'), scanToken);
  await call('assistant', 'configure', '--bounty-enabled', 'off', '--review-enabled', 'on');
  const state = await store();
  assert.equal(state.issues[0].comments.length, 2);
  assert.match(state.issues[0].comments[1].body, /自动核验回放通过/);
  assert.doesNotMatch(state.issues[0].comments[1].body, /请核对版本/);
  state.issues[0].comments.push({ author: { login: 'alice' }, body: '补充：请验证当前版本' });
  await save(state);
  const bodyFile = path.join(temp, 'reply.md');
  await writeFile(bodyFile, '成员核实后编辑的回复。');
  const reply = (version) =>
    call('assistant', 'reply', '--issue', '7', '--revision', version, '--body-file', bodyFile);
  await assert.rejects(reply(first.version), /讨论已变化|重新预览/);
  const [second] = (await scan()).replies;
  assert.ok(second);
  assert.notEqual(second.version, first.version);
  const memberUrl = new URL('../../packages/curator/dist/member.js', import.meta.url);
  const editReply = (version, body, action) =>
    run(process.execPath, [
      '--input-type=module',
      '-e',
      `import { memberReply } from ${JSON.stringify(memberUrl.href)};
     await memberReply(process.cwd(),7,...${JSON.stringify([version, body, action])});`,
    ]);
  await editReply(second.version, '本地已编辑', 'save');
  const stable = await store();
  await save({ ...stable, omitAssignments: true });
  assert.equal((await scan()).replies[0].body, '本地已编辑');
  await save(stable);
  assert.equal((await scan()).replies[0].body, '本地已编辑');
  await call(
    'assistant',
    'configure',
    '--bounty-enabled',
    'on',
    '--bounty-mode',
    'daily',
    '--bounty-time',
    clock,
  );
  const elsewhere = path.join(temp, 'other-checkout');
  await run('git', ['clone', '-q', '-b', 'main', bare, elsewhere]);
  const advanceWiki = async (file) => {
    await mkdir(path.dirname(path.join(elsewhere, file)), { recursive: true });
    await writeFile(path.join(elsewhere, file), '# 无关实验');
    await run('git', ['-C', elsewhere, 'add', '.']);
    await run('git', [
      '-C',
      elsewhere,
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=test@example.org',
      'commit',
      '-qm',
      '其他成员整理',
    ]);
    await run('git', ['-C', elsewhere, 'push', 'origin', 'main']);
  };
  await advanceWiki('elsewhere.md');
  const preserved = (await scan()).replies[0];
  assert.equal(preserved.body, '本地已编辑');
  assert.equal(preserved.version, second.version);
  stable.issues[0].title += ' 补充核对环境。';
  await save(stable);
  const revised = (await scan()).replies[0];
  assert.equal(revised.body, '本地已编辑');
  assert.notEqual(revised.version, second.version);
  assert.deepEqual((await store()).issues[0].comments, stable.issues[0].comments);
  await assert.rejects(reply(second.version), /重新预览/);
  await call('assistant', 'configure', '--bounty-enabled', 'off');
  const beforeReply = await store();
  await save({ ...beforeReply, login: 'another-account' });
  await assert.rejects(reply(revised.version), /账号/);
  assert.deepEqual((await store()).issues[0].comments, beforeReply.issues[0].comments);
  await save(beforeReply);
  await reply(revised.version);
  assert.match((await store()).issues[0].comments.at(-1).body, /成员核实后编辑的回复/);
  assert.equal((await status()).replies.length, 0);
  await assert.rejects(reply(revised.version), /重新预览/);
  await advanceWiki('storefront/members/else/note.md');
  await scan();
  await call('assistant', 'configure', '--review-enabled', 'off', '--bounty-enabled', 'off');
  assert.equal((await status()).config.enabled, false);
  assert.deepEqual((await status()).workers, { review: false, scan: false });
  await assert.rejects(call('assistant', 'enable'), /至少一项任务/);
  await call('assistant', 'disable');
  assert.equal((await status()).running, false);
  assert.equal((await store()).issues[0].comments.length, 4);
  assert.deepEqual((await readFile(env.CALLS, 'utf8')).trim().split(/\s+/).sort(), [
    'bounty',
    'bounty',
    'bounty',
    'bounty',
    'comment-check',
    'comment-check',
  ]);
  const beforeOnce = await status();
  const stored = await store();
  await save({ ...stored, login: 'other-account' });
  await call('assistant', 'scan');
  const failedScan = await until((s) => !s.taskBusy.scan && /账号/.test(s.progress.errors.scan));
  assert.equal(failedScan.runs[0].status, 'failed');
  assert.match(failedScan.runs[0].message, /账号/);
  assert.ok(failedScan.progress.scanManualAt > beforeOnce.progress.scanManualAt);
  assert.equal(failedScan.progress.lastScan, beforeOnce.progress.lastScan);
  assert.equal(failedScan.progress.reviewManualAt, beforeOnce.progress.reviewManualAt);
  assert.equal(failedScan.config.enabled, false);
  await save(stored);
  assert.equal((await status()).progress.lastReview, undefined);
  const session = await rollout(path.join(env.CODEX_HOME, 'sessions', 'session.jsonl'), project);
  await call('assistant', 'review');
  const dreamed = await until((s) => !s.taskBusy.review && s.progress.lastReview);
  assert.equal(dreamed.config.enabled, false);
  assert.equal(dreamed.running, false);
  assert.equal(dreamed.config.lastEnabledAt, beforeOnce.config.lastEnabledAt);
  assert.equal(dreamed.progress.scanManualAt, failedScan.progress.scanManualAt);
  assert.ok(Date.parse(dreamed.progress.reviewManualAt));
  assert.match(dreamed.progress.result, /1 份经验草稿/);
  assert.deepEqual(dreamed.progress.reviewCounts, { drafts: 1, submitted: 0 });
  assert.equal(dreamed.progress.reviewStartedAt, dreamed.progress.lastReview);
  assert.equal(Object.keys((await store()).pulls).length, 0);
  // Restore a previously enabled daily schedule after a simulated offline period.
  const configFile = path.join(stateDir, 'config.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  await writeFile(
    configFile,
    JSON.stringify({
      ...config,
      enabled: true,
      reviewEnabled: true,
      bountyEnabled: false,
      frequency: 'daily',
      time: '00:00',
      enabledAt: '2025-01-01T00:00:00Z',
    }),
  );
  const workerProgress = path.join(stateDir, 'worker-review', 'progress.json');
  const progress = JSON.parse(await readFile(workerProgress, 'utf8'));
  assert.equal(progress.autoScanStartedAt, undefined);
  const oldSession = await rollout(path.join(env.CODEX_HOME, 'sessions', 'old.jsonl'), project, 'old');
  const eightDaysAgo = new Date(Date.now() - 8 * 86400_000);
  await utimes(oldSession, eightDaysAgo, eightDaysAgo);
  // Only the session changes between the manual file command and the scheduled run.
  assert.equal((await call('collect', session)).status, 'unchanged');
  await appendFile(session, jsonl([output('late-test', '补测检查点成功')]));
  model.responses.push(
    503,
    extraction({ ...exampleExperience, summary: '# 恢复前先核对检查点\n\n补测检查点成功。' }),
  );
  await writeFile(workerProgress, JSON.stringify({ ...progress, lastRun: '2025-01-02T00:00:00Z' }));
  await call('assistant', 'enable');
  await until((s) => !s.taskBusy.review && s.progress.errors.review?.includes('503'));
  await call('assistant', 'disable');
  const failed = JSON.parse(await readFile(workerProgress, 'utf8'));
  assert.equal(failed.runs[0].status, 'failed');
  assert.equal(failed.lastRun, '2025-01-02T00:00:00Z');
  assert.ok(failed.attemptedReviewSlot);
  assert.ok(failed.reviewSince);
  assert.equal(failed.autoScanStartedAt, undefined);
  const resume = async () => {
    await writeFile(
      configFile,
      JSON.stringify({ ...JSON.parse(await readFile(configFile, 'utf8')), enabled: true }),
    );
    await call('assistant', 'enable');
  };
  // Restarting a worker during the failed slot cannot retry it.
  await resume();
  await wait(1200);
  assert.equal(model.requests.length, 2);
  assert.equal(JSON.parse(await readFile(workerProgress, 'utf8')).runs.length, failed.runs.length);
  await call('assistant', 'disable');
  await writeFile(workerProgress, JSON.stringify({ ...failed, attemptedReviewSlot: '2025-01-01T00:00:00Z' }));
  await resume();
  await until((s) => s.progress.lastReview > '2025-01-03');
  assert.match((await status()).progress.result, /1 份经验草稿/);
  assert.equal(model.requests.length, 3);
  const autoProgress = JSON.parse(await readFile(workerProgress, 'utf8'));
  assert.equal(autoProgress.autoScanStartedAt, autoProgress.lastRun);
  assert.equal(autoProgress.reviewSince, undefined);
  const collected = await call('collect', session);
  assert.equal(collected.status, 'unchanged');
  assert.equal(model.requests.length, 3);
  assert.match(await readFile(collected.draftPath, 'utf8'), /补测检查点成功/);
  assert.equal(collected.changeSets[0].files[0], path.basename(collected.draftPath));
  assert.equal((await readdir(path.dirname(collected.draftPath))).filter((f) => f.endsWith('.md')).length, 1);
  await call('assistant', 'disable');

  const draftDir = path.join(project, '.superwiki/projects/example/team-wiki/storefront/drafts');
  await mkdir(draftDir, { recursive: true });
  await call('assistant', 'configure', '--auto-share', 'on');
  const healthy = await readFile(session, 'utf8');
  await appendFile(session, '{bad-json\n' + jsonl([output('after', '继续验证')]));
  await call('assistant', 'review');
  const damaged = await until((s) => !s.taskBusy.review && /JSONL/.test(s.progress.errors.review));
  assert.equal(damaged.runs[0].status, 'failed');
  assert.match(damaged.progress.pendingDrafts[0].reason, /关联会话/);
  assert.equal(Object.keys((await store()).pulls).length, 0);
  await writeFile(session, healthy);
  await writeFile(path.join(draftDir, 'allowed.md'), '# 经验证的流程');
  await writeFile(path.join(draftDir, 'held.md'), '# 模拟敏感内容');
  assert.equal((await call('draft', 'list')).drafts.length, 3);
  const badSession = await rollout(
    path.join(env.CODEX_HOME, 'sessions', 'malformed.jsonl'),
    project,
    'malformed',
  );
  await appendFile(badSession, '{bad-json\n' + jsonl([output('after', '继续验证')]));
  await call('assistant', 'review');
  const reviewed = await until(
    (s) => !s.taskBusy.review && s.progress.lastReview > damaged.progress.lastReview,
    30_000,
  );
  assert.match(reviewed.progress.result, /已提交 2 份供团队审阅。1 份草稿留在本机，待核对。/);
  assert.equal(reviewed.progress.reviewCounts.submitted, 2);
  assert.match(reviewed.progress.errors.review, /JSONL/);
  assert.equal(reviewed.runs[0].status, 'partial');
  assert.ok(JSON.parse(await readFile(workerProgress, 'utf8')).reviewSince);
  await rm(badSession);
  const [pendingDraft] = reviewed.progress.pendingDrafts;
  assert.equal(path.basename(pendingDraft.file), 'held.md');
  assert.equal(pendingDraft.title, '模拟敏感内容');
  assert.equal(pendingDraft.reason, '未通过敏感信息检查，请先核对内容');
  assert.equal(pendingDraft.detail, '文件 1 正文：包含非公开客户或业务数据');
  assert.equal(
    JSON.parse(await readFile(workerProgress, 'utf8')).autoScanStartedAt,
    autoProgress.autoScanStartedAt,
  );
  assert.equal(Object.keys((await store()).pulls).length, 2);
  const sharedRun = (await status()).runs[0];
  assert.equal(sharedRun.discussions.length, 2);
  assert.ok(
    sharedRun.discussions.every((item) => item.kind === 'PR' && item.url.endsWith('/pull/' + item.number)),
  );
  assert.equal((await call('draft', 'list')).drafts.length, 1);
  const question = '标识符保留前导零吗？';
  model.managerResponses.push({
    files: {},
    conflicts: {
      'decision.md': `# ${question}\n范围：个人\n## 双方观察\n- 文本保留\n- 数值丢失\n## 依据\n- 记录 A\n- 记录 B\n## 可选方案\n- 文本\n- 数值`,
    },
  });
  const conflict = await rollout(path.join(temp, 'conflict.jsonl'), project, 'conflict');
  assert.equal((await call('collect', conflict)).conflicts[0].question, question);
  await call('assistant', 'configure', '--sensitive-check', 'off');
  await call('assistant', 'review');
  const mixed = await until(
    (s) => !s.taskBusy.review && s.progress.lastReview > reviewed.progress.lastReview,
    30_000,
  );
  assert.match(mixed.progress.result, /已提交 1 份供团队审阅。已发起 1 个争议 Issue。$/);
  const published = await store();
  assert.equal(Object.keys(published.pulls).length, 3);
  const dispute = published.issues.find((item) => item.title === question);
  assert.ok(dispute);
  const history = mixed.runs[0].discussions;
  assert.equal(history.length, 2);
  assert.deepEqual(
    history.find((item) => item.kind === 'Issue'),
    {
      kind: 'Issue',
      number: dispute.number,
      title: question,
      url: dispute.html_url,
    },
  );
  assert.ok(history.some((item) => item.kind === 'PR' && item.url.endsWith('/pull/' + item.number)));
  assert.equal(
    (await readFile(env.CALLS, 'utf8'))
      .trim()
      .split(/\s+/)
      .filter((x) => x === 'check').length,
    3,
  );
  const tools = draftTools(project);
  const newDraft = await tools.write_draft.call({ file: 'concurrent', version: '', body: '# 第一次观察' });
  const observed = await tools.read_draft.call({ file: newDraft.file });
  await writeFile(newDraft.file, '# 成员补充');
  await assert.rejects(
    tools.write_draft.call({ file: newDraft.file, version: observed.version, body: '# 旧草稿覆盖' }),
    /已变化/,
  );
  const latest = await tools.read_draft.call({ file: newDraft.file });
  await tools.write_draft.call({
    file: newDraft.file,
    version: latest.version,
    body: latest.body + '，再次验证通过',
  });
  assert.equal(await readFile(newDraft.file, 'utf8'), '# 成员补充，再次验证通过');

  await call(
    'assistant',
    'enable',
    '--bounty-enabled',
    'on',
    '--bounty-mode',
    'daily',
    '--bounty-time',
    '23:59',
  );
  const followup = await store();
  followup.issues[0].comments.push(
    { author: { login: 'demo' }, body: '收到，明天验证' },
    { author: { login: 'alice' }, body: '请自动回复' },
  );
  await save(followup);
  await scan();
  const replied = (await store()).issues[0].comments;
  assert.match(replied.at(-1).body, /已核实当前版本。/);
  await scan();
  assert.equal((await store()).issues[0].comments.length, replied.length);
  const handoff = await store();
  handoff.issues[0].comments.push({ author: { login: 'alice' }, body: '需要现场验证' });
  await save(handoff);
  await scan();
  const held = (await store()).issues[0];
  assert.ok(held.labels.some((l) => l.name === 'needs-human'));
  assert.match(held.comments.at(-1).body, /Windows 现场/);
  // The comment reached GitHub, but the label handoff did not. Preserve the original receipt.
  const notice = held.comments.at(-1);
  handoff.issues[0].comments.push({ ...notice, body: notice.body + '\n' });
  await save(handoff);
  await scan();
  const recovered = (await store()).issues[0];
  assert.ok(recovered.labels.some((l) => l.name === 'needs-human'));
  assert.deepEqual(recovered.comments, handoff.issues[0].comments);
  const upstream = path.join(temp, 'upstream');
  await run('git', ['clone', '-q', bare, upstream]);
  await mkdir(path.join(upstream, 'storefront/members/demo'), { recursive: true });
  await writeFile(path.join(upstream, 'storefront/members/demo/merged.md'), '# 已合入的经验');
  const gitUpstream = (...args) => run('git', ['-C', upstream, ...args]);
  await gitUpstream('add', '.');
  await gitUpstream('-c', 'user.name=demo', '-c', 'user.email=demo@example.com', 'commit', '-qm', 'merge');
  await gitUpstream('push', '-q', 'origin', 'main');
  const empty = await scan();
  assert.match(empty.runs.find((r) => r.task === 'scan').message, /暂无可自动处理的分派/);
  assert.equal(
    (await call('wiki', 'search', '已合入的经验')).snapshot.commit,
    (await gitUpstream('rev-parse', 'HEAD')).stdout.trim(),
  );
  assert.equal((await store()).issues[0].comments.length, held.comments.length);
  const resolved = await store();
  resolved.issues[0].labels = resolved.issues[0].labels.filter((l) => l.name !== 'needs-human');
  resolved.issues[0].comments.push({ author: { login: 'alice' }, body: '已经解决' });
  await save(resolved);
  await scan();
  assert.equal((await store()).issues[0].comments.at(-1).body, '已经解决');
  const assigned = await store();
  const pr = Object.values(assigned.pulls).find((p) =>
    p.headRefName.startsWith('submissions/demo/storefront/'),
  );
  assert.ok(pr);
  const inspect = async (...args) => (await run('git', ['--git-dir', bare, ...args])).stdout.trim();
  const oldHead = await inspect('rev-parse', pr.headRefName);
  const file = await inspect('diff', '--name-only', 'main...' + pr.headRefName);
  assert.match(file, /^storefront\/members\/demo\/.+\.md$/);
  pr.files = [{ path: file }];
  pr.baseRefName = 'main';
  pr.assignees = [{ login: 'demo' }];
  pr.reviewDecision = 'CHANGES_REQUESTED';
  pr.comments = [{ author: { login: 'alice' }, body: '请自动回复' }];
  assigned.pulls.foreign = { ...pr, number: 91, labels: [{ name: 'project:other' }] };
  assigned.pulls.human = {
    ...pr,
    number: 92,
    labels: [{ name: 'project:storefront' }, { name: 'needs-human' }],
  };
  await call('assistant', 'configure', '--auto-share', 'off');
  await save(assigned);
  await scan();
  const received = await store();
  const current = received.pulls[pr.headRefName];
  assert.match(current.comments.at(-1).body, /已核实当前版本/);
  assert.equal(received.pulls.foreign.comments.length, 1);
  assert.equal(received.pulls.human.comments.length, 1);
  assert.equal(await inspect('rev-parse', pr.headRefName), oldHead);
  await scan();
  assert.equal((await store()).pulls[pr.headRefName].comments.length, 2);
  await call('assistant', 'configure', '--auto-share', 'on', '--sensitive-check', 'on');
  // Only the authorization changed. A rejected tool call must remain visible
  // even if the model swallows the error and reports success.
  await call('assistant', 'scan');
  const blocked = await until((s) => !s.taskBusy.scan && /敏感信息检查/.test(s.progress.errors.scan), 30000);
  assert.equal(blocked.runs[0].status, 'failed');
  assert.equal(await inspect('rev-parse', pr.headRefName), oldHead);
  assert.equal((await store()).pulls[pr.headRefName].comments.length, 2);
  current.advanceAfterPush = oldHead;
  current.updatedAt = new Date().toISOString();
  current.comments.push({ author: { login: 'alice' }, body: '请按意见修订' });
  await save(received);
  await scan();
  const updated = (await store()).pulls[pr.headRefName];
  assert.ok(updated.labels.some((l) => l.name === 'needs-human'));
  assert.deepEqual(updated.assignees, []);
  assert.equal(await inspect('rev-parse', pr.headRefName + '^'), oldHead);
  assert.equal(await inspect('show', pr.headRefName + ':' + file), '# 已按意见修订并验证');
  async function refused(body, pattern) {
    const source = await store();
    source.issues[0].comments.push({ author: { login: 'alice' }, body });
    await save(source);
    await call('assistant', 'scan');
    const result = await until((s) => !s.taskBusy.scan && pattern.test(s.progress.errors.scan), 30_000);
    assert.equal(result.runs[0].status, 'failed');
    assert.deepEqual((await store()).issues[0], source.issues[0]);
    assert.doesNotMatch(JSON.stringify(result.runs[0]), /ghp_|模拟敏感内容|private-input/);
    return result;
  }
  await refused('敏感转交', /转人工说明.*非公开/);
  const heldComment = await refused('敏感自动回复', /自动回复.*凭据/);
  assert.equal(heldComment.replies[0].held, true);
  assert.equal(heldComment.replies[0].autoSend, undefined);
  await scan();
  assert.equal((await store()).issues[0].comments.at(-1).body, '敏感自动回复');
  await editReply(heldComment.replies[0].version, '', 'dismiss');
  await call('assistant', 'configure', '--sensitive-check', 'off');
  const again = await refused('敏感自动回复', /自动回复.*凭据/);
  await editReply(again.replies[0].version, '', 'dismiss');
  await call('assistant', 'configure', '--sensitive-check', 'on');
  const unavailable = await refused('模型不可用', /不支持所选模型/);
  assert.match(unavailable.progress.errors.scan, /30 分钟.*手动检查/);
  const scanProgress = async () =>
    JSON.parse(await readFile(path.join(stateDir, 'worker-scan', 'progress.json'), 'utf8'));
  assert.ok(Date.parse((await scanProgress()).retryAt) > Date.now() + 29 * 60_000);
  const fixed = await store();
  fixed.issues[0].comments.push({ author: { login: 'alice' }, body: '已经解决' });
  await save(fixed);
  await scan();
  assert.equal((await scanProgress()).retryAt, undefined);
  await call('assistant', 'disable');
  const beforeFailure = await store();
  model.managerResponses.push(503);
  await rollout(path.join(env.CODEX_HOME, 'sessions', 'new.jsonl'), project, 'new');
  await call('assistant', 'review');
  const failedBatch = await until((s) => !s.taskBusy.review && /整合失败/.test(s.progress.errors.review));
  assert.match(failedBatch.progress.result, /暂停自动提交/);
  assert.deepEqual((await store()).pulls, beforeFailure.pulls);
});
