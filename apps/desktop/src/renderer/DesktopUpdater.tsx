import { useEffect, useState } from 'react';
import type { DesktopUpdateStatus } from '../shared';
import { api, errorText } from './model';
import { Button, Status } from './ui';
import { useWorkbench } from './workbench';

export function DesktopUpdater() {
  const { run, busy } = useWorkbench();
  const [state, setState] = useState<DesktopUpdateStatus | null>(null);
  const [error, setError] = useState('');
  const phase = state?.phase;
  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const update = await api.desktopUpdate();
        if (!mounted) return;
        setState(update);
        if (['checking', 'downloading', 'installing'].includes(update.phase))
          timer = setTimeout(refresh, 500);
      } catch (cause) {
        if (mounted) setError(errorText(cause));
      }
    }
    void refresh();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [phase]);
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
    setError('');
    if (phase === 'manual') {
      run(() => api.revealDesktopUpdate(), false);
      return;
    }
    if (phase === 'ready') {
      run(() => api.installDesktopUpdate());
      return;
    }
    try {
      const download = phase === 'available';
      setState({ ...update, phase: download ? 'downloading' : 'checking' });
      setState(await (download ? api.downloadDesktopUpdate() : api.checkDesktopUpdate()));
    } catch (cause) {
      setError(errorText(cause));
    }
  }
  return (
    <section className="local-setting" aria-label="应用更新">
      <header className="local-setting-header">
        <div className="local-setting-title">
          <h2>应用更新</h2>
          <div className="desktop-update-version" aria-live="polite">
            {state && <span>SuperWiki {state.version}</span>}
            {unavailable && <span>{unavailable.reason}</span>}
            {phase === 'current' && <Status tone="success">已是最新版本</Status>}
            {update?.nextVersion && <span>新版 {update.nextVersion}</span>}
            {!state && !error && <span>正在读取版本…</span>}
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
      {phase === 'manual' && (
        <p className="local-setting-note">
          已下载并校验。退出 SuperWiki，解压 ZIP，用新版应用替换原来的 .app，再重新打开。
        </p>
      )}
      {(error || update?.error) && (
        <p className="local-setting-note error" role="alert">
          {error || update?.error}
        </p>
      )}
    </section>
  );
}
