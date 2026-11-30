import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Delivery, Kind } from './state.js';

export function signed(secret: string, body: Buffer, header: string | undefined) {
  if (!secret || !header || !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  const actual = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(actual, Buffer.from(header.slice(7), 'hex'));
}
export function webhook(
  repo: string,
  secret: string,
  deliver: (kind: Kind, number: number) => void,
  received?: (delivery: Delivery) => Promise<void>,
  review?: { target(): Promise<string | undefined>; trigger(): void },
) {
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
      const incoming = String(payload.repository?.full_name).toLowerCase();
      const wiki = incoming === repo.toLowerCase();
      const code = !!review && incoming === (await review.target())?.toLowerCase();
      if (!wiki && !code) {
        res.writeHead(404).end();
        return;
      }
      const event = req.headers['x-github-event'];
      if (typeof event !== 'string' || !event) {
        res.writeHead(400).end();
        return;
      }
      const id = req.headers['x-github-delivery'];
      const kind = ['pull_request', 'pull_request_review', 'pull_request_review_comment'].includes(event)
        ? 'submission'
        : event === 'issues' || event === 'issue_comment'
          ? payload.issue?.pull_request
            ? 'submission'
            : 'bounty'
          : undefined;
      const n = payload.pull_request?.number ?? payload.issue?.number;
      try {
        await received?.({
          event,
          id: typeof id === 'string' ? id : undefined,
          at: new Date().toISOString(),
        });
      } catch {
        res.writeHead(500).end();
        return;
      }
      const wikiUpdate =
        wiki &&
        event === 'push' &&
        !payload.deleted &&
        typeof payload.repository.default_branch === 'string' &&
        payload.ref === 'refs/heads/' + payload.repository.default_branch;
      const head = payload.pull_request?.head;
      const ownUpdate =
        head?.ref === 'arsi/update-pr-review-skill' &&
        (head.repo?.full_name?.toLowerCase() === incoming ||
          String(payload.pull_request?.body ?? '').includes('<!-- superwiki:review-skill -->'));
      const mergedCode =
        code &&
        event === 'pull_request' &&
        payload.action === 'closed' &&
        payload.pull_request?.merged === true &&
        !ownUpdate;
      if (wikiUpdate || mergedCode) review?.trigger();
      if (wiki && kind && Number.isSafeInteger(n) && n > 0) deliver(kind, n);
      res.writeHead(202).end();
    } catch {
      res.writeHead(400).end();
    }
  });
}
