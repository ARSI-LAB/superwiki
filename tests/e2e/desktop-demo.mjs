import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const desktop = path.join(workspace, 'apps/desktop');
const require = createRequire(path.join(desktop, 'package.json'));
const { _electron: electron } = require('playwright-core');
const runtime = require('electron');

export async function launchDesktop({ data, executable, env = {} }) {
  if (!data || !path.isAbsolute(data)) throw Error('请指定独立 userData 的绝对路径。');
  const app = await electron.launch({
    executablePath: executable || runtime,
    args: executable ? [] : [desktop],
    env: { ...process.env, ...env, SUPERWIKI_DESKTOP_DATA: data },
    timeout: 35_000
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(40_000);
  await page.locator('#app h1').first().waitFor();
  return { app, page };
}
export async function exerciseDesktop(action, opts) {
  const { app, page } = await launchDesktop({
    data: opts.data,
    executable: opts.executable,
    env: opts.finder ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } : {}
  });
  const shots = [];
  const output = { action };
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shoot = async (label) => {
    if (!opts.out) return;
    await mkdir(opts.out, { recursive: true });
    const target = path.join(opts.out, label + '.png');
    await page.screenshot({ path: target });
    shots.push(target);
  };
  const waitHeading = async (name) =>
    page.getByRole('heading', { name, exact: true, level: 1 }).waitFor({ timeout: 120_000 });
  const finish = async () => {
    await page.locator('#loading').waitFor({ state: 'hidden', timeout: 120_000 });
  };
  const form = async (name) => {
    if (await button('切换项目').isVisible()) await button('切换项目').click();
    // Welcome button's accessible name includes its description.
    const b = page.getByRole('button', { name: new RegExp('^' + name) });
    await b.first().click();
    await waitHeading(name);
    await finish();
  };
  const project = async () => {
    if (!opts.project) return;
    await button('切换项目').click();
    const row = page.getByRole('dialog').getByRole('button').filter({ hasText: opts.project });
    await row.first().click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await finish();
  };
  try {
    if (action === 'finder') {
      await form('创建团队知识库');
      const owner = page.getByLabel('GitHub 账号或组织');
      output.login = await owner.inputValue();
      assert.ok(output.login, await page.locator('body').innerText());
      const recoveredPath = await app.evaluate(() => process.env.PATH);
      for (const command of ['gh', 'codex']) {
        const { stdout } = await promisify(execFile)(command, ['--version'], {
          env: { ...process.env, PATH: recoveredPath }
        });
        output[command] = stdout.trim().split('\n')[0];
      }
      output.runtime = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        executable: process.execPath
      }));
      assert.equal(output.runtime.packaged, true);
      await shoot('packaged-finder-login');
    } else if (action === 'create' || action === 'init') {
      if (!opts.repo) throw Error('缺少 --repo owner/name');
      await form('创建团队知识库');
      if (action === 'create') {
        const [owner, name] = opts.repo.split('/');
        await page.getByLabel('GitHub 账号或组织').fill(owner);
        await page.getByLabel('仓库名称').fill(name);
        assert.equal(await page.getByLabel('仓库可见性').inputValue(), 'private');
        await shoot('create-review');
        await button('创建并初始化').click();
      } else {
        await button('使用已有空仓库').click();
        await page.getByLabel('团队知识库地址').fill(opts.repo);
        await button('初始化仓库').click();
      }
      await waitHeading('管理员');
      await finish();
      await button('复制成员接入说明').click();
      await finish();
      output.prompt = await app.evaluate(({ clipboard }) => clipboard.readText());
      assert.ok(output.prompt.includes(opts.repo));
      if (opts.start) {
        await button('启动本机 Curator').click();
        await page.getByText('正在运行', { exact: true }).waitFor({ timeout: 120_000 });
      }
      await shoot('admin-ready');
    } else if (action === 'join') {
      await form('加入已有知识库');
      await page.getByLabel('团队知识库地址').fill(opts.repo);
      await page.getByRole('textbox', { name: '本地代码项目' }).fill(opts.project);
      await shoot('join-' + path.basename(opts.project));
      await button('加入并同步').click();
      await page.getByRole('button', { name: '切换项目' }).waitFor({ timeout: 120_000 });
      await finish();
      assert.ok((await button('切换项目').innerText()).includes(path.basename(opts.project)));
      output.project = await page.evaluate(() => window.superwiki.project());
      await shoot('joined-' + path.basename(opts.project));
    } else if (action === 'welcome') {
      await waitHeading('SuperWiki');
      await shoot('welcome');
    } else {
      await project();
      if (action === 'start') {
        await button('管理员').click();
        await finish();
        if (await button('启动本机 Curator').isVisible()) await button('启动本机 Curator').click();
        await page.getByText('正在运行', { exact: true }).waitFor();
        await shoot('curator-running');
      } else if (action === 'edit-publish') {
        await button('草稿箱').click();
        await finish();
        if (opts.draft)
          await page.locator('[data-act="draft"]').filter({ hasText: opts.draft }).first().click();
        const editor = page.getByRole('textbox', { name: '草稿正文' });
        await editor.waitFor();
        const original = await editor.inputValue();
        const edited =
          original.trimEnd() + '\n\n' + (opts.append || '本次分享已核对恢复完成后的运行记录。') + '\n';
        await editor.fill(edited);
        await button('预览分享').click();
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        assert.equal(await dialog.getByTestId('preview-body').textContent(), edited);
        if (opts.repo) assert.ok((await dialog.innerText()).includes(opts.repo));
        output.body = edited;
        await shoot('draft-preview');
        await dialog.getByRole('button', { name: '确认分享并提交 PR' }).click();
        await page.getByRole('heading', { name: '投稿已提交' }).waitFor({ timeout: 120_000 });
        output.url = await button('打开投稿 PR').getAttribute('data-value');
        assert.match(output.url, /\/pull\/\d+$/);
        await shoot('draft-submitted');
      } else if (action === 'activity' || action === 'bounty') {
        await button('活动').click();
        await waitHeading('活动');
        await finish();
        if (opts.number) {
          const pattern = new RegExp(
            (action === 'bounty' ? '我的 Bounty' : '投稿 PR') + ' #' + Number(opts.number) + '(?!\\d)'
          );
          const row = page.locator('[data-act="activity-item"]').filter({ hasText: pattern }).first();
          await row.click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          output.detail = await dialog.innerText();
          if (opts.open) {
            const link = dialog.getByRole('button', {
              name: action === 'bounty' ? '打开 Bounty' : '打开正式条目'
            });
            output.opened = await link.getAttribute('data-value');
            await link.click();
            await finish();
          }
        }
        await shoot(action + (opts.number ? '-' + opts.number : ''));
      } else if (action === 'knowledge') {
        await button('团队知识').click();
        await finish();
        if (opts.refresh) {
          await button('刷新知识').click();
          await finish();
        }
        if (opts.search) {
          await page.getByRole('searchbox').fill(opts.search);
          await finish();
        }
        output.text = await page.locator('main').innerText();
        await shoot('knowledge');
      } else if (action === 'inspect') {
        output.text = await page.locator('#app').innerText();
        await shoot('inspect');
      } else throw Error('未知命令 ' + action);
    }
    output.screenshots = shots;
    if (opts.out)
      await writeFile(
        path.join(
          opts.out,
          (action === 'join' ? 'join-' + path.basename(opts.project) : action) + '-result.json'
        ),
        JSON.stringify(output, null, 2) + '\n'
      );
    return output;
  } catch (err) {
    await shoot(action + '-failed').catch(() => {});
    throw Error(
      String(err) + '\n界面当前内容：\n' + (await page.locator('body').innerText()).slice(0, 3000),
      { cause: err }
    );
  } finally {
    await app.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      finder: { type: 'boolean' },
      data: { type: 'string' },
      repo: { type: 'string' },
      project: { type: 'string' },
      out: { type: 'string' },
      start: { type: 'boolean' },
      refresh: { type: 'boolean' },
      open: { type: 'boolean' },
      search: { type: 'string' },
      draft: { type: 'string' },
      append: { type: 'string' },
      number: { type: 'string' },
      executable: { type: 'string' }
    }
  });
  try {
    const result = await exerciseDesktop(positionals[0], {
      ...values,
      data: values.data || process.env.SUPERWIKI_DESKTOP_DATA
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
