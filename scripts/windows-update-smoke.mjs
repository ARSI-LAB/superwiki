// Run in the interactive Windows test account after installing the isolated baseline NSIS package.
// node scripts/windows-update-smoke.mjs --root <directory containing dist/update-input.json>
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs, promisify } from 'node:util';

export async function startFeed(candidateDir, installerName) {
  const files = new Map();
  const downloads = new Set();
  for (const name of ['latest.yml', installerName, installerName + '.blockmap']) {
    const file = path.join(candidateDir, name);
    files.set('/' + encodeURIComponent(name), { file, size: (await stat(file)).size });
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const asset = files.get(url.pathname);
    if (!asset || !['HEAD', 'GET'].includes(req.method)) {
      res.writeHead(404).end();
      return;
    }
    let start = 0;
    let end = asset.size - 1;
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      start = Number(match?.[1]);
      end = match?.[2] ? Math.min(Number(match[2]), end) : end;
      if (!match || start > end) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + asset.size }).end();
        return;
      }
      res.setHeader('Content-Range', `bytes ${start}-${end}/${asset.size}`);
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') res.end();
    else {
      downloads.add(path.basename(asset.file));
      try {
        await pipeline(createReadStream(asset.file, { start, end }), res);
      } catch (error) {
        if (!res.destroyed) res.destroy(error);
      }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + server.address().port, server, downloads };
}

const run = promisify(execFile);
async function windowsShell(script, env) {
  const { stdout } = await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from("$ErrorActionPreference = 'Stop'\n" + script, 'utf16le').toString('base64'),
    ],
    { env: { ...process.env, ...env }, timeout: 150_000, windowsHide: true },
  );
  return stdout.trim();
}

// Observe the NSIS relaunch before starting any further application process.
const readRestartedWindow = `
$deadline = [datetime]::UtcNow.AddSeconds(120)
$seen = 'no replacement process'
while ([datetime]::UtcNow -lt $deadline) {
  $processes = Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($env:SMOKE_EXE)) -ErrorAction SilentlyContinue
  foreach ($p in $processes) {
    if ($p.Id -eq $env:SMOKE_OLD_PID -or $p.Path -ne $env:SMOKE_EXE -or !$p.MainWindowHandle.ToInt64()) { continue }
    $seen = "pid=$($p.Id) version=$($p.MainModule.FileVersionInfo.ProductVersion)"
    # The installed NSIS template passes --updated only on its upgrade relaunch.
    $command = (Get-CimInstance Win32_Process -Filter "ProcessId = $($p.Id)").CommandLine
    if ($command -notmatch '(?:^|\\s)--updated(?:\\s|$)') { continue }
    @{ pid = $p.Id; version = $p.MainModule.FileVersionInfo.ProductVersion; window = $p.MainWindowHandle.ToInt64(); updated = $true } | ConvertTo-Json -Compress
    exit 0
  }
  Start-Sleep -Milliseconds 500
}
throw "Timed out waiting for NSIS to relaunch the application: $seen"
`;

const stopRestartedWindow = `
$p = Get-Process -Id ([int]$env:SMOKE_PID) -ErrorAction SilentlyContinue
if (!$p) { exit 0 }
if ($p.Path -ne $env:SMOKE_EXE) { throw "Unexpected executable for PID $($p.Id)" }
$command = (Get-CimInstance Win32_Process -Filter "ProcessId = $($p.Id)").CommandLine
if ($command -notmatch '(?:^|\\s)--updated(?:\\s|$)') { throw "Unexpected command line for PID $($p.Id)" }
$p.Kill()
if (!$p.WaitForExit(15000)) { throw "Upgrade test process did not exit" }
`;

function assertChild(parent, child) {
  const relative = path.relative(parent, child);
  assert.ok(
    relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative),
    '测试路径必须位于 ' + parent + ' 内：' + child,
  );
}

