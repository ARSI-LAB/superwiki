import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, toNamespacedPath } from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import {
  collectorService,
  exampleExperience,
  extraction,
  rollout,
} from '../integration/fixtures/collector-service.mjs';

const report = { slug: 'open-report', summary: '# 查阅旧报告\n\n先确认结果目录是否已有报告。' };

test('关闭自动提交的设置写入失败时取消等待中的立即执行，重试成功后仅执行一次', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { page, app } = await f.openProfile(f.data);
  const snapshot = await page.evaluate(() => window.superwiki.configureAssistant(false, { autoShare: true }));
  await page.getByRole('button', { name: '个人自动化', exact: true }).click();
  const panel = page.getByRole('region', { name: '从 Agent 会话整理经验' });
  await panel.getByRole('button', { expanded: false }).click();
  const autoShare = panel.getByLabel('整理后自动提交全部待分享内容');
  const run = panel.getByRole('button', { name: /立即整理经验|整理并提交全部待分享内容/ });
  assert.equal(await autoShare.isChecked(), true);
  await app.evaluate(({ ipcMain }, state) => {
    const first = Promise.withResolvers();
    globalThis.rejectSave = () => first.reject(Error('模拟写入失败'));
    globalThis.requests = [];
    for (const name of ['assistant', 'configureAssistant', 'requestAssistant'])
      ipcMain.removeHandler('superwiki:' + name);
    let failed = false;
    ipcMain.handle('superwiki:assistant', () => state);
    ipcMain.handle('superwiki:configureAssistant', async (_event, _session, _enabled, options) => {
      if (!failed) {
        failed = true;
        return first.promise;
      }
      Object.assign(state.config, options);
      return state;
    });
    ipcMain.handle('superwiki:requestAssistant', (_event, _session, task) => {
      globalThis.requests.push({ task, autoShare: state.config.autoShare });
    });
  }, snapshot);
  await autoShare.uncheck();
  await run.click();
  await app.evaluate(() => globalThis.rejectSave());
  await page.locator('.assistant-feedback [role="alert"]').filter({ hasText: '模拟写入失败' }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.requests), []);
  assert.equal(await run.isEnabled(), false);
  await panel.getByLabel('分享前检查').waitFor();
  await autoShare.uncheck();
  await run.click();
  await page.getByText('任务已排队', { exact: true }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.requests), [{ task: 'review', autoShare: false }]);
});

