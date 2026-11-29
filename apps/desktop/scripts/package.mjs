import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const windows = process.platform === 'win32';
if (!windows && process.platform !== 'darwin') throw Error('请在 Windows 或 macOS 上构建对应的桌面包。');
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const release = path.join(app, 'release');
const { version } = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));

async function installApp(resources) {
  await rm(path.join(resources, 'default_app.asar'), { force: true });
  const packaged = path.join(resources, 'app');
  await mkdir(packaged, { recursive: true });
  for (const group of ['main', 'preload', 'renderer']) {
    await cp(path.join(app, 'dist', group), path.join(packaged, 'dist', group), { recursive: true });
  }
  await writeFile(
    path.join(packaged, 'package.json'),
    JSON.stringify({
      name: 'superwiki-desktop',
      productName: 'SuperWiki',
      version,
      type: 'module',
      main: 'dist/main/main.mjs',
    }),
  );
}

async function packageMac(stage, archive) {
  const bundle = path.join(stage, 'SuperWiki.app');
  execFileSync('/usr/bin/ditto', [path.resolve(electron, '../../..'), bundle]);
  const contents = path.join(bundle, 'Contents');
  await installApp(path.join(contents, 'Resources'));
  await rename(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS/SuperWiki'));
  for (const [key, value] of Object.entries({
    CFBundleExecutable: 'SuperWiki',
    CFBundleName: 'SuperWiki',
    CFBundleDisplayName: 'SuperWiki',
    CFBundleIdentifier: 'org.superwiki.desktop',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
  })) {
    execFileSync('/usr/libexec/PlistBuddy', [
      '-c',
      'Set :' + key + ' ' + value,
      path.join(contents, 'Info.plist'),
    ]);
  }
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', bundle, archive]);
  await rm(path.join(release, 'SuperWiki.app'), { recursive: true, force: true });
  await rename(bundle, path.join(release, 'SuperWiki.app'));
}

async function packageWindows(stage, archive) {
  const bundle = path.join(stage, 'SuperWiki');
  await cp(path.dirname(electron), bundle, { recursive: true });
  await installApp(path.join(bundle, 'resources'));
  await rename(path.join(bundle, path.basename(electron)), path.join(bundle, 'SuperWiki.exe'));
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-c', '-f', path.basename(archive), 'SuperWiki'], {
    cwd: stage,
    windowsHide: true,
  });
}

await mkdir(release, { recursive: true });
const stage = await mkdtemp(path.join(release, '.package-'));
try {
  const archive = 'SuperWiki-' + (windows ? 'Windows' : 'macOS') + '-' + process.arch + '.zip';
  const stagedArchive = path.join(stage, archive);
  if (windows) await packageWindows(stage, stagedArchive);
  else await packageMac(stage, stagedArchive);
  await rename(stagedArchive, path.join(release, archive));
  console.log(path.join(release, archive));
} finally {
  await rm(stage, { recursive: true, force: true });
}
