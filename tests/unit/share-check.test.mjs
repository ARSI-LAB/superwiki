import assert from 'node:assert/strict';
import test from 'node:test';
import { checkShare, submissionFields } from '../../packages/curator/dist/share-check.js';

test('分享检查只读取本次发布字段，按字段定位并隐藏原始内容', async () => {
  const fields = submissionFields({
    repo: 'example/private-wiki',
    pr: { title: '恢复验收', body: '合成演练结论', login: 'test-login' },
    body: '预览拼接内容',
    changes: [
      { path: 'demo/members/member/test.md', before: '上一个版本', localBefore: '本地内容', after: '新正文' },
      { path: 'demo/members/member/old.md', after: null, reason: '本地理由' },
    ],
  });
  assert.deepEqual(
    await checkShare(fields, async (prompt) => {
      for (const excluded of [
        'private-wiki',
        'test-login',
        '预览拼接内容',
        '上一个版本',
        '本地内容',
        '本地理由',
      ])
        assert.ok(!prompt.includes(excluded));
      assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), [
        { field: 0, text: '恢复验收' },
        { field: 1, text: '合成演练结论' },
        { field: 2, text: 'demo/members/member/test.md' },
        { field: 3, text: '新正文' },
        { field: 4, text: 'demo/members/member/old.md' },
      ]);
      return { findings: [{ field: 3, category: 'confidential' }] };
    }),
    ['文件 1 正文：包含非公开客户或业务数据'],
  );
});

test('可识别的凭据和不可读附件在送给模型前保留草稿', async () => {
  const result = await checkShare(
    [{ field: 'PR 说明', text: 'ghp_' + 'syntheticExample'.repeat(2) }, { field: '文件 1 正文' }],
    () => assert.fail('不应把凭据传给模型'),
  );
  assert.deepEqual(result, ['PR 说明：包含凭据', '文件 1 正文：附件无法自动检查']);
});

test('无发现允许分享，未知字段或自由文本结果要求重试', async () => {
  const fields = [{ field: 'PR 说明', text: '已复验 report=CEDAR-REPORT-OK' }];
  assert.deepEqual(await checkShare(fields, async () => ({ findings: [] })), []);
  await assert.rejects(
    checkShare(fields, async () => ({ findings: [{ field: 10, category: 'credential' }] })),
    /字段/,
  );
  await assert.rejects(
    checkShare(fields, async () => ({ findings: [{ field: 0, category: 'secret value' }] })),
    /分类/,
  );
});