for (const mode of ['关闭自动分享', '检查未通过', '检查通过']) {
  test('批量整理：' + mode, async (t) => {
    const f = await desktopFixture(t);
    const model = await collectorService(t);
    Object.assign(f.env, model.env);
    await prepareWorkspace(f);
    await rollout(join(f.env.CODEX_HOME, 'sessions', 'review.jsonl'), f.project);
    if (mode === '关闭自动分享') model.responses.push(extraction(exampleExperience, report));
    if (mode === '检查未通过') {
      model.responses.push(
        extraction({ ...exampleExperience, summary: exampleExperience.summary + '\n模拟敏感内容' }),
      );
    }
    const bin = join(f.temp, 'bin');
    const checker = new URL('../integration/fixtures/share-check.cjs', import.meta.url);
    if (process.platform === 'win32') {
      const dir = join(bin, 'node_modules/@openai/codex/bin');
      await mkdir(dir, { recursive: true });
      await copyFile(checker, join(dir, 'codex.js'));
      await writeFile(join(bin, 'codex.cmd'), '');
    } else {
      await copyFile(checker, join(bin, 'codex'));
      await chmod(join(bin, 'codex'), 0o755);
    }

    const { page } = await f.openProfile(f.data);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('个人自动化').click();
    const panel = page.getByRole('region', { name: '从 Agent 会话整理经验' });
    await panel.getByRole('button', { expanded: false }).click();
    const autoShare = panel.getByLabel('整理后自动提交全部待分享内容');
    assert.equal(await autoShare.isChecked(), false);
    if (mode !== '关闭自动分享') {
      await autoShare.click();
      await button('确认开启自动提交').click();
      await panel.getByLabel('分享前检查').waitFor();
      assert.equal(await panel.getByLabel('分享前检查').inputValue(), 'check');
      await page.getByText('正在保存设置…', { exact: true }).waitFor({ state: 'hidden' });
    }
    assert.match(await page.locator('.project-identity small').innerText(), /team-wiki/);
    await panel
      .getByRole('button', { name: mode === '关闭自动分享' ? '立即整理经验' : '整理并提交全部待分享内容' })
      .click();
    if (mode !== '关闭自动分享') await button('确认整理并提交').click();
    const result =
      mode === '关闭自动分享'
        ? /已整理 2 份经验草稿/
        : mode === '检查未通过'
          ? /1 份草稿留在本机，待核对/
          : /已提交 1 份供团队审阅/;
    await button('查看整理结果').click();
    const overview = page.getByRole('region', { name: '整理概览' });
    await overview.getByText(result).waitFor();
    assert.deepEqual(await overview.locator('dd').allTextContents(), [
      mode === '关闭自动分享' ? '2' : '1',
      mode === '检查通过' ? '1' : '0',
      mode === '检查未通过' ? '1' : '0',
    ]);
    assert.equal(await panel.getByRole('switch').isChecked(), false);
    assert.equal(model.requests.length, 1);
    assert.equal(model.managerRequests.length, 1);
    if (mode === '检查未通过') {
      const pending = overview.getByRole('list', { name: '需要核对的草稿' });
      await pending.getByText('未通过敏感信息检查，请先核对内容').waitFor();
      await pending.getByText('查看错误详情', { exact: true }).click();
      await pending.getByText(/文件 1 正文：包含非公开客户或业务数据/).waitFor();
      await pending.getByRole('button', { name: /恢复/ }).click();
    } else {
      await button('待分享').click();
    }
    const pulls = JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).pulls;
    if (mode === '检查通过') {
      await page.getByText('还没有待分享的内容').waitFor();
      assert.equal(Object.keys(pulls).length, 1);
    } else {
      const changes = page.getByRole('region', { name: '草稿内容' });
      await changes.waitFor();
      if (mode === '关闭自动分享') {
        await changes
          .getByLabel('选择文件')
          .selectOption({ label: 'experience-fixture-thread--verify-checkpoint.md' });
      }
      assert.match(await changes.innerText(), /恢复前先核对检查点[\s\S]*临时项目回放检查通过/);
      assert.equal(Object.keys(pulls).length, 0);
    }
  });
}

test('优先匹配 Codex 项目标识，未归类的会话只按项目根目录匹配', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  await mkdir(f.env.CODEX_HOME, { recursive: true });
  const index = join(f.env.CODEX_HOME, 'state_5.sqlite');
  const db = new DatabaseSync(index);
  try {
    db.exec(`
      CREATE TABLE projects(id TEXT PRIMARY KEY);
      CREATE TABLE project_roots(project_id TEXT, path TEXT);
      CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, cwd TEXT, source TEXT, agent_role TEXT, archived INTEGER, updated_at INTEGER, project_id TEXT);
      INSERT INTO projects VALUES ('matched'), ('other'), ('multi-root');
    `);
    const root = db.prepare('INSERT INTO project_roots VALUES (?, ?)');
    const otherDir = join(f.temp, 'other');
    root.run('matched', f.project);
    root.run('other', otherDir);
    root.run('multi-root', f.project);
    root.run('multi-root', otherDir);
    const thread = db.prepare("INSERT INTO threads VALUES (?, ?, ?, 'vscode', NULL, 0, ?, ?)");
    thread.run('root', '根目录对话', f.project, 1, null);
    thread.run('sub', '无项目标识的子目录对话', join(f.project, 'nested'), 90, null);
    thread.run('wrong', '其他项目对话', f.project, 91, 'other');
    thread.run('ambiguous', '多根项目对话', f.project, 92, 'multi-root');
    for (let i = 0; i < 52; i++)
      thread.run('picked-' + i, '已关联的对话 ' + i, join(f.temp, 'codex-worktree'), 10 + i, 'matched');
  } finally {
    db.close();
  }

  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('个人自动化').click();
  await button('整理单个会话').click();
  const list = page.getByRole('group', { name: '选择本项目的一段 Codex 对话' });
  const options = list.getByRole('radio');
  await list.locator('[value="picked-51"]').check();
  assert.equal(await options.count(), 50);
  await list.locator('.session-options').evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await list.getByText('根目录对话', { exact: true }).waitFor();
  assert.equal(await options.count(), 53);
  assert.equal(await list.locator(':checked').inputValue(), 'picked-51');
  assert.equal(await list.locator(':is([value="sub"], [value="wrong"], [value="ambiguous"])').count(), 0);

  await button('关闭').click();
  const updated = new DatabaseSync(index);
  try {
    updated.exec("DELETE FROM project_roots WHERE project_id='matched'");
  } finally {
    updated.close();
  }
  await button('整理单个会话').click();
  await list.getByText('根目录对话', { exact: true }).waitFor();
  assert.equal(await options.count(), 1);
});

