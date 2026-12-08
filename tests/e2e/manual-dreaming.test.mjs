import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import {
  collectorService,
  exampleExperience,
  extraction,
  rollout,
} from '../integration/fixtures/collector-service.mjs';

const report = { slug: 'open-report', summary: '# 查阅旧报告\n\n先确认结果目录是否已有报告。' };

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
    const autoShare = panel.getByLabel('整理后自动提交全部待分享内容');
    assert.equal(await autoShare.isChecked(), false);
    if (mode !== '关闭自动分享') {
      await autoShare.check();
      await panel.getByLabel('分享前检查').waitFor();
      assert.equal(await panel.getByLabel('分享前检查').inputValue(), 'check');
      await page.getByText('正在保存设置…', { exact: true }).waitFor({ state: 'hidden' });
    }
    await panel.getByRole('button', { name: '运行一次' }).click();
    const result =
      mode === '关闭自动分享'
        ? /已准备 2 份经验草稿/
        : mode === '检查未通过'
          ? /未通过敏感信息检查，已留在待分享/
          : /已自动分享 1 份/;
    await panel.getByText(result).waitFor();
    assert.equal(await panel.getByRole('switch').isChecked(), false);
    assert.equal(model.requests.length, 1);
    assert.equal(model.managerRequests.length, 1);
    await button('待分享').click();
    const pulls = JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).pulls;
    if (mode === '检查通过') {
      await page.getByText('还没有待分享的内容').waitFor();
      assert.equal(Object.keys(pulls).length, 1);
    } else {
      const changes = page.getByRole('region', { name: 'PR 文件差异' });
      await changes.waitFor();
      assert.match(await changes.innerText(), /恢复前先核对检查点[\s\S]*临时项目回放检查通过/);
      assert.equal(Object.keys(pulls).length, 0);
    }
  });
}

test('加载第 50 条以前的单条会话并在后台总结', async (t) => {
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
    for (let i = 0; i < 53; i++) insert.run('pick-' + i, '会话 ' + i, f.project, 'vscode', 0, i, file);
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
    await list.locator('[value="pick-52"]').check();
    durations.push(
      await page.evaluate(() => performance.measure('picker', 'picker-open', 'picker-selected').duration),
    );
  }
  t.diagnostic('打开列表到选中会话（毫秒）' + durations.map((ms) => ms.toFixed(1)).join(', '));
  await button('在 Agent 中整理').click();
  assert.ok(await button('复制提示词').isVisible());
  assert.equal(await button('整理为草稿').count(), 0);
  await button('从对话记录整理').click();
  assert.equal(await list.locator(':checked').inputValue(), 'pick-52');
  const options = list.getByRole('radio');
  assert.equal(await options.count(), 50);
  assert.equal(await options.first().getAttribute('value'), 'pick-52');
  assert.equal(await options.last().getAttribute('value'), 'pick-3');
  assert.equal(model.requests.length, 0);
  await page.getByRole('button', { name: /加载更早会话/ }).click();
  await list.locator('input[value="pick-0"]').waitFor({ state: 'attached' });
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
  const draft = await page.getByRole('region', { name: 'PR 文件差异' }).innerText();
  assert.match(draft, /恢复前先核对检查点/);
  assert.match(draft, /查阅旧报告/);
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
  await list.locator('input[value="pick-52"]').waitFor({ state: 'attached' });
  await page.getByRole('button', { name: /加载更早会话/ }).click();
  await list.locator('input[value="pick-0"]').check();
  await button('整理为草稿').click();
  await button('关闭').click();
  await job.getByText('整理完成，有待确认的经验冲突。').waitFor();
  assert.equal(await draftLink.count(), 0);
  assert.equal(await job.getByRole('button', { name: /处理冲突/ }).count(), 1);
  assert.equal(model.requests.length, 1);
});
