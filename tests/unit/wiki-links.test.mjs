import assert from 'node:assert/strict';
import test from 'node:test';
import { knowledgeSource, wikiCitation } from '../../packages/core/src/wiki-links.ts';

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