test('逐页追加本项目会话并在后台整理较早的会话', async (t) => {
  const f = await desktopFixture(t);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  await prepareWorkspace(f);
  const file = await rollout(join(f.env.CODEX_HOME, 'sessions', 'selected.jsonl'), f.project, 'pick-0');
  const db = new DatabaseSync(join(f.env.CODEX_HOME, 'state_5.sqlite'));
  try {
    db.exec(
      'CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, cwd TEXT, source TEXT, agent_role TEXT, archived INTEGER, updated_at_ms INTEGER, rollout_path TEXT, updated_at INTEGER DEFAULT 0, name TEXT)',
    );
    const insert = db.prepare(
      'INSERT INTO threads(id,title,cwd,source,agent_role,archived,updated_at_ms,rollout_path) VALUES(?,?,?,?,NULL,?,?,?)',
    );
    for (let i = 0; i < 100; i++)
      insert.run('pick-' + i, '会话 ' + i, f.project, 'vscode', 0, Math.floor(i / 4), file);
    insert.run('other', '其他项目', f.project + '-other', 'vscode', 0, 100, file);
    insert.run('child', '子会话', f.project, '{"subagent":{}}', 0, 100, file);
    insert.run('old', '归档', f.project, 'vscode', 1, 100, file);
  } finally {
    db.close();
  }
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('个人自动化').click();
  const list = page.getByRole('group', { name: '选择本项目的一段 Codex 对话' });
  await page.evaluate(() => {
    document.addEventListener(
      'click',
      (e) => {
        if (e.target.closest('button')?.textContent.includes('整理单个会话')) performance.mark('picker-open');
      },
      true,
    );
    document.addEventListener(
      'change',
      (e) => {
        if (e.target.matches('.session-picker input')) performance.mark('picker-selected');
      },
      true,
    );
  });
  const durations = [];
  for (let i = 0; i < 5; i++) {
    if (i > 0) {
      await button('关闭').click();
    }
    await button('整理单个会话').click();
    await list.waitFor();
    assert.equal(await list.locator(':checked').count(), 0);
    assert.equal(await button('整理为草稿').isDisabled(), true);
    assert.equal(await button('复制提示词').count(), 0);
    await list.locator('[value="pick-99"]').check();
    durations.push(
      await page.evaluate(() => performance.measure('picker', 'picker-open', 'picker-selected').duration),
    );
  }
  t.diagnostic('打开列表到选中会话（毫秒）' + durations.map((ms) => ms.toFixed(1)).join(', '));
  await button('发给原 Agent 整理').click();
  assert.ok(await button('复制提示词').isVisible());
  assert.equal(await button('整理为草稿').count(), 0);
  await button('自动检测历史对话').click();
  assert.equal(await list.locator(':checked').inputValue(), 'pick-99');
  const options = list.getByRole('radio');
  assert.equal(await options.count(), 50);
  assert.equal(await options.first().getAttribute('value'), 'pick-99');
  assert.equal(await options.last().getAttribute('value'), 'pick-50');
  assert.equal(model.requests.length, 0);
  assert.equal(await button('加载更早会话').count(), 0);
  const scrollToEnd = () =>
    list.locator('.session-options').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  await scrollToEnd();
  await list.locator('input[value="pick-0"]').waitFor({ state: 'attached' });
  assert.equal(await options.count(), 100);
  assert.equal(await list.locator(':checked').inputValue(), 'pick-99');
  assert.equal(await button('加载更早会话').count(), 0);
  model.responses.push(extraction(exampleExperience, report));
  model.managerResponses.push((input) => ({
    files: {
      'recovery.md': '# 恢复前先核对检查点\n\n依据 Codex 会话 `pick-0`。',
      'report.md': report.summary + '\n\n依据 Codex 会话 `pick-0`。',
    },
    conflicts: {
      'method.md': [
        '# 应该使用哪种恢复方式？',
        '范围：个人',
        '## 双方观察',
        '- A 环境从检查点恢复',
        '- B 环境需要重新初始化',
        '## 依据',
        '- A 环境执行记录',
        '- B 环境执行记录',
        '## 可选方案',
        '- 按环境分别记录',
      ].join('\n'),
    },
    reason: '根据 ' + input.sources[0].name + ' 记录经验和一项待确认分歧。',
  }));
  await list.locator('[value="pick-0"]').check();
  await button('整理为草稿').click();
  await button('关闭').click();
  await button('知识库').click();
  const job = page.getByRole('region', { name: '会话总结任务' });
  await job.getByText('整理完成，有待确认的经验冲突。').waitFor();
  assert.equal(model.requests.length, 1);
  await job.getByRole('button', { name: '查看草稿（2 份）' }).click();
  const draft = page.getByRole('region', { name: '草稿内容' });
  await draft.getByLabel('选择文件').selectOption({ label: 'recovery.md' });
  assert.match(await draft.innerText(), /恢复前先核对检查点/);
  await draft.getByLabel('选择文件').selectOption({ label: 'report.md' });
  assert.match(await draft.innerText(), /查阅旧报告/);
  await job.getByRole('button', { name: /处理冲突：应该使用哪种恢复方式/ }).click();
  const changes = page.getByRole('region', { name: '争议依据' });
  await changes
    .getByText(/A 环境从检查点恢复/)
    .first()
    .waitFor();
  assert.match(await changes.innerText(), /B 环境需要重新初始化/);
  const draftLink = job.getByRole('button', { name: '查看草稿（2 份）' });
  await draftLink.click();
  await button('预览分享').click();
  await button('确认分享并提交 PR').click();
  await button('已提交 PR #1').waitFor();
  await draftLink.waitFor({ state: 'hidden' });
  assert.equal(await job.getByRole('button', { name: /处理冲突/ }).count(), 1);

  await button('整理单个会话').click();
  await list.locator('input[value="pick-99"]').waitFor({ state: 'attached' });
  await scrollToEnd();
  await list.locator('input[value="pick-0"]').check();
  await button('整理为草稿').click();
  await button('关闭').click();
  await job.getByText('整理完成，有待确认的经验冲突。').waitFor();
  assert.equal(await draftLink.count(), 0);
  assert.equal(await job.getByRole('button', { name: /处理冲突/ }).count(), 1);
  assert.equal(model.requests.length, 1);
});

