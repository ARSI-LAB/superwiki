import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Kind } from './state.js';

export function signed(secret: string, body: Buffer, header: string | undefined) {
  if (!secret || !header || !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  const actual = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(actual, Buffer.from(header.slice(7), 'hex'));
}
export function webhook(repo: string, secret: string, deliver: (kind: Kind, number: number) => void) {
  if (!secret) throw new Error('Webhook 必须配置签名密钥');
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/github') {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      if (!signed(secret, raw, String(req.headers['x-hub-signature-256'] ?? ''))) {
        res.writeHead(401).end();
        return;
      }
      const payload = JSON.parse(raw.toString());
      if (String(payload.repository?.full_name).toLowerCase() !== repo.toLowerCase()) {
        res.writeHead(404).end();
        return;
      }
      const event = req.headers['x-github-event'];
      const kind =
        event === 'pull_request'
          ? 'submission'
          : event === 'issues' || event === 'issue_comment'
            ? payload.issue?.pull_request
              ? 'submission'
              : 'bounty'
            : undefined;
      const n = payload.pull_request?.number ?? payload.issue?.number;
      if (kind && Number.isSafeInteger(n) && n > 0) deliver(kind, n);
      res.writeHead(202).end();
    } catch {
      res.writeHead(400).end();
    }
  });
}
