import { parseCuratorReceipt } from '@superwiki/core';
import type { BountyDecision } from './agent.js';
import type { Comment } from './github.js';

export function discussion(comments: Comment[], isReceipt: (c: Comment) => boolean) {
  const selected: Array<{ author: string; body: string; curator: boolean }> = [];
  let remaining = 72_000,
    shortened = 0;
  for (const comment of [...comments].reverse()) {
    if (remaining < 100 || selected.length >= 100) break;
    const curator = isReceipt(comment);
    let body = (curator ? parseCuratorReceipt(comment.body)?.summary : undefined) ?? comment.body.trim();
    const limit = Math.min(remaining, 16000);
    if (body.length > limit) {
      const part = Math.floor((limit - 32) / 2);
      body = body.slice(0, part) + '\n［中段已省略］\n' + body.slice(-part);
      shortened++;
    }
    remaining -= body.length;
    selected.push({ author: comment.user.login, body, curator });
  }
  return {
    comments: selected.reverse(),
    omittedComments: comments.length - selected.length,
    shortenedComments: shortened,
  };
}

export function checkBountyDecision(
  decision: BountyDecision,
  allowed: string[],
  pages: Record<string, string>,
  baseURL: string,
  related: { number: number; url: string }[],
): BountyDecision {
  function maintain(reply: string): BountyDecision {
    return { action: 'maintainer', assignee: '', reply };
  }
  if (decision.action === 'assigned') {
    const name = decision.assignee.toLowerCase();
    const member = Object.entries(pages).some(
      ([path, content]) =>
        path.startsWith('wiki/members/') &&
        (path + ' ' + content)
          .toLowerCase()
          .match(/[a-z\d-]+/g)
          ?.includes(name),
    );
    if (!member || !allowed.some((x) => x.toLowerCase() === name))
      return maintain('成员目录和当前仓库的可分派账号中没有可核对的匹配项，请维护者确认负责范围。');
  }
  if (decision.action === 'answered') {
    const source = Object.keys(pages).find(
      (path) =>
        decision.reply.includes(path) ||
        decision.reply.includes(path.split('/').map(encodeURIComponent).join('/')),
    );
    if (!source) return maintain('当前答复尚未关联可核验的正式 Wiki 条目，请维护者核对来源。');
    const url = baseURL + source.split('/').map(encodeURIComponent).join('/');
    if (!decision.reply.includes(url))
      return { ...decision, reply: decision.reply + '\n\n正式知识来源：' + url };
  }
  if (decision.action === 'related') {
    const numbers = new Set([...decision.reply.matchAll(/#(\d+)\b/g)].map((match) => Number(match[1])));
    if (!related.some((issue) => numbers.has(issue.number) || decision.reply.includes(issue.url)))
      return maintain('当前答复尚未对应到仓库中可核验的相关 Bounty，请维护者核对。');
  }
  return decision;
}
