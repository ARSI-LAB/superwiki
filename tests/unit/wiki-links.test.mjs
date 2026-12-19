import assert from 'node:assert/strict';
import test from 'node:test';
import {
  knowledgeMatch,
  knowledgeSource,
  searchKnowledge,
  wikiCitation,
} from '../../packages/core/src/wiki-links.ts';

test('中文问句和技术标识能命中正文，缺少关键词或仅有零散单字时不召回', () => {
  const article = { path: 'workflow/build.md', title: '排查 CI 缓存未命中', body: '别名 Cache_Miss。' };
  const entries = [
    { path: 'index.md', title: '排查 CI', body: '暂缓处理，保存记录，未找到命中条目。' },
    { path: 'cache.md', title: '缓存未命中', body: '检查容量。' },
    article,
  ];
  for (const query of ['CI缓存未命中怎么排查？', '排查、CI，缓存未命中', 'cache-miss', 'cache_miss'])
    assert.deepEqual(searchKnowledge(entries, query), [article]);
  assert.deepEqual(searchKnowledge(entries, '如何排查 CI 缓存未命中 403？'), []);
  assert.deepEqual(searchKnowledge(entries, '如何？'), []);
  assert.equal(searchKnowledge(entries, '   '), entries);
});

test('多词标题优先于首页提及，精确标题和路径仍然可查', () => {
  const index = { path: 'PROJECT.md', title: '首页', body: '# 首页\n采样中断 参考下文。' };
  const guide = { path: 'workflow/recover.md', title: '中断采样的恢复流程', body: '核对运行标识。' };
  const exact = { path: 'rule/check.md', title: '采样中断', body: '校验各分块。' };
  const entries = [index, guide, exact];
  assert.deepEqual(searchKnowledge(entries, '采样 中断'), [guide, exact, index]);
  assert.deepEqual(searchKnowledge(entries, '采样中断'), [exact, index]);
  assert.deepEqual(searchKnowledge(entries, '中断采样如何恢复？'), [guide]);
  const coast = { title: '站点笔记', path: '海岸.md', body: '潮位观测记录。\n[对照](内陆.md#河谷)' };
  assert.deepEqual(searchKnowledge([coast], '河谷观测记录'), []);
  assert.deepEqual(searchKnowledge(entries, 'workflow/recover.md'), [guide]);
  assert.deepEqual(
    searchKnowledge([index, { ...guide, body: '# 采样中断' }], '# 采样中断').map((hit) => hit.path),
    [guide.path],
  );
  assert.deepEqual(
    searchKnowledge([{ ...guide, path: 'workflow/recover_id.md' }], 'workflow/recover-id.md'),
    [],
  );
});

test('固定版本链接可还原原始路径，仅接受同团队的具体 Git 修订', () => {
  const entry = { title: '工程记录', path: '团队/记录 #1%.md' };
  for (const length of [40, 64]) {
    const snapshot = { repo: 'Team/Wiki', projectId: 'storefront', commit: 'a'.repeat(length) };
    const source = knowledgeSource(snapshot, entry);
    assert.deepEqual(source, {
      ...entry,
      url:
        'https://github.com/Team/Wiki/blob/' +
        snapshot.commit +
        '/storefront/%E5%9B%A2%E9%98%9F/%E8%AE%B0%E5%BD%95%20%231%25.md',
    });
    assert.deepEqual(wikiCitation(source.url, 'team/wiki', 'storefront'), {
      commit: snapshot.commit,
      path: entry.path,
      url: source.url,
    });
    assert.equal(wikiCitation(source.url, 'Other/Wiki', 'storefront'), null);
    assert.equal(
      wikiCitation(source.url.replace(snapshot.commit, 'main'), snapshot.repo, 'storefront'),
      null,
    );
    assert.equal(wikiCitation(source.url + '%', snapshot.repo, 'storefront'), null);
  }
});

test('搜索摘要标出实际匹配范围，精确短语优先，技术名别名与多词定位一致', () => {
  const body = 'CI 记录中的 Cache_Miss，参考 CI 记录。';
  for (const [term, expected] of [
    ['ci 记录', 'CI 记录'],
    ['cache-miss', 'Cache_Miss'],
    ['ci 如何查 cache_miss？', 'Cache_Miss'],
    ['CI 记录中的', 'CI 记录中的'],
  ]) {
    const match = knowledgeMatch(body, term);
    assert.equal(body.slice(match.start, match.end), expected);
  }
  assert.equal(knowledgeMatch(body, '文件路径'), null);
  assert.equal(knowledgeMatch(body, '  '), null);
});
