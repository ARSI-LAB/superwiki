import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { zstdCompressSync } from 'node:zlib';
import { renderSession } from '../../packages/collector/dist/render.js';
import { readSessionFile } from '../../packages/collector/dist/sessions.js';
import { installGh } from './fixtures/install-gh.mjs';
import {
  collectorService,
  command,
  exampleExperience,
  extraction,
  jsonl,
  message,
  output,
  rollout,
} from './fixtures/collector-service.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
test('指定会话只发一次筛选后的请求，并按有效输入版本安全保存草稿', async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-collector-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const project = path.join(root, 'project'),
    elsewhere = path.join(root, 'other');
  for (const cwd of [project, elsewhere]) {
    await mkdir(cwd);
    await exec('git', ['init', '-q'], { cwd });
  }
  const binding = path.join(project, '.superwiki');
  const state = path.join(binding, 'projects/example/test-wiki/storefront');
  await exec('git', ['remote', 'add', 'origin', 'git@github.com:example/source-code.git'], { cwd: project });
  await mkdir(binding);
  await writeFile(
    path.join(binding, 'config.json'),
    JSON.stringify({ projectId: 'storefront', repo: 'example/test-wiki', memberLogin: 'member' }),
  );
  await mkdir(path.join(elsewhere, '.superwiki'));
  await writeFile(
    path.join(elsewhere, '.superwiki', 'config.json'),
    JSON.stringify({ projectId: 'storefront', repo: 'example/other-wiki', memberLogin: 'other' }),
  );
  const model = await collectorService(t),
    env = {
      ...process.env,
      ...model.env,
      CODEX_HOME: path.join(root, 'codex-home'),
      // A detached worker can run while the desktop dist directory is being rebuilt.
      SUPERWIKI_ASSETS_DIR: path.join(root, 'missing-assets'),
      SUPERWIKI_PROJECTS_HOME: path.join(root, 'locations'),
    };
  const bin = path.join(root, 'bin');
  await mkdir(bin);
  await installGh(bin, new URL('./fixtures/fork-github.mjs', import.meta.url));
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = bin + path.delimiter + process.env.PATH;
  env.FORK_GITHUB_STATE = path.join(root, 'github.json');
  await writeFile(
    env.FORK_GITHUB_STATE,
    JSON.stringify({
      login: 'member',
      repositories: {
        'example/source-code': { id: 1, full_name: 'example/source-code', fork: false },
        'example/another': { id: 2, full_name: 'example/another', fork: false },
      },
    }),
  );
  const run = async (...args) =>
    JSON.parse((await exec(process.execPath, [cli, 'collect', ...args], { env, cwd: elsewhere })).stdout);
  const diagnosticEndpoint = 'http://127.0.0.1:8765/health?verbose=1';
  const echoedKey = model.env.SUPERWIKI_COLLECTOR_API_KEY;
  const file = await rollout(path.join(root, 'test.jsonl'), project, 'real-thread', [
    message('user', '<environment_context>discard-environment</environment_context>'),
    { type: 'event_msg', payload: { type: 'user_message', message: 'unique-correction' } },
    message('user', 'unique-correction'),
    message('assistant', '长输出'.repeat(2200)),
    command('private', 'cat .env'),
    output('private', 'unlabelled-fixture-secret'),
    command('safe', 'verify-checkpoint'),
    output('safe', 'checkpoint passed; token=fixture-sensitive-content'),
    output('session', '{"accessToken":"private-fixture-a","refreshToken":"private-fixture-b"}'),
    output('link', 'https://example.test/?accessToken=private-fixture-c&verbose=1'),
    output('db', 'postgresql://alice:private-fixture-d@db.test:5432/app'),
    message('user', '可用以下端点做诊断 ' + diagnosticEndpoint),
    { ...output('echo', '服务回显 ' + echoedKey), timestamp: '2026-12-07T11:22:33+08:00' },
  ]);
  const sourceTime = '2026-12-07T03:22:33.000Z';
  model.managerResponses.push(({ sources }) => {
    const [source] = sources;
    assert.ok(source.text.includes(sourceTime));
    const withoutDate = source.text
      .replace(/^<!-- superwiki-source .*?-->\n/, '')
      .replace('，会话证据更新时间 `' + sourceTime + '`', '');
    return { files: { ['experience-' + source.name]: withoutDate }, reason: '已核对会话。' };
  });
  const runs = await Promise.all([run(path.relative(elsewhere, file)), run(file)]);
  const result = runs.find((r) => r.status === 'created');
  assert.equal(runs.filter((r) => r.status === 'unchanged').length, 1);
  assert.equal(result.sessionId, 'real-thread');
  assert.equal(model.requests.length, 1);
  const [{ method, path: route, body }] = model.requests;
  assert.equal(method, 'POST');
  assert.equal(route, '/v1/responses');
  assert.equal(
    createHash('sha256').update(body.instructions).digest('hex'),
    '3dab856183a1b21bafefa67ebed2bb6a3f1dacb316c82c5c844a399d19e4c5ee',
  );
  assert.deepEqual(body.text.format.schema.required, ['experiences']);
  assert.equal(body.store, false);
  assert.deepEqual(body.tools, []);
  assert.ok(body.input.length > 1);
  const text = body.input.map((m) => m.content[0].text).join('');
  assert.equal(text.split('unique-correction').length, 2);
  assert.equal(
    text.match(/discard-environment|fixture-sensitive-content|unlabelled-fixture-secret|�/)?.[0],
    undefined,
  );
  assert.match(text, /checkpoint passed/);
  assert.doesNotMatch(text, /private-fixture-/);
  assert.match(text, /db\.test:5432\/app/);
  assert.ok(text.includes(diagnosticEndpoint));
  assert.ok(!text.includes(echoedKey));
  assert.equal(path.dirname(result.draftPath), path.join(state, 'member-drafts/member'));
  const draftBody = await readFile(result.draftPath, 'utf8');
  assert.match(draftBody, /real-thread/);
  assert.match(draftBody, /https:\/\/github\.com\/example\/source-code/);
  assert.ok(draftBody.includes('会话证据更新时间 `' + sourceTime + '`'));
  const [rawSource] = result.experiences;
  const rawBody = await readFile(rawSource.sourcePath, 'utf8');
  assert.ok(rawBody.includes('会话证据更新时间 `' + sourceTime + '`'));
  await appendFile(
    file,
    jsonl([{ type: 'event_msg', timestamp: '2026-12-08T00:00:00Z', payload: { type: 'token_count' } }]),
  );
  assert.equal((await run(file)).status, 'unchanged');
  assert.equal(model.requests.length, 1);
  assert.deepEqual(await readdir(path.join(elsewhere, '.superwiki')), ['config.json']);
  await assert.rejects(run(file, '--project', elsewhere), (err) => {
    assert.equal(err.stdout, '');
    assert.equal(JSON.parse(err.stderr).code, 'INVALID_ARGUMENT');
    return true;
  });
  const foreign = path.join(root, 'foreign.jsonl');
  await writeFile(
    foreign,
    jsonl([
      {
        type: 'session_meta',
        payload: {
          id: 'mismatch',
          cwd: project,
          git: { repository_url: 'https://github.com/example/foreign' },
        },
      },
    ]),
  );
  await assert.rejects(run(foreign), (err) => {
    assert.equal(err.stdout, '');
    assert.match(JSON.parse(err.stderr).error, /不匹配/);
    return true;
  });
  assert.equal(model.requests.length, 1);

  await appendFile(
    file,
    jsonl([{ ...message('user', '这段续写没有新的可复用知识。'), timestamp: '2026-12-09T00:00:00Z' }]),
  );
  model.responses.push(extraction(exampleExperience));
  assert.equal((await run(file)).status, 'unchanged');
  assert.equal(model.requests.length, 2);
  assert.equal(model.managerRequests.length, 1);
  assert.equal(await readFile(result.draftPath, 'utf8'), draftBody);
  assert.equal(
    (await readFile(rawSource.sourcePath, 'utf8')).split('\n').slice(1).join('\n'),
    rawBody.split('\n').slice(1).join('\n'),
  );

  await appendFile(
    file,
    jsonl([{ ...output('retest', 'new evidence 2'), timestamp: '2026-12-10T00:00:00Z' }]),
  );
  model.responses.push(
    503,
    { experiences: [{ summary: 'truncated' }] },
    extraction({ ...exampleExperience, summary: '# 复测\n\n第二次验证通过。' }),
  );
  await assert.rejects(run(file), /503/);
  await assert.rejects(run(file), /格式/);
  assert.match(await readFile(result.draftPath, 'utf8'), /临时项目回放/);
  const update = await run(file);
  assert.equal(update.changeSets[0].files[0], path.basename(result.draftPath));
  const revisedDraft = await readFile(update.draftPath, 'utf8');
  assert.match(revisedDraft, /临时项目回放[\s\S]+第二次验证/);
  assert.match(revisedDraft, /会话证据更新时间 `2026-12-10T00:00:00\.000Z`/);
  assert.ok(
    model.requests
      .at(-1)
      .body.input.map((x) => x.content[0].text)
      .join('')
      .includes('new evidence 2'),
  );
  await writeFile(update.draftPath, '# 成员手动编辑\n');
  await appendFile(file, jsonl([output('retest', 'new evidence 3')]));
  model.responses.push(extraction({ ...exampleExperience, summary: '# 第三次复测\n\n增补结论。' }));
  const progressKey = createHash('sha256')
    .update(JSON.stringify(['example/test-wiki', 'storefront', 'member', 'real-thread']))
    .digest('hex');
  const progressPath = path.join(state, 'state', 'collector', progressKey + '.json');
  model.managerResponses.push(503);
  await assert.rejects(run(file), /503/);
  const pendingProgress = await readFile(progressPath, 'utf8');
  const saved = JSON.parse(pendingProgress);
  assert.equal(Object.values(saved.latest)[0].sourceKeys.length, 1);
  const rawFiles = await readdir(path.join(state, 'state', 'personal-experience'), { recursive: true });
  const raw = rawFiles.find(
    (n) =>
      n.endsWith(path.join('raw-experiences', 'real-thread--verify-checkpoint.md')) && !n.includes('runs'),
  );
  assert.match(await readFile(path.join(state, 'state', 'personal-experience', raw), 'utf8'), /第三次复测/);
  const extracted = model.requests.length;
  const supplement = await run(file);
  assert.equal(model.requests.length, extracted);
  assert.equal(supplement.changeSets.length, 1);
  assert.notEqual(supplement.draftPath, update.draftPath);
  assert.equal(await readFile(update.draftPath, 'utf8'), '# 成员手动编辑\n');
  assert.match(await readFile(supplement.draftPath, 'utf8'), /成员手动编辑/);

  const second = await rollout(path.join(root, 'empty.jsonl'), project, 'empty', []);
  const callsBeforeEmpty = model.requests.length;
  model.responses.push(extraction());
  assert.deepEqual(await run(second), {
    changeSets: [],
    conflicts: [],
    experiences: [],
    sessionId: 'empty',
    threadId: 'empty',
    status: 'empty',
    draftPath: null,
  });
  const before = model.requests.length;
  assert.equal(before, callsBeforeEmpty + 1);
  assert.equal((await run(second)).status, 'unchanged');
  assert.equal(model.requests.length, before);
  assert.ok(
    (await readdir(path.dirname(supplement.draftPath))).includes(path.basename(supplement.draftPath)),
  );

  const generated = await readFile(supplement.draftPath, 'utf8');
  // 模拟管理器已保存改稿、采集器还未来得及确认完成时中断。
  await writeFile(progressPath, pendingProgress);
  const decisions = model.managerRequests.length;
  const drafts = (await readdir(path.dirname(supplement.draftPath))).sort();
  await writeFile(supplement.draftPath, '# 成员随后编辑了补充稿\n');
  assert.equal((await run(file)).draftPath, supplement.draftPath);
  assert.equal(model.requests.length, before);
  assert.equal(model.managerRequests.length, decisions);
  assert.equal(await readFile(supplement.draftPath, 'utf8'), '# 成员随后编辑了补充稿\n');
  assert.deepEqual((await readdir(path.dirname(supplement.draftPath))).sort(), drafts);

  // 分享后，新证据补回同一份已归档的成员经验。
  const commit = 'a'.repeat(40),
    archived = 'storefront/members/member/' + path.basename(supplement.draftPath);
  const archive = path.join(state, 'cache', commit, archived);
  await mkdir(path.dirname(archive), { recursive: true });
  await writeFile(archive, generated);
  await writeFile(
    path.join(state, 'state', 'current.json'),
    JSON.stringify({ repo: 'example/test-wiki', projectId: 'storefront', commit }),
  );
  await appendFile(file, jsonl([output('fourth', 'more evidence')]));
  model.responses.push(
    extraction({ ...exampleExperience, summary: '# 第四次复测\n\n已归档的结论得到补充。' }),
  );
  const next = await run(file);
  assert.equal(next.changeSets[0].files[0], path.basename(supplement.draftPath));
  await appendFile(file, jsonl([output('fifth', 'final evidence')]));
  model.responses.push(extraction({ ...exampleExperience, summary: '# 第五次复测\n\n补充最后一轮证据。' }));
  const finalUpdate = await run(file);
  assert.equal(finalUpdate.changeSets[0].files[0], next.changeSets[0].files[0]);
  assert.match(await readFile(finalUpdate.draftPath, 'utf8'), /第四次复测[\s\S]+第五次复测/);

  const header = {
    type: 'session_meta',
    payload: { id: 'continued', session_id: 'actual-session-id', cwd: project },
  };
  const earlier = [header, message('user', 'older proof'), message('assistant', '归档答复')].map(
    (row, ordinal) => ({ ...row, ordinal }),
  );
  const prefix = jsonl(earlier);
  await writeFile(
    path.join(root, 'archive.jsonl.zst'),
    zstdCompressSync(
      Buffer.from(prefix + jsonl([{ ...message('user', 'discarded after boundary'), ordinal: 3 }])),
    ),
  );
  const continuation = path.join(root, 'continuation.jsonl');
  await writeFile(
    continuation,
    jsonl([
      {
        ...header,
        ordinal: 3,
        payload: {
          ...header.payload,
          history_base: {
            thread_id: 'continued',
            end_ordinal_exclusive: 3,
            end_byte_offset: Buffer.byteLength(prefix),
          },
        },
      },
      { ...output('latest', 'new part'), ordinal: 4 },
    ]),
  );
  const continued = await run(continuation);
  assert.equal(continued.sessionId, 'actual-session-id');
  const bounded = model.requests
    .at(-1)
    .body.input.map((x) => x.content[0].text)
    .join('');
  assert.match(bounded, /older proof[\s\S]*new part/);
  assert.doesNotMatch(bounded, /discarded after boundary/);

  const fork = 'fork-thread';
  const segment = (ordinal, reference, prefixBytes, label) =>
    jsonl([
      {
        type: 'session_meta',
        ordinal,
        payload: {
          id: fork,
          session_id: fork,
          cwd: project,
          forked_from_id: 'other-thread',
          forked_from_ordinal_exclusive: 10,
          history_base: {
            thread_id: reference,
            end_ordinal_exclusive: ordinal,
            end_byte_offset: prefixBytes,
          },
        },
      },
      { ...message('user', label), ordinal: ordinal + 1 },
    ]);
  const forkPrefix = segment(10, 'other-thread', 4000, 'first own event'),
    resumedPrefix = segment(12, fork, Buffer.byteLength(forkPrefix), 'second own event'),
    thirdPath = path.join(root, 'third-segment.jsonl');
  await writeFile(path.join(root, 'rollout-test-' + fork + '.jsonl'), forkPrefix);
  await writeFile(
    path.join(root, 'rollout-test-' + fork + '_storage-two.jsonl.zst'),
    zstdCompressSync(Buffer.from(resumedPrefix)),
  );
  await writeFile(
    thirdPath,
    segment(14, 'storage-two', Buffer.byteLength(resumedPrefix), 'latest own event'),
  );
  await run(thirdPath);
  const forkInput = model.requests
    .at(-1)
    .body.input.map((x) => x.content[0].text)
    .join('');
  assert.match(forkInput, /first own event[\s\S]+second own event[\s\S]+latest own event/);
  const count = model.requests.length;
  await writeFile(thirdPath, segment(14, 'unknown-segment', Buffer.byteLength(resumedPrefix), 'unrelated'));
  await assert.rejects(run(thirdPath), /缺少 Codex 续写引用的历史分段/);
  assert.equal(model.requests.length, count);

  const multi = await rollout(path.join(root, 'multiple.jsonl'), project, 'multiple-topics');
  const secondTopic = {
    slug: 'report-entrypoint',
    summary:
      '# 查阅旧报告\n\n先确认结果目录已包含报告。\n\n通过 ' +
      diagnosticEndpoint +
      ' 查看状态。\n\n服务回显 ' +
      echoedKey +
      '。\n\nBearer abcdefghijklmnop+fixture_suffix',
  };
  model.responses.push(extraction(exampleExperience, { ...secondTopic, slug: exampleExperience.slug }));
  const beforeMulti = model.managerRequests.length;
  await assert.rejects(run(multi), /短名不符合格式/);
  assert.equal(model.managerRequests.length, beforeMulti);

  model.responses.push(extraction(exampleExperience, secondTopic));
  const resultMulti = await run(multi);
  assert.equal(resultMulti.status, 'created');
  assert.equal(resultMulti.draftPath, null);
  assert.equal(model.managerRequests.length, beforeMulti + 1);
  assert.equal(resultMulti.changeSets[0].files.length, 2);
  assert.deepEqual(
    resultMulti.experiences.map((item) => item.slug),
    [exampleExperience.slug, secondTopic.slug],
  );
  const [firstTopicFile, secondTopicFile] = resultMulti.experiences.map((item) => item.sourcePath);
  assert.match(await readFile(firstTopicFile, 'utf8'), /恢复前先核对检查点/);
  const originalSecond = await readFile(secondTopicFile, 'utf8');
  assert.match(originalSecond, /查阅旧报告/);
  assert.match(originalSecond, /会话文件修改时间 `\d{4}-\d{2}-\d{2}T[^`]+Z`/);
  assert.ok(originalSecond.includes(diagnosticEndpoint));
  assert.match(originalSecond, /Bearer \[REDACTED_SECRET\]/);
  assert.ok(!originalSecond.includes(echoedKey));
  assert.ok(!originalSecond.includes('fixture_suffix'));
  const managerInput = JSON.stringify(model.managerRequests.at(-1).body);
  assert.ok(managerInput.includes(diagnosticEndpoint));
  assert.ok(!managerInput.includes(echoedKey));
  assert.match(originalSecond, /Codex 会话 `multiple-topics`/);

  await appendFile(multi, jsonl([message('user', '细化检查点的使用条件')]));
  model.responses.push(
    extraction({ ...exampleExperience, summary: '# 检查点使用条件\n\n仅在产物一致时恢复。' }),
  );
  const revised = await run(multi);
  assert.deepEqual(
    revised.experiences.map((item) => item.sourcePath),
    [firstTopicFile],
  );
  assert.match(await readFile(firstTopicFile, 'utf8'), /仅在产物一致时恢复/);
  assert.equal(await readFile(secondTopicFile, 'utf8'), originalSecond);
  const hints = model.requests
    .at(-1)
    .body.input.map((x) => x.content[0].text)
    .join('');
  assert.match(
    hints,
    /existing_topic_hints.*verify-checkpoint.*report-entrypoint|existing_topic_hints.*report-entrypoint.*verify-checkpoint/,
  );

  // The same logical thread may appear in two differently scoped code repositories.
  const switchOrigin = (repo) =>
    exec('git', ['remote', 'set-url', 'origin', 'git@github.com:example/' + repo + '.git'], { cwd: project });
  await switchOrigin('another');
  const other = await run(multi);
  assert.notEqual(other.experiences[0].sourcePath, firstTopicFile);
  await switchOrigin('source-code');
  const beforeRetry = model.requests.length;
  const original = await run(multi);
  assert.equal(original.status, 'unchanged');
  assert.deepEqual(original.experiences, revised.experiences);
  assert.deepEqual(original.changeSets, revised.changeSets);
  assert.equal(model.requests.length, beforeRetry);
});

test('超出单项摘录的中段变化也会改变会话版本', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'collector-digest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'long.jsonl');
  const make = async (marker) => {
    await rollout(file, root, 'long', [output('test', 'x'.repeat(30000) + marker + 'y'.repeat(30000))]);
    return renderSession(await readSessionFile(file));
  };
  const a = await make('A'),
    b = await make('B');
  assert.equal(a.text, b.text);
  assert.notEqual(a.version, b.version);
});

test('相同记录和心跳不会触发提取，下一轮相同措辞仍是有效发言', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'collector-repeat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const use = (id) => ({ type: 'turn_context', payload: { turn_id: id } });
  const user = message('user', '再检查一次');
  const file = await rollout(path.join(root, 'repeat.jsonl'), root, 'repeat', [
    use('first'),
    user,
    command('call', 'test'),
  ]);
  const render = async () => renderSession(await readSessionFile(file));
  const first = await render();
  await appendFile(
    file,
    jsonl([user, command('call', 'test'), { type: 'event_msg', payload: { type: 'token_count' } }]),
  );
  assert.deepEqual(await render(), first);
  await appendFile(file, jsonl([use('next'), user]));
  const next = await render();
  assert.notEqual(next.version, first.version);
  assert.equal(next.text.match(/再检查一次/g).length, 2);
});

test('Codex 登录模式传递指定的模型，登录失效时不转用环境中的第三方服务', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'collector-account-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fake = path.join(root, 'codex.cjs');
  await writeFile(
    fake,
    `
    const fs=require('node:fs'), path=require('node:path');
    if(process.argv[2]==='login'){
      console.error(fs.existsSync(path.join(__dirname,'logged-out'))?'Not logged in':'Logged in using ChatGPT');
    }else{
      const args=process.argv.slice(2);
      if(args[args.indexOf('-m')+1]!=='account-model' || process.env.SUPERWIKI_COLLECTOR_API_KEY || process.env.OPENAI_API_KEY) process.exit(4);
      fs.writeFileSync(args[args.indexOf('--output-last-message')+1], JSON.stringify({experiences:[
        {summary:'# Demo\\n\\nA result.',slug:'demo'},
        {summary:'# Local diagnostic\\n\\nUse http://127.0.0.1:8765/?verbose=1 and Bearer abcdefghijklmnop+fixture_suffix.',slug:'sk-'+'x'.repeat(24)},
      ]}));
    }
  `,
  );
  const runner = path.join(root, 'run.mjs');
  await writeFile(
    runner,
    `
    import {saveCollectorSettings,collectorSettings} from '${new URL('../../packages/collector/dist/index.js', import.meta.url)}';
    import {extract} from '${new URL('../../packages/collector/dist/model.js', import.meta.url)}';
    await saveCollectorSettings({mode:'codex',model:'account-model'});
    const settings=await collectorSettings();
    if(settings.mode!=='codex' || !settings.hasKey || settings.apiModel!=='api-model') throw Error('切换模式后应保留已有第三方配置');
    console.log(JSON.stringify(await extract({meta:{threadId:'demo',cwd:'test',branch:'test'}},'test')));
  `,
  );
  const env = {
    ...process.env,
    SUPERWIKI_MEMBER_HOME: root,
    SUPERWIKI_COLLECTOR_CODEX_BIN: fake,
    SUPERWIKI_COLLECTOR_BASE_URL: 'http://127.0.0.1:1/',
    SUPERWIKI_COLLECTOR_MODEL: 'api-model',
    SUPERWIKI_COLLECTOR_API_KEY: 'unused-demo-key',
    OPENAI_API_KEY: 'unused-openai-key',
  };
  const [plain, diagnostic] = JSON.parse((await exec(process.execPath, [runner], { env })).stdout);
  assert.deepEqual(plain, { summary: '# Demo\n\nA result.', slug: 'demo' });
  assert.match(diagnostic.slug, /^experience-[\da-f]{16}$/);
  assert.equal(
    diagnostic.summary,
    '# Local diagnostic\n\nUse http://127.0.0.1:8765/?verbose=1 and Bearer [REDACTED_SECRET]',
  );
  await writeFile(path.join(root, 'logged-out'), '');
  await assert.rejects(exec(process.execPath, [runner], { env }), /codex login/);
});