async function smoke(root, legacy) {
  assert.equal(process.platform, 'win32', '请在 Windows 安装包所在用户会话运行。');
  const dist = await realpath(path.join(root, 'dist'));
  const input = JSON.parse(
    (await readFile(path.join(dist, 'update-input.json'), 'utf8')).replace(/^\uFEFF/, ''),
  );
  const { productName, appId, cacheName, fromVersion, toVersion } = input;
  assert.ok(
    productName && path.basename(productName) === productName && productName.toLowerCase() !== 'superwiki',
  );
  assert.ok(appId && appId !== 'org.superwiki.desktop');
  assert.ok(cacheName && path.basename(cacheName) === cacheName && /updater/i.test(cacheName));
  assert.ok(
    process.env.APPDATA && !process.env.SUPERWIKI_DESKTOP_DATA,
    '测试使用隔离应用的默认用户数据目录。',
  );
  const executable = await realpath(input.executable);
  const candidate = await realpath(input.candidateDir);
  const installDir = await realpath(input.installDir);
  assertChild(dist, installDir);
  assertChild(dist, candidate);
  assert.equal(path.dirname(executable), installDir);
  assert.equal(path.basename(executable).toLowerCase(), productName.toLowerCase() + '.exe');
  const configPath = await realpath(path.join(installDir, 'resources', 'app-update.yml'));
  assertChild(installDir, configPath);
  const original = await readFile(configPath, 'utf8');
  const installer = `SuperWiki-Setup-${toVersion}-x64.exe`;
  const feed = await startFeed(candidate, installer);
  const runId = randomUUID();
  const config = `provider: generic\nurl: ${feed.url}/\nuseMultipleRangeRequest: false\nupdaterCacheDirName: ${JSON.stringify(cacheName + '/' + runId)}\n`;
  const env = { SMOKE_EXE: executable };
  let app;
  let restartedPID;
  try {
    const data = path.join(process.env.APPDATA, productName);
    await mkdir(data, { recursive: true });
    const workspace = path.join(data, 'project-workspaces.json');
    let repo = 'update-smoke/project-' + runId;
    const fixture = (name) => ({
      version: 3,
      teams: [{ repo: name, projectId: 'storefront', dirs: [], notified: [] }],
      active: null,
    });
    function verifyBaseline(settings) {
      const expected = fixture(repo);
      if (settings.active !== null) expected.active = { repo, projectId: 'storefront', dir: null };
      const prompt = settings.teams?.[0]?.prompt;
      if (prompt !== undefined) {
        assert.ok(
          typeof prompt === 'string' &&
            prompt.includes(
              'superwiki project join https://github.com/' + repo + ' --project-id PROJECT_ID --json',
            ),
        );
        expected.teams[0].prompt = prompt;
      }
      assert.deepEqual(settings, expected, '工作台必须属于本次安装验收。');
    }
    try {
      await writeFile(workspace, JSON.stringify(fixture(repo)), { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = JSON.parse(await readFile(workspace, 'utf8'));
      repo = existing.teams?.[0]?.repo ?? '';
      assert.match(repo, /^update-smoke\/project-[0-9a-f-]{36}$/);
      verifyBaseline(existing);
    }
    await writeFile(configPath, config);
    const requireDesktop = createRequire(path.resolve(import.meta.dirname, '../apps/desktop/package.json'));
    const { _electron: electron } = requireDesktop('playwright-core');
    const launch = () =>
      electron.launch({
        executablePath: executable,
        env: {
          ...process.env,
          SUPERWIKI_TEST_BACKGROUND: '0',
          ...(legacy && { SUPERWIKI_DESKTOP_DATA: data }),
        },
      });
    app = await launch();
    let page = await app.firstWindow({ timeout: 45_000 });
    await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 45_000 });
    const status = await page.evaluate(() => globalThis.superwiki.desktopUpdate());
    assert.equal(status.version, fromVersion);
    assert.deepEqual((await page.evaluate(() => globalThis.superwiki.home())).teams, [
      { repo, projectId: 'storefront', dirs: [] },
    ]);
    const beforeUpdate = JSON.parse(await readFile(workspace, 'utf8'));
    verifyBaseline(beforeUpdate);
    console.log('旧版读取工作台', JSON.stringify({ ...status, repo }));
    const region = () => page.getByRole('region', { name: legacy ? '应用更新' : '新版提示', exact: true });
    const install = () => region().getByRole('button', { name: '安装并重启', exact: true });
    if (legacy) {
      await page.getByRole('button', { name: '添加项目', exact: true }).click();
      await region().getByRole('button', { name: '检查更新', exact: true }).click();
      await region().getByRole('button', { name: '下载更新', exact: true }).click();
    }
    await install().waitFor({ timeout: 90_000 });
    const ready = await page.evaluate(() => globalThis.superwiki.desktopUpdate());
    assert.equal(ready.phase, 'ready', JSON.stringify(ready));
    assert.equal(ready.nextVersion, toVersion);
    assert.ok(
      feed.downloads.has('latest.yml') && feed.downloads.has(installer),
      '须实测从本机源下载候选安装器',
    );
    console.log('候选安装器已下载', JSON.stringify({ ...ready, files: [...feed.downloads] }));
    if (!legacy) {
      await region().getByRole('button', { name: '稍后' }).click();
      await region().waitFor({ state: 'hidden' });
      await app.close();
      app = await launch();
      page = await app.firstWindow({ timeout: 45_000 });
      await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 45_000 });
      assert.equal((await page.evaluate(() => globalThis.superwiki.desktopUpdate())).version, fromVersion);
      await install().waitFor({ timeout: 90_000 });
      console.log('选择稍后并退出后仍为旧版，再次启动自动提示安装。');
    }
    const oldPID = app.process().pid;
    const closed = app.waitForEvent('close', { timeout: 100_000 });
    // The IPC response can race with process shutdown. Only accept a lost response if this app closed.
    await Promise.all([
      closed,
      install()
        .click()
        .catch((error) => {
          if (!page.isClosed()) throw error;
        }),
    ]);
    app = undefined;
    const restarted = JSON.parse(
      await windowsShell(readRestartedWindow, { ...env, SMOKE_OLD_PID: String(oldPID) }),
    );
    restartedPID = restarted.pid;
    assert.notEqual(restartedPID, oldPID);
    assert.ok(restarted.window && restarted.updated);
    assert.ok([toVersion, toVersion + '.0'].includes(restarted.version), JSON.stringify(restarted));
    assert.deepEqual(JSON.parse(await readFile(workspace, 'utf8')), beforeUpdate);
    console.log(
      '已验证 NSIS 自动重启、候选版本及磁盘工作台',
      JSON.stringify({ oldPID, ...restarted, workspace }),
    );
    await windowsShell(stopRestartedWindow, { ...env, SMOKE_PID: String(restartedPID) });
    restartedPID = undefined;

    app = await launch();
    const restoredPage = await app.firstWindow({ timeout: 45_000 });
    await restoredPage.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 45_000 });
    const userData = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal((await realpath(userData)).toLowerCase(), (await realpath(data)).toLowerCase());
    const restored = await restoredPage.evaluate(async () => ({
      status: await globalThis.superwiki.desktopUpdate(),
      home: await globalThis.superwiki.home(),
    }));
    assert.equal(restored.status.version, toVersion);
    assert.deepEqual(restored.home.teams, [{ repo, projectId: 'storefront', dirs: [] }]);
    console.log(
      '已验证从同一安装目录再次启动并通过 renderer IPC 恢复工作台',
      JSON.stringify({ pid: app.process().pid, version: restored.status.version, userData, repo }),
    );
  } finally {
    try {
      if (app) await app.close();
      if (restartedPID) await windowsShell(stopRestartedWindow, { ...env, SMOKE_PID: String(restartedPID) });
      // Keep the new installer's own feed. Restore the baseline only if our temporary config is still there.
      if ((await readFile(configPath, 'utf8').catch(() => null)) === config)
        await writeFile(configPath, original);
    } finally {
      feed.server.closeAllConnections();
      await new Promise((resolve) => feed.server.close(resolve));
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { root: { type: 'string' }, legacy: { type: 'boolean' } } });
  assert.ok(values.root, 'Usage: node scripts/windows-update-smoke.mjs --root <Root>');
  await smoke(path.resolve(values.root), values.legacy);
}
