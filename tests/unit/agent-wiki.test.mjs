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
  const [hit] = (await tools.search_wiki.call({ query: '发布 排空队列', offset: '0' })).matches;
  assert.equal(hit.path, 'recovery.md');
  assert.ok(hit.readOffset > 0);
  assert.equal(checked.size, 0);
  const focused = await tools.read_wiki.call({ path: hit.path, offset: String(hit.readOffset) });
  assert.match(focused.text, /上线前排空队列/);
  assert.equal(focused.nextOffset, null);
  const first = await tools.read_wiki.call({ path: 'recovery.md', offset: '0' });
  const last = await tools.read_wiki.call({ path: 'recovery.md', offset: String(first.nextOffset) });
  assert.match(last.text, /排空队列/);
  assert.match(checked.get('recovery.md').url, /blob\/a{40}\/storefront\/recovery.md/);
  await assert.rejects(tools.read_wiki.call({ path: '../outside', offset: '0' }));
});

test('Wiki 阅读分页保留完整字符，空读取不能作为引用', async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), 'superwiki-agent-wiki-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const body = '甲'.repeat(15999) + '𠮷上线';
  const checked = new Map();
  const tools = wikiTools(
    { projectDir, repo: 'demo/wiki', projectId: 'storefront' },
    async () => ({
      snapshot: { repo: 'demo/wiki', projectId: 'storefront', commit: 'a'.repeat(40), stale: false },
      entries: [
        { path: 'long.md', title: '长文', body },
        { path: 'empty.md', title: '空文档', body: '' },
      ],
    }),
    checked,
  );
  const read = (path, offset) => tools.read_wiki.call({ path, offset: String(offset) });
  await assert.rejects(read('long.md', body.length), /读取位置无效/);
  await assert.rejects(read('long.md', 16000), /读取位置无效/);
  await assert.rejects(read('empty.md', 1), /读取位置无效/);
  const empty = await read('empty.md', 0);
  assert.equal(empty.text, '');
  assert.equal(empty.nextOffset, null);
  assert.equal(checked.size, 0);
  const first = await read('long.md', 0);
  assert.equal(first.nextOffset, 15999);
  const last = await read('long.md', first.nextOffset);
  assert.equal(last.text, '𠮷上线');
  assert.equal(last.nextOffset, null);
  assert.equal(first.text + last.text, body);
  assert.deepEqual([...checked.keys()], ['long.md']);
});
