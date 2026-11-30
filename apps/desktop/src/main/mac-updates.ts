import { app, net, session, shell, type DownloadItem } from 'electron';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { gt, parse } from 'semver';
import type { DesktopUpdate } from '../shared.js';

declare const SUPERWIKI_RELEASE_REPO: string;
type MacAsset = { name: string; digest: string | null; size: number };
type Release = { tag_name: string; draft: boolean; prerelease: boolean; assets: MacAsset[] };
type Update = { version: string; url: string; asset: MacAsset };

async function findUpdate(version: string): Promise<Update | undefined> {
  const current = parse(version);
  if (!current) throw Error('当前应用的版本号无效。');
  let newest: Update | undefined;
  for (let page = 1; ; page++) {
    const response = await net.fetch(
      `https://api.github.com/repos/${SUPERWIKI_RELEASE_REPO}/releases?per_page=100&page=${page}`,
      { cache: 'no-store', signal: AbortSignal.timeout(30_000) },
    );
    if (!response.ok) throw Error(`无法读取 GitHub 发行版（HTTP ${response.status}），请稍后重试。`);
    const releases: Release[] = await response.json();
    for (const release of releases) {
      const next = parse(release.tag_name);
      if (
        release.draft ||
        !next ||
        next.prerelease[0] !== current.prerelease[0] ||
        (release.prerelease && !current.prerelease.length) ||
        !gt(next, newest?.version ?? current)
      )
        continue;
      const name = `SuperWiki-${next.version}-${process.arch}-mac.zip`;
      const asset = release.assets.find((item) => item.name === name);
      if (asset)
        newest = {
          version: next.version,
          asset,
          url: `https://github.com/${SUPERWIKI_RELEASE_REPO}/releases/download/${encodeURIComponent(release.tag_name)}/${name}`,
        };
    }
    if (!response.headers.get('link')?.includes('rel="next"')) return newest;
  }
}

async function downloadZip(update: Update, progress: (percent: number) => void) {
  const downloads = session.fromPartition('superwiki-mac-download');
  const destination = await new Promise<string | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      downloads.off('will-download', begin);
      reject(Error('连接下载服务器超时，请重试。'));
    }, 60_000);
    function begin(event: Electron.Event, item: DownloadItem) {
      if (item.getURLChain()[0] !== update.url) {
        event.preventDefault();
        return;
      }
      downloads.off('will-download', begin);
      clearTimeout(timer);
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), update.asset.name) });
      item.on('updated', () =>
        progress(Math.min(100, Math.round((100 * item.getReceivedBytes()) / update.asset.size))),
      );
      item.once('done', (_event, result) => {
        if (result === 'cancelled') resolve(null);
        else if (result !== 'completed' || item.getReceivedBytes() !== update.asset.size)
          reject(Error('下载不完整，请重新下载 Mac 安装包。'));
        else resolve(item.getSavePath());
      });
    }
    downloads.on('will-download', begin);
    downloads.downloadURL(update.url);
  });
  if (destination) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(destination)) hash.update(chunk);
    if ('sha256:' + hash.digest('hex') !== update.asset.digest) throw Error('下载文件校验失败，请重新下载。');
  }
  return destination;
}

let state: DesktopUpdate = { version: app.getVersion(), phase: 'idle' };
let pending: Update | undefined;
let savedFile: string | null = null;
function fail(error: unknown) {
  state = {
    version: state.version,
    phase: 'error',
    error: error instanceof Error ? error.message : String(error),
  };
}
export const macUpdates = {
  status: () => (app.isPackaged ? state : null),
  async check() {
    if (!app.isPackaged || !['idle', 'current', 'error'].includes(state.phase)) return state;
    state = { version: state.version, phase: 'checking' };
    try {
      pending = await findUpdate(state.version);
      if (pending && !/^sha256:[0-9a-f]{64}$/.test(pending.asset.digest ?? ''))
        throw Error('GitHub 安装包缺少 SHA-256 校验值。');
      state = pending
        ? { ...state, phase: 'available', nextVersion: pending.version }
        : { ...state, phase: 'current' };
    } catch (error) {
      fail(error);
    }
    return state;
  },
  async download() {
    if (!pending || state.phase !== 'available') return state;
    state = { ...state, phase: 'downloading', percent: 0 };
    try {
      savedFile = await downloadZip(pending, (percent) => {
        state = { ...state, percent };
      });
      state = { ...state, phase: savedFile ? 'manual' : 'available' };
    } catch (error) {
      fail(error);
    }
    return state;
  },
  reveal() {
    if (state.phase === 'manual' && savedFile) shell.showItemInFolder(savedFile);
  },
};
