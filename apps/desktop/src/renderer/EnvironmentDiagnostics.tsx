import { useState } from 'react';
import type { ToolDiagnostic } from '../shared';
import { api, errorText } from './model';
import { Button } from './ui';

export function EnvironmentDiagnostics() {
  const [tools, setTools] = useState<ToolDiagnostic[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function check() {
    setPending(true);
    setError('');
    try {
      setTools(await api.diagnostics());
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="environment-diagnostics local-setting" aria-label="本机环境">
      <header className="local-setting-header">
        <h2>本机环境</h2>
        <Button icon="refresh" pending={pending} action={check}>
          {pending ? '正在检查…' : '检查本机环境'}
        </Button>
      </header>
      {error && (
        <p className="local-setting-note error" role="alert">
          {error}
        </p>
      )}
      {tools.length > 0 && (
        <dl className="environment-tools" aria-live="polite">
          {tools.map((item) => (
            <div key={item.tool}>
              <dt>
                <strong>{item.tool}</strong>
                <span>{item.tool === 'codex' ? '问答和助手' : '项目接入'}</span>
              </dt>
              <dd>
                {(item.version || item.login) && (
                  <span>{[item.version, item.login].filter(Boolean).join(' · ')}</span>
                )}
                {item.detail && <span className="environment-tool-detail">{item.detail}</span>}
                {item.path && <code>{item.path}</code>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
