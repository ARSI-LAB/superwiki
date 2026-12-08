import { useState } from 'react';
import { api, errorText } from './model';
import { Button, Status } from './ui';
import { useWorkbench } from './workbench';

export function DesktopUpdater({ banner = false }: { banner?: boolean }) {
  const { run, busy, report, desktopUpdate: state } = useWorkbench();
  const [dismissed, setDismissed] = useState('');
  const phase = state?.phase;
  const unavailable = state?.phase === 'unavailable' ? state : null;
  const update = state?.phase === 'unavailable' ? null : state;
  const label = {
    idle: '检查更新',
    checking: '正在检查更新…',
    current: '再次检查更新',
    available: '下载更新',
    downloading: '正在下载 ' + (update?.percent ?? 0) + '%',
    ready: '安装并重启',
    manual: '在 Finder 中显示',
    installing: '正在重启…',
    error: '重试检查更新',
  };
  async function act() {
    if (!update) return;
    if (phase === 'manual') {
      run(() => api.revealDesktopUpdate(), false);
      return;
    }
    if (phase === 'ready') {
      run(() => api.installDesktopUpdate());
      return;
    }
    try {
      const result = await (phase === 'available' ? api.downloadDesktopUpdate() : api.checkDesktopUpdate());
      if (banner && result.error) report(result.error);
    } catch (cause) {
      report(errorText(cause));
    }
  }
  const macInstructions = '退出 SuperWiki，解压 ZIP，用新版 SuperWiki.app 替换原应用，再重新打开。';
  if (banner) {
    const key = update?.nextVersion + '/' + phase;
    if (!update || dismissed === key || !(phase === 'ready' || phase === 'manual' || phase === 'available'))
      return null;
    return (
      <section className="update-banner" aria-label="新版提示">
        <strong role="status">
          SuperWiki {update.nextVersion} {phase === 'available' ? '可供下载' : '已下载，可以安装'}
        </strong>
        {phase === 'manual' && <p>{macInstructions}</p>}
        <div className="actions">
          <Button kind="primary" disabled={busy} action={act}>
            {label[update.phase]}
          </Button>
          <Button kind="link" action={() => setDismissed(key)}>
            稍后
          </Button>
        </div>
      </section>
    );
  }
  return (
    <section className="local-setting desktop-update" aria-label="应用更新">
      <header className="local-setting-header">
        <div className="local-setting-title">
          <h2>应用更新</h2>
          <div className="desktop-update-version" aria-live="polite">
            {state && <span>SuperWiki {state.version}</span>}
            {unavailable && <span>{unavailable.reason}</span>}
            {phase === 'current' && <Status tone="success">已是最新版本</Status>}
            {update?.nextVersion && <span>新版 {update.nextVersion}</span>}
            {!state && <span>正在读取版本…</span>}
          </div>
        </div>
        {unavailable && (
          <Button icon="external" action={() => run(() => api.open(unavailable.releasesUrl), false)}>
            查看发行版
          </Button>
        )}
        {update && (
          <Button
            disabled={busy}
            pending={['checking', 'downloading', 'installing'].includes(update.phase)}
            action={act}
          >
            {label[update.phase]}
          </Button>
        )}
      </header>
      {phase === 'downloading' && update?.percent !== undefined && (
        <progress className="download-progress" aria-label="更新下载进度" value={update.percent} max={100} />
      )}
      {phase === 'manual' && <p className="local-setting-note">已下载并校验。{macInstructions}</p>}
      {update?.error && (
        <p className="local-setting-note error" role="alert">
          {update.error}
        </p>
      )}
    </section>
  );
}
