import { readJson, storeJson } from './state.js';

export type Mode = 'poll' | 'webhook';
export interface Config {
  mode: Mode;
  port: number;
  publicUrl: string;
  secret: string;
}
export type PublicConfig = Omit<Config, 'secret'> & { hasSecret: boolean };

export async function readConfig(file: string): Promise<Config> {
  return (
    (await readJson<Config>(file)) ?? {
      mode: process.env.SUPERWIKI_WEBHOOK_PORT ? 'webhook' : 'poll',
      port: Number(process.env.SUPERWIKI_WEBHOOK_PORT ?? 8787),
      publicUrl: '',
      secret: process.env.SUPERWIKI_WEBHOOK_SECRET ?? '',
    }
  );
}

export function publicConfig({ mode, port, publicUrl, secret }: Config): PublicConfig {
  return { mode, port, publicUrl, hasSecret: Boolean(secret) };
}

export function validateWebhook(config: Config) {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw Error('监听端口须为 1 到 65535 的整数');
  if (!config.secret.trim()) throw Error('请填写 GitHub Webhook 签名密钥');
  if (config.publicUrl) {
    const url = URL.parse(config.publicUrl);
    if (url?.protocol !== 'https:' || url.username || url.password || url.hash)
      throw Error('请填写有效的公网 HTTPS 回调地址');
  }
}

export async function saveConfig(file: string, input: Config) {
  const current = await readConfig(file);
  if (input.mode !== 'poll' && input.mode !== 'webhook') throw Error('触发方式无效');
  const config =
    input.mode === 'poll'
      ? { ...current, mode: input.mode }
      : {
          mode: input.mode,
          port: input.port,
          publicUrl: input.publicUrl.trim(),
          secret: input.secret || current.secret,
        };
  if (config.mode === 'webhook') validateWebhook(config);
  await storeJson(file, config);
}
