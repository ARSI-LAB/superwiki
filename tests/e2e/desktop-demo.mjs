import { launchDesktop } from './launch-desktop.mjs';
import { markdown } from '../../apps/desktop/src/renderer/markdown.ts';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { repoSlug } from '../../packages/core/dist/index.js';

export async function exerciseDesktop(action, opts) {
  const { app, page } = await launchDesktop({
    data: opts.data,
    executable: opts.executable,
    env: opts.finder ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } : {},
  });
  const projectId = opts['project-id'];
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
  const openCurator = async () => {
    await page
      .getByRole('navigation', { name: '团队维护' })
      .getByRole('button', { name: '团队自动化', exact: true })
      .click();
    await finish();
  };
  const form = async (name) => {
    const entry = page.getByRole('button', { name: new RegExp('^' + name) });
    if (!(await entry.isVisible()))
      throw Error('当前工作台已经配置。请为其他演示成员指定独立的 --data 目录。');
    await entry.click();
    await waitHeading(name);
    await finish();
  };
  const checkProject = async () => {
    const binding = await page.evaluate(() => window.superwiki.project());
    assert.equal(
      binding.projectDir,
      await realpath(opts.project),
      '请为每个成员的 --project 使用独立的 --data 配置',
    );
    return binding;
  };
  try {
    if (action === 'finder') {
      await form('创建团队知识库');
      const owner = page.getByLabel('GitHub 账号或组织');
      await page.waitForFunction(() => !!document.querySelector('input[name=owner]')?.value);
      output.login = await owner.inputValue();
      assert.ok(output.login, await page.locator('body').innerText());
      const recoveredPath = await app.evaluate(() => process.env.PATH);
      for (const command of ['gh', 'codex']) {
        const { stdout } = await promisify(execFile)(command, ['--version'], {
          env: { ...process.env, PATH: recoveredPath },
        });
        output[command] = stdout.trim().split('\n')[0];
      }
      output.runtime = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        executable: process.execPath,
      }));
      assert.equal(output.runtime.packaged, true);
      await shoot('packaged-finder-login');
    } else if (action === 'create' || action === 'init') {
      if (!opts.repo || !opts.project) throw Error('需要 --repo owner/name 和 --project 本地代码目录');
      await form('创建团队知识库');
      if (action === 'create') {
        const [owner, name] = opts.repo.split('/');
        await page.getByLabel('GitHub 账号或组织').fill(owner);
        await page.getByLabel('仓库名称').fill(name);
        assert.equal(await page.getByLabel('仓库可见性').inputValue(), 'private');
        await shoot('create-review');
        await button('创建知识库').click();
      } else {
        await page.getByRole('radio', { name: '使用已有仓库' }).check();
        await page.getByLabel('团队知识库地址').fill(opts.repo);
        await button('初始化仓库').click();
      }
      await button('添加项目').waitFor();
      const projects = await page.evaluate(
        async (repo) => (await window.superwiki.inspectWikiRepository(repo)).projects,
        opts.repo,
      );
      const title = opts.title ?? projectId ?? 'storefront';
      const existing = projects.find((project) => project.id === projectId || project.title === title);
      if (!existing) {
        await button('添加项目').click();
        await page.getByLabel('项目名称').fill(title);
        await button('创建项目').click();
      } else if (projects.length > 1) {
        await page.getByRole('combobox', { name: '选择要连接的项目' }).selectOption(existing.id);
      }
      await app.evaluate(({ dialog }, dir) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
      }, opts.project);
      await button('选择本地仓库').click();
      await button('连接并同步').click();
      await button('进入项目').click();
      await button('设置').click();
      await waitHeading('设置');
      await finish();
      output.projectId = (await page.evaluate(() => window.superwiki.home())).team.projectId;
      output.prompt = await page.getByRole('textbox', { name: '成员接入说明' }).inputValue();
      assert.ok(output.prompt.includes(opts.repo));
      if (opts.start) {
        await openCurator();
        await button('开启团队自动化').click();
        await page
          .locator('.automation-state')
          .filter({ hasText: /^运行中$/ })
          .waitFor({ timeout: 120_000 });
      }
      await shoot('admin-ready');
    } else if (action === 'join') {
      if (!opts.project || !opts.repo) throw Error('接入需要 --project 本地代码目录 和 --repo owner/name');
      const home = await page.evaluate(() => window.superwiki.home());
      if (!home.project) {
        await button('填入已有 Wiki 地址').click();
        await page.getByLabel('GitHub 仓库地址').fill(opts.repo);
        await button('使用此知识库').click();
        await app.evaluate(({ dialog }, dir) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
        }, opts.project);
        await button('选择本地仓库').click();
        await finish();
        await page.getByRole('button', { name: '刷新项目' }).waitFor();
        await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新项目"]')?.disabled);
        const picker = page.getByRole('combobox', { name: '选择要连接的项目' });
        if (await picker.count()) await picker.selectOption(projectId ?? 'storefront');
        else if (projectId) {
          const projects = await page.evaluate(
            async (repo) => (await window.superwiki.inspectWikiRepository(repo)).projects,
            opts.repo,
          );
          assert.deepEqual(
            projects.map((project) => project.id),
            [projectId],
          );
        }
        const connect = page.getByRole('button', {
          name: /^(连接并同步|切换并同步|打开已绑定项目)$/,
        });
        if (await connect.isVisible()) {
          await shoot('join-' + path.basename(opts.project));
          const installing = (await connect.innerText()) !== '打开已绑定项目';
          await connect.click();
          if (installing) await button('进入项目').click();
        }
        await page.getByRole('group', { name: '当前项目' }).waitFor({ timeout: 120_000 });
        await finish();
      }
      output.project = await checkProject();
      if (projectId) assert.equal(output.project.projectId, projectId);
      assert.equal(output.project.repo.toLowerCase(), repoSlug(opts.repo).toLowerCase());
      await shoot('joined-' + path.basename(opts.project));
    } else if (action === 'welcome') {
      await waitHeading('连接项目');
      await shoot('welcome');
    } else {
      if (opts.project) await checkProject();
      if (action === 'start') {
        await openCurator();
        if (await button('开启团队自动化').isVisible()) await button('开启团队自动化').click();
        await page
          .locator('.automation-state')
          .filter({ hasText: /^运行中$/ })
          .waitFor();
        await shoot('curator-running');
      } else if (action === 'edit-publish') {
        await button('待分享').click();
        await finish();
        if (opts.draft)
          await page.locator('[data-act="draft"]').filter({ hasText: opts.draft }).first().click();
        await button('编辑草稿').click();
        const editor = page.getByRole('textbox', { name: '草稿正文' });
        await editor.waitFor();
        const file = await page.locator('[data-act="draft"][aria-current="true"]').getAttribute('data-value');
        const original = await editor.inputValue();
        const edited =
          original.trimEnd() + '\n\n' + (opts.append || '本次分享已核对恢复完成后的运行记录。') + '\n';
        await editor.fill(edited);
        await button('预览分享').click();
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        const saved = await readFile(file, 'utf8');
        assert.equal(saved.replace(/\r\n?/g, '\n'), edited);
        const article = dialog.getByRole('article', { name: '草稿预览' });
        assert.ok(
          await article.evaluate((element, html) => {
            const document = new DOMParser().parseFromString(html, 'text/html');
            return element.innerHTML === document.body.innerHTML;
          }, markdown(saved)),
        );
        if (opts.repo) assert.ok((await dialog.innerText()).includes(opts.repo));
        output.body = saved;
        await shoot('draft-preview');
        await dialog.getByRole('button', { name: '确认分享并提交 PR' }).click();
        const receipt = page.getByRole('button', { name: /^已提交 PR #/ });
        await receipt.waitFor({ timeout: 120_000 });
        await receipt.click();
        output.url = await button('打开分享 PR').getAttribute('data-value');
        assert.match(output.url, /\/pull\/\d+$/);
        await shoot('draft-submitted');
      } else if (action === 'activity' || action === 'bounty') {
        const section = action === 'bounty' ? '团队问答' : '我的分享';
        await button(section).click();
        await waitHeading(section);
        await finish();
        await page.getByText('正在刷新列表…', { exact: true }).waitFor({ state: 'hidden', timeout: 120_000 });
        if (opts.number) {
          const pattern = new RegExp(
            (action === 'bounty' ? '团队提问' : '分享 PR') + ' #' + Number(opts.number) + '(?!\\d)',
          );
          const row = page.locator('[data-act="activity-item"]').filter({ hasText: pattern }).first();
          await row.click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          output.detail = await dialog.innerText();
          if (opts.open) {
            const link = dialog.getByRole('button', {
              name: action === 'bounty' ? '在 GitHub 中查看 Issue' : '打开合入内容',
            });
            output.opened = await link.getAttribute('data-value');
            await link.click();
            await finish();
          }
        }
        await shoot(action + (opts.number ? '-' + opts.number : ''));
      } else if (action === 'knowledge') {
        await button('知识库').click();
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
          (action === 'join' ? 'join-' + path.basename(opts.project) : action) + '-result.json',
        ),
        JSON.stringify(output, null, 2) + '\n',
      );
    return output;
  } catch (err) {
    await shoot(action + '-failed').catch(() => {});
    throw Error(
      String(err) + '\n界面当前内容：\n' + (await page.locator('body').innerText()).slice(0, 3000),
      { cause: err },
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
      'project-id': { type: 'string' },
      title: { type: 'string' },
      project: { type: 'string' },
      out: { type: 'string' },
      start: { type: 'boolean' },
      refresh: { type: 'boolean' },
      open: { type: 'boolean' },
      search: { type: 'string' },
      draft: { type: 'string' },
      append: { type: 'string' },
      number: { type: 'string' },
      executable: { type: 'string' },
    },
  });
  try {
    const result = await exerciseDesktop(positionals[0], {
      ...values,
      data: values.data || process.env.SUPERWIKI_DESKTOP_DATA,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
