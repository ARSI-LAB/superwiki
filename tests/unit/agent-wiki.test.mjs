import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wikiTools } from '../../packages/curator/dist/project-tools.js';

test('Agent 可以翻页搜索、改变用词并补读任意固定版本页面', async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), 'superwiki-agent-wiki-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const doc = (path, body) => ({ path, title: path, body });
  const entries = Array.from({ length: 62 }, (_, i) => doc(i + '.md', '发布经验'));
  entries.push(doc('recovery.md', '撤回发布。' + '甲'.repeat(16000) + '上线前排空队列。'));
  const checked = new Map();
  const tools = wikiTools(
    { projectDir, repo: 'demo/wiki', projectId: 'storefront' },
    async () => ({
      snapshot: { repo: 'demo/wiki', projectId: 'storefront', commit: 'a'.repeat(40), stale: false },
      entries,
    }),
    checked,
  );
  assert.equal((await tools.search_wiki.call({ query: '发布', offset: '0' })).nextOffset, 50);
  assert.equal(
    (await tools.search_wiki.call({ query: '发布', offset: '50' })).matches.at(-1).path,
    'recovery.md',
  );
  assert.equal(
    (await tools.search_wiki.call({ query: '发布 排空队列', offset: '0' })).matches[0].path,
    'recovery.md',
  );
  assert.equal(checked.size, 0);
  const first = await tools.read_wiki.call({ path: 'recovery.md', offset: '0' });
  const last = await tools.read_wiki.call({ path: 'recovery.md', offset: String(first.nextOffset) });
  assert.match(last.text, /排空队列/);
  assert.match(checked.get('recovery.md').url, /blob\/a{40}\/storefront\/recovery.md/);
  await assert.rejects(tools.read_wiki.call({ path: '../outside', offset: '0' }));
});

test('检视回放可补读路由外的候选 Skill 主题', async () => {
  const { selectReviewInput } =
    await import('../../assets/review-skill/src/evaluator-plugin/review-input.mjs');
  const { reviewProtocol } = await import('../../assets/review-skill/src/review-layout.mjs');
  const entry = '# 团队检视';
  const topic = 'references/storage.md';
  const docs = new Map([
    ['SKILL.md', entry],
    [topic, '### checkpoint'],
  ]);
  const input = {
    protocol: reviewProtocol,
    context: {
      incumbentIndex: entry,
      documents: { 'AGENTS.md': '项目约定' },
      routes: [{ paths: ['storage/'], topics: ['storage'], documents: [] }],
    },
  };
  const review = selectReviewInput(input, docs, ['api/client.ts']);
  assert.equal(review.routed.has(topic), false);
  assert.equal(review.mount.get(topic), '### checkpoint');
});
