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
    <section className="environment-diagnostics" aria-label="本机环境">
      <Button kind="link" pending={pending} action={check}>
        {pending ? '正在检查…' : '检查本机环境'}
      </Button>
      {error && <p role="alert">{error}</p>}
      {tools.length > 0 && (
        <dl className="settings-facts" aria-live="polite">
          {tools.map((item) => (
            <div key={item.tool}>
              <dt>
                {item.tool} · {item.tool === 'codex' ? '问答和助手' : '项目接入'}
              </dt>
              <dd>
                <span>
                  {[item.version, item.login, item.detail].filter(Boolean).join(' · ')}
                  {item.path && (
                    <>
                      <br />
                      <code>{item.path}</code>
                    </>
                  )}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
