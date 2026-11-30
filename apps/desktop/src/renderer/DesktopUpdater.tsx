import { useEffect, useState } from 'react';
import type { DesktopUpdate } from '../shared';
import { api, errorText } from './model';
import { Button } from './ui';
import { useWorkbench } from './workbench';

export function DesktopUpdater() {
  const { run, busy } = useWorkbench();
  const [state, setState] = useState<DesktopUpdate | null>(null);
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
        if (update && ['checking', 'downloading', 'installing'].includes(update.phase))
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
  if (!state) return error ? <p role="alert">{error}</p> : null;
  const { nextVersion } = state;
  const label = {
    idle: '检查更新',
    checking: '正在检查更新…',
    current: '再次检查更新',
    available: '下载更新',
    downloading: '正在下载 ' + (state.percent ?? 0) + '%',
    ready: '安装并重启',
    manual: '在 Finder 中显示',
    installing: '正在重启…',
    error: '重试检查更新',
  }[state.phase];
  async function act() {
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
      setState({ ...state!, phase: download ? 'downloading' : 'checking' });
      setState(await (download ? api.downloadDesktopUpdate() : api.checkDesktopUpdate()));
    } catch (cause) {
      setError(errorText(cause));
    }
  }
  return (
    <section aria-label="桌面更新">
      <span aria-live="polite">
        SuperWiki {state.version}
        {phase === 'current' ? ' · 已是最新版本' : nextVersion ? ' → ' + nextVersion : ''}
      </span>{' '}
      <Button
        kind="link"
        disabled={busy}
        pending={['checking', 'downloading', 'installing'].includes(state.phase)}
        action={act}
      >
        {label}
      </Button>
      {phase === 'downloading' && state.percent !== undefined && (
        <progress className="download-progress" aria-label="更新下载进度" value={state.percent} max={100} />
      )}
      {phase === 'manual' && (
        <p>已下载并校验。退出 SuperWiki，解压 ZIP，用新版应用替换原来的 .app，再重新打开。</p>
      )}
      {(error || state.error) && <p role="alert">{error || state.error}</p>}
    </section>
  );
}
