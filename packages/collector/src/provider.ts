import { homedir } from 'node:os';
import { join } from 'node:path';
import { locked, readJson, writeJson } from '@superwiki/core';

type Mode = 'codex' | 'api';
interface Profile {
  mode: Mode;
  codexModel: string;
  api?: { baseUrl: string; model: string; key: string };
}
export type CollectorSettingsInput =
  { mode: 'codex'; model: string } | { mode: 'api'; model: string; baseUrl: string; key?: string };

function settingsFile() {
  return join(
    process.env.SUPERWIKI_MEMBER_HOME || join(homedir(), '.superwiki', 'assistants'),
    'collector-model.json',
  );
}
function effectiveProfile(saved: Profile | null): Profile {
  if (saved && saved.mode !== 'codex' && saved.mode !== 'api') throw Error('本机个人经验模型配置无效。');
  const baseUrl = process.env.SUPERWIKI_COLLECTOR_BASE_URL || '';
  const model = process.env.SUPERWIKI_COLLECTOR_MODEL || '';
  const key = process.env.SUPERWIKI_COLLECTOR_API_KEY || '';
  const api = baseUrl || model || key ? { baseUrl, model, key } : undefined;
  return {
    mode: saved?.mode ?? (api ? 'api' : 'codex'),
    codexModel: saved?.codexModel ?? '',
    api: saved?.api ?? api,
  };
}
async function profile() {
  return effectiveProfile(await readJson<Profile>(settingsFile()));
}
function publicSettings(p: Profile) {
  return {
    mode: p.mode,
    codexModel: p.codexModel,
    baseUrl: p.api?.baseUrl ?? '',
    apiModel: p.api?.model ?? '',
    hasKey: !!p.api?.key,
  };
}
export async function collectorSettings() {
  return publicSettings(await profile());
}

function endpoint(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    throw Error('模型服务地址需要 HTTPS（本机测试允许 HTTP）。');
  return url;
}
function modelName(value: string) {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 256)
    throw Error('模型名称无效。');
  return value.trim();
}
export async function saveCollectorSettings(input: CollectorSettingsInput) {
  const file = settingsFile();
  return locked(file + '.lock', async () => {
    const saved = await readJson<Profile>(file);
    const current = effectiveProfile(saved);
    const model = modelName(input.model);
    let next: Profile;
    if (input.mode === 'codex') {
      // Environment credentials remain in the environment when opting into the account.
      next = { mode: 'codex', codexModel: model, api: saved?.api };
    } else if (input.mode === 'api') {
      const baseUrl = endpoint(input.baseUrl).href.replace(/\/+$/, '');
      const previous = current.api;
      const key =
        input.key?.trim() ||
        (previous && URL.parse(previous.baseUrl)?.href.replace(/\/+$/, '') === baseUrl ? previous.key : '');
      if (!model || !key) throw Error('请填写模型名和 API Key。更换服务地址时需重新输入 API Key。');
      next = { mode: 'api', codexModel: current.codexModel, api: { baseUrl, model, key } };
    } else throw Error('不支持的模型来源。');
    await writeJson(file, next);
    return publicSettings(next);
  });
}
export async function collectorProvider() {
  const p = await profile();
  if (p.mode === 'codex') return { mode: 'codex' as const, model: modelName(p.codexModel) };
  if (!p.api?.baseUrl || !p.api.model || !p.api.key)
    throw Error(
      '第三方模型配置不完整，请在项目设置填写服务地址、模型名和 API Key，或切换到 Codex 登录账号。',
    );
  return {
    mode: 'api' as const,
    url: endpoint(p.api.baseUrl),
    model: modelName(p.api.model),
    key: p.api.key,
  };
}
