import { useEffect, useState } from 'react';
import { api, errorText } from './model';
import { Button } from './ui';

// Match the collector's saved-key comparison, including equivalent trailing slashes.
function sameService(left: string, right: string) {
  const endpoint = (value: string) => URL.parse(value)?.href.replace(/\/+$/, '');
  const url = endpoint(left);
  return !!url && url === endpoint(right);
}

export function CollectorModelSettings() {
  const [form, setForm] = useState<Awaited<ReturnType<typeof api.collectorSettings>>>();
  const [secret, setSecret] = useState('');
  const [savedUrl, setSavedUrl] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    api.collectorSettings().then(
      (value) => {
        if (live) {
          setForm(value);
          setSavedUrl(value.baseUrl);
        }
      },
      (err) => {
        if (live) setMessage(errorText(err));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      const value = await api.saveCollectorSettings(
        form.mode === 'codex'
          ? { mode: 'codex', model: form.codexModel }
          : { mode: 'api', baseUrl: form.baseUrl, model: form.apiModel, key: secret },
      );
      setForm(value);
      setSavedUrl(value.baseUrl);
      setSecret('');
      setMessage('已保存，下次调用模型时生效。');
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section aria-labelledby="collector-model-heading" className="settings-members collector-settings">
      <h2 id="collector-model-heading">个人经验模型</h2>
      <p>用于本机所有项目的经验提取和成员收件箱整理，也适用于定时任务。</p>
      {form && (
        <fieldset disabled={saving} onChange={() => setMessage('')}>
          <legend>模型来源</legend>
          <label>
            <input
              type="radio"
              name="collector-provider"
              checked={form.mode === 'codex'}
              onChange={() => {
                setForm({ ...form, mode: 'codex' });
                setSecret('');
              }}
            />
            使用已登录的 Codex 账号
          </label>
          <label>
            <input
              type="radio"
              name="collector-provider"
              checked={form.mode === 'api'}
              onChange={() => setForm({ ...form, mode: 'api' })}
            />
            第三方模型 API
          </label>
          {form.mode === 'codex' ? (
            <div>
              <p>
                通过本机 Codex CLI 使用 ChatGPT 登录账号的额度。首次使用请运行 <code>codex login</code>。
              </p>
              <label>
                Codex 模型（可选）
                <input
                  value={form.codexModel}
                  placeholder="留空使用 Codex 默认模型"
                  onChange={(e) => setForm({ ...form, codexModel: e.target.value })}
                />
              </label>
            </div>
          ) : (
            <div>
              <label>
                Responses 服务地址
                <input
                  type="url"
                  value={form.baseUrl}
                  placeholder="https://example.com/v1"
                  onChange={(e) => {
                    const baseUrl = e.target.value;
                    if (!sameService(form.baseUrl, baseUrl)) setSecret('');
                    setForm({ ...form, baseUrl });
                  }}
                />
              </label>
              <label>
                模型名称
                <input
                  value={form.apiModel}
                  onChange={(e) => setForm({ ...form, apiModel: e.target.value })}
                />
              </label>
              <label>
                API Key
                <input
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  placeholder={
                    form.hasKey && sameService(savedUrl, form.baseUrl)
                      ? '已配置，留空沿用'
                      : '输入此服务的 API Key'
                  }
                  onChange={(e) => setSecret(e.target.value)}
                />
              </label>
              <p>凭据保存在本机用户目录。服务需支持 Responses API 和文件工具调用。</p>
            </div>
          )}
          <Button kind="primary" action={save} pending={saving} pendingLabel="正在保存…">
            保存模型设置
          </Button>
        </fieldset>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