test('历史列表中的会话在整合失败并重启后可重试，不重复提取或生成草稿', async (t) => {
  const f = await desktopFixture(t);
  const model = await collectorService(t, { nativeFileTools: true });
  Object.assign(f.env, model.env);
  await prepareWorkspace(f);
  const trace = f.env.CODEX_HOME;
  const sessionId = 'recovery-thread';
  const file = await rollout(join(trace, 'sessions', 'recovery.jsonl'), f.project, sessionId);
  const db = new DatabaseSync(join(trace, 'state_5.sqlite'));
  try {
    db.exec(
      'CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, cwd TEXT, source TEXT, agent_role TEXT, archived INTEGER, updated_at INTEGER, rollout_path TEXT)',
    );
    db.prepare("INSERT INTO threads VALUES (?, ?, ?, 'vscode', NULL, 0, ?, ?)").run(
      sessionId,
      '整理重试验收会话',
      toNamespacedPath(f.project),
      Math.floor(Date.now() / 1000),
      toNamespacedPath(file),
    );
  } finally {
    db.close();
  }
  const submit = async (page) => {
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('个人自动化').click();
    await button('整理单个会话').click();
    const dialog = page.getByRole('dialog', { name: '整理单个会话' });
    await dialog.getByRole('radio', { name: /整理重试验收会话/ }).check();
    await dialog.getByRole('button', { name: '整理为草稿' }).click();
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    return page.getByRole('region', { name: '会话总结任务' });
  };
  model.managerResponses.push(503);
  const first = await f.openProfile(f.data);
  await (await submit(first.page)).getByText(/总结失败。.*503/).waitFor();
  assert.equal(model.requests.length, 1);
  assert.equal(model.managerRequests.length, 1);
  assert.equal(model.managerRequests[0].body.nativeFileTools, process.platform === 'win32');
  const raw = model.managerRequests[0].body.sources;
  assert.equal(raw.length, 1);
  const state = join(
    f.project,
    '.superwiki',
    'projects',
    f.repo,
    'storefront',
    'state',
    'personal-experience',
  );
  const rawNames = await readdir(state, { recursive: true });
  assert.ok(rawNames.some((name) => name.includes('raw-experiences') && name.endsWith(raw[0].name)));
  await first.app.close();

  const { page } = await f.openProfile(f.data);
  const job = await submit(page);
  await job.getByRole('button', { name: /查看草稿/ }).click();
  await page.getByRole('region', { name: '草稿内容' }).getByText('恢复前先核对检查点').waitFor();
  assert.equal(model.requests.length, 1);
  assert.equal(model.managerRequests.length, 2);
  assert.deepEqual(model.managerRequests[1].body.sources, raw);
  const listDrafts = async () => JSON.parse((await f.callCli('draft', 'list')).stdout).drafts;
  const drafts = await listDrafts();
  assert.equal(drafts.length, 1);
  await (await submit(page)).getByText('这条会话已整理过。', { exact: true }).waitFor();
  assert.equal(model.requests.length, 1);
  assert.equal(model.managerRequests.length, 2);
  assert.deepEqual(await listDrafts(), drafts);
});

