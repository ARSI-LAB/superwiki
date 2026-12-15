import test from 'node:test';
import assert from 'node:assert/strict';
import { redactExperienceText, safeValue } from '../../packages/collector/dist/privacy.js';

test('经验脱敏保留诊断地址、文件路径和普通链接参数', () => {
  const input = [
    '在 D:/workspace/project 中访问 http://127.0.0.1:9472/health?verbose=1。',
    '测试邮箱 dev@example.com，示例域名 service.internal。',
    '[代码](https://github.com/example/repo/blob/revision/main.ts#L12-L18)',
  ].join('\n');
  assert.equal(redactExperienceText(input), input);
  assert.deepEqual(safeValue({ output: input }), { output: input });
});

test('逐值遮盖凭据并保留周围正文和链接结构，二次检查结果一致', () => {
  const text = [
    'Bearer abcdefghijklmnop+fixture-suffix',
    'PASSWORD="two words" mode=check',
    '在命令中使用 `PASSWORD=fixture-password`。',
    '[状态](http://user:secret@127.0.0.1/health?verbose=1&token=fixture-token#status)',
    'https://example.com/callback#access_token=example-value&scope=read',
    '[IPv6](http://[::1]:9472/health?key=fixture-key&verbose=1)',
    '<https://example.com/health?verbose=1&amp;token=fixture-token>',
  ].join('\n');
  const safe = [
    'Bearer [REDACTED_SECRET]',
    'PASSWORD="[REDACTED_SECRET]" mode=check',
    '在命令中使用 `PASSWORD=[REDACTED_SECRET]`。',
    '[状态](http://127.0.0.1/health?verbose=1&token=%5BREDACTED_SECRET%5D#status)',
    'https://example.com/callback#access_token=%5BREDACTED_SECRET%5D&scope=read',
    '[IPv6](http://[::1]:9472/health?key=%5BREDACTED_SECRET%5D&verbose=1)',
    '<https://example.com/health?verbose=1&amp;token=%5BREDACTED_SECRET%5D>',
  ].join('\n');
  assert.equal(redactExperienceText(text), safe);
  assert.equal(redactExperienceText(safe), safe);
  assert.equal(redactExperienceText('Bearer of good news'), 'Bearer of good news');
  assert.deepEqual(safeValue({ access_token: 'fixture-token' }), { access_token: '[REDACTED_SECRET]' });
});

test('结构化认证字段、链接和数据库连接串脱敏，保留普通业务字段', () => {
  const input = {
    accessToken: 'fixture-access',
    refreshToken: 'fixture-refresh',
    idToken: 'fixture-id',
    clientSecret: 'fixture-client',
    tokenCount: 23,
    pageToken: 'next',
    nested: JSON.stringify({ refreshToken: 'fixture-nested' }),
  };
  const safe = safeValue(input);
  assert.doesNotMatch(JSON.stringify(safe), /fixture-/);
  assert.equal(safe.tokenCount, 23);
  assert.equal(safe.pageToken, 'next');
  assert.deepEqual(safeValue(safe), safe);
  const links = [
    'https://example.org/?accessToken=fixture-access&verbose=1#refreshToken=fixture-refresh',
    'postgresql://alice:fixture-pass@db.test:5432/app?sslmode=require',
    'mongodb://alice:fixture-pass@one.test:27017,two.test:27017/app?accessToken=fixture-query',
    'rediss://:fixture-cache@cache.test:6380/1',
  ].join('\n');
  const text = redactExperienceText(links);
  assert.doesNotMatch(text, /fixture-|alice/);
  assert.match(text, /verbose=1/);
  assert.match(text, /db.test:5432\/app\?sslmode=require/);
  assert.equal(redactExperienceText(text), text);
});
