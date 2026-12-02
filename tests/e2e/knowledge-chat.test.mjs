import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
test('首页进入临时问答页，可连续追问、引用原文，离开后清空对话', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { temp } = fixture;
  const qaBin = path.join(temp, 'qa-bin');
  await mkdir(qaBin);
  const codexScript = `#!/usr/bin/env node
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
const { question, passages, conversation } = JSON.parse(input.trim().split('\\n').at(-1));
if (question === '无依据的问题' && (conversation.at(-1)?.question !== '项目约定是什么？' || !conversation.at(-1).answer)) throw Error('缺少上一轮问答');
if (question === '验证重试') {
  const marker = require('node:path').join(__dirname, 'retried');
  if (!fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); process.exit(1); }
}
const content = question === '无依据的问题' ? { answer: '', sources: [] }
  : { answer: Array(30).fill(passages[0].text.slice(0, 50)).join('\\n'), sources: [1] };
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], JSON.stringify(content));`;
  if (process.platform === 'win32') {
    const entry = path.join(qaBin, 'node_modules/@openai/codex/bin');
    await mkdir(entry, { recursive: true });
    await writeFile(path.join(entry, 'codex.js'), codexScript);
    await writeFile(path.join(qaBin, 'codex.cmd'), '');
  } else {
    await writeFile(path.join(qaBin, 'codex'), codexScript, { mode: 0o755 });
  }
  fixture.env.PATH = qaBin + path.delimiter + fixture.env.PATH;
  const { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const homeHeading = page.getByRole('heading', { name: '团队知识库', level: 1 });
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      globalThis.desktopTestClipboard = text;
    };
  });
  const question = page.getByRole('textbox', { name: '知识库问题' });
  await question.fill('项目约定是什么？');
  await question.press('Enter');
  const chatHeading = page.getByRole('heading', { name: '知识库问答', level: 1 });
  await chatHeading.waitFor();
  if (process.platform === 'darwin') assert.equal((await chatHeading.boundingBox()).y, 30);
  const answer = page.locator('.chat-turn');
  const link = answer.getByRole('link').first();
  await link.waitFor();
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  assert.equal(
    await page.locator('.chat-scroll').evaluate((node) => node.scrollHeight > node.clientHeight),
    true,
  );
  assert.equal(await question.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight), true);
  assert.match(
    await link.getAttribute('href'),
    /^https:\/\/github\.com\/example\/team-wiki\/blob\/[a-f0-9]{40}\/wiki\//,
  );
  await button('跳到最新消息').click();
  await button('跳到最新消息').waitFor({ state: 'hidden' });
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  await button('复制回答和引用').click();
  await button('已复制回答和引用').waitFor();
  const copied = await app.evaluate(() => globalThis.desktopTestClipboard);
  assert.ok(copied.startsWith(await answer.locator('.chat-answer').textContent()));
  assert.ok(copied.includes(await link.getAttribute('href')));
  await question.fill('无依据的问题');
  await button('发送问题').click();
  await answer.getByRole('button', { name: '向团队提问' }).click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByLabel('问题正文').evaluate((node) => node === document.activeElement), true);
  assert.ok((await dialog.getByLabel('问题正文').inputValue()).startsWith('无依据的问题'));
  assert.equal(await dialog.locator('textarea').count(), 1);
  assert.equal(await dialog.locator('textarea').evaluate((node) => getComputedStyle(node).resize), 'none');
  assert.match(await dialog.getByLabel('问题正文').inputValue(), /github\.com\/example\/team-wiki\/blob\//);
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.equal(await answer.count(), 2);
  await button('首页').click();
  await homeHeading.waitFor();
  await button('知识库问答').click();
  await page.getByText('想了解项目里的哪件事？').waitFor();
  assert.equal(await answer.count(), 0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
  await page.waitForFunction(() => innerWidth === 760);
  await button('项目有哪些开发约定？').click();
  assert.equal(await question.inputValue(), '项目有哪些开发约定？');
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  await question.press('Shift+Enter');
  assert.ok((await question.inputValue()).includes('\n'));
  assert.equal(await answer.count(), 0);
  await question.fill('验证重试');
  await question.press('Enter');
  await button('重试').click();
  await answer.getByRole('link').first().waitFor();
  assert.equal(await answer.count(), 1);
  assert.equal(await question.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight), true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
  const archive = path.join(temp, 'archived');
  const relativePath = 'wiki/members/mei/inbox/memory/rollout_summaries/session.md';
  await fixture.git('clone', '-q', fixture.gitdir, archive);
  await mkdir(path.dirname(path.join(archive, relativePath)), { recursive: true });
  await writeFile(
    path.join(archive, relativePath),
    'thread_id: demo\nupdated_at: 2026-12-01T00:00:00Z\n\n# NimbusQuorum\nNimbusQuorum 的验收记录。',
  );
  await fixture.git('-C', archive, 'add', relativePath);
  await fixture.git(
    '-C',
    archive,
    '-c',
    'user.name=Demo',
    '-c',
    'user.email=demo@example.invalid',
    'commit',
    '-qm',
    '归档成员经验',
  );
  await fixture.git('-C', archive, 'push', 'origin', 'HEAD:main');
  const commit = (await fixture.git('-C', archive, 'rev-parse', 'HEAD')).stdout.trim();
  await question.fill('NimbusQuorum');
  await question.press('Enter');
  const evidence = page
    .locator('.chat-turn')
    .last()
    .getByRole('link', { name: /mei.*2026-12-01.*NimbusQuorum/ });
  await evidence.waitFor();
  assert.equal(
    await evidence.getAttribute('href'),
    'https://github.com/' + fixture.repo + '/blob/' + commit + '/' + relativePath,
  );
  await button('首页').click();
  await homeHeading.waitFor();
});