test('索引缺失时手选当前项目会话文件并确认整理', async (t) => {
  const f = await desktopFixture(t);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  await prepareWorkspace(f);
  const wrongFile = await rollout(join(f.temp, 'other.jsonl'), join(f.temp, 'other-project'));
  const name = 'exported-session-'.repeat(12) + '.jsonl';
  const file = await rollout(join(f.temp, name), f.project, 'manual-pick');
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  async function useFile(selected) {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () =>
        path ? { canceled: false, filePaths: [path] } : { canceled: true, filePaths: [] };
    }, selected);
  }
  await button('个人自动化').click();
  await button('整理单个会话').click();
  const modal = page.getByRole('dialog', { name: '整理单个会话' });
  await modal.getByText(/找不到本机 Codex 会话索引/).waitFor();
  const methods = modal.getByRole('group', { name: '整理方式' });
  const history = methods.getByRole('button', { name: '自动检测历史对话', exact: true });
  const fromFile = methods.getByRole('button', { name: '选择对话文件', exact: true });
  const originalAgent = methods.getByRole('button', { name: '发给原 Agent 整理', exact: true });
  assert.equal(await methods.getByRole('button').count(), 3);
  assert.equal(await history.getAttribute('aria-pressed'), 'true');
  await history.click();
  await page.keyboard.press('Tab');
  assert.ok(await fromFile.evaluate((node) => node.matches(':focus-visible')));
  await page.keyboard.press('Enter');
  assert.equal(await fromFile.getAttribute('aria-pressed'), 'true');
  assert.equal(await history.getAttribute('aria-pressed'), 'false');
  assert.equal(await modal.getByRole('textbox', { name: '总结会话提示词' }).count(), 0);
  await page.emulateMedia({ colorScheme: 'light' });
  const selectedBackground = () =>
    fromFile.evaluate((node) => getComputedStyle(node, '::before').backgroundColor);
  const light = await selectedBackground();

  await useFile(wrongFile);
  await button('选择文件…').click();
  await modal.getByText(/所选会话与当前项目不符/).waitFor();
  assert.equal(await button('整理为草稿').isDisabled(), true);

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(760, 520);
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await useFile(file);
  await button('选择文件…').focus();
  await page.keyboard.press('Enter');
  await modal.getByText('已选择文件：' + name).waitFor();
  assert.notEqual(await selectedBackground(), light);
  assert.notEqual(
    await selectedBackground(),
    await methods.evaluate((node) => getComputedStyle(node).backgroundColor),
  );
  const cardBounds = await Promise.all([history, fromFile, originalAgent].map((item) => item.boundingBox()));
  assert.equal(new Set(cardBounds.map(({ y }) => y)).size, 1);
  assert.ok(cardBounds[0].x < cardBounds[1].x && cardBounds[1].x < cardBounds[2].x);
  assert.ok(await modal.locator('.modal-body').evaluate((body) => body.scrollWidth <= body.clientWidth));

  await useFile(null);
  await button('更换文件…').click();
  await button('整理为草稿').waitFor();
  assert.equal(model.requests.length, 0);
  model.responses.push(extraction(exampleExperience));
  await button('整理为草稿').click();
  await modal.getByText('草稿已生成。').waitFor();
  assert.equal(model.requests.length, 1);
});
