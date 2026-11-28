import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

if (process.platform !== 'darwin') throw Error('当前本地安装包适用于 macOS。');
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const release = path.join(app, 'release');
await mkdir(release, { recursive: true });
const stage = await mkdtemp(path.join(release, '.package-'));
const bundle = path.join(stage, 'SuperWiki.app');
try {
  const source = path.resolve(electron, '../../..');
  execFileSync('/usr/bin/ditto', [source, bundle]);
  const contents = path.join(bundle, 'Contents');
  const resources = path.join(contents, 'Resources');
  await rm(path.join(resources, 'default_app.asar'), { force: true });
  const packaged = path.join(resources, 'app');
  await mkdir(packaged, { recursive: true });
  for (const group of ['main', 'preload', 'renderer']) {
    await cp(path.join(app, 'dist', group), path.join(packaged, 'dist', group), { recursive: true });
  }
  const { version } = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));
  await writeFile(
    path.join(packaged, 'package.json'),
    JSON.stringify({
      name: 'superwiki-desktop',
      productName: 'SuperWiki',
      version,
      type: 'module',
      main: 'dist/main/main.mjs'
    })
  );
  await rename(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS/SuperWiki'));
  for (const [key, value] of Object.entries({
    CFBundleExecutable: 'SuperWiki',
    CFBundleName: 'SuperWiki',
    CFBundleDisplayName: 'SuperWiki',
    CFBundleIdentifier: 'org.superwiki.desktop',
    CFBundleShortVersionString: version,
    CFBundleVersion: version
  })) {
    execFileSync('/usr/libexec/PlistBuddy', [
      '-c',
      'Set :' + key + ' ' + value,
      path.join(contents, 'Info.plist')
    ]);
  }
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  const archive = 'SuperWiki-macOS-' + process.arch + '.zip';
  execFileSync('/usr/bin/ditto', [
    '-c',
    '-k',
    '--keepParent',
    '--norsrc',
    bundle,
    path.join(stage, archive)
  ]);
  await rm(path.join(release, 'SuperWiki.app'), { recursive: true, force: true });
  await rename(bundle, path.join(release, 'SuperWiki.app'));
  await rename(path.join(stage, archive), path.join(release, archive));
  console.log(path.join(release, archive));
} finally {
  await rm(stage, { recursive: true, force: true });
}
