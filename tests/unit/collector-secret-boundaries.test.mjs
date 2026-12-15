import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactExperienceText } from '../../packages/collector/dist/privacy.js';

test('凭据值含链接或多个 Cookie 时整段遮盖，保留相邻诊断地址和普通请求头', () => {
  const input = [
    'Cookie: first=fixture-first; second=fixture-second',
    '< Set-Cookie: session=fixture-set; Path=/',
    '[DEBUG] Cookie: id=fixture-a; sid=fixture-b',
    '- Cookie: id=fixture-c; sid=fixture-d',
    'X-Trace: keep-this-line',
    'cmd --token https://example.test/fixture-token?part=fixture-tail --mode check',
    'API_KEY="https://example.test/fixture-url"',
    'curl -H "Cookie: id=fixture-value; ticket=https://example.test/fixture-ticket" https://example.test/health',
    'curl --cookie "id=fixture-id; ticket=https://example.test/fixture-cookie" https://example.test/ready',
    '-----BEGIN PRIVATE KEY-----',
    'https://example.test/fixture-block',
    'fixture-key',
    '-----END PRIVATE KEY-----',
    'Cookie: metadata=-----BEGIN PRIVATE KEY-----',
    'fixture-payload',
    '-----END PRIVATE KEY-----',
  ].join('\n');
  const safe = redactExperienceText(input);
  assert.equal(redactExperienceText(safe), safe);
  for (const result of [safe, redact(input), redact(input, { keepCredentialNames: true })]) {
    assert.doesNotMatch(result, /fixture-/);
    assert.match(result, /X-Trace: keep-this-line/);
    assert.match(result, /--mode check/);
    assert.ok(result.includes('https://example.test/health'));
    assert.ok(result.includes('https://example.test/ready'));
  }
});

test('已遮盖的 Cookie 和认证头可直接通过经验分享的二次检查', () => {
  const input = [
    'Cookie: [redacted]',
    'Set-Cookie: [REDACTED_SECRET]',
    'curl -H "Cookie: [redacted]" -H "Authorization: [redacted]" https://example.test/health',
  ].join('\n');
  assert.equal(redactExperienceText(input), input);
});

test('链接凭据遮盖完整参数，保留紧邻的命令和管道', () => {
  const input = [
    'cmd --token=https://example.test/fixture-a?x=1&y=fixture-b&&echo ok',
    'TOKEN=https://example.test/fixture-c;check',
    'cmd --token https://example.test/fixture-d|jq .',
    'cmd --token "https://example.test/fixture-e\\" fixture-f" --verbose',
  ].join('\n');
  for (const result of [
    redactExperienceText(input),
    redact(input),
    redact(input, { keepCredentialNames: true }),
  ]) {
    assert.doesNotMatch(result, /fixture-/);
    assert.match(result, /&&echo ok\n/);
    assert.match(result, /;check\n/);
    assert.match(result, /\|jq \.\n/);
    assert.ok(result.endsWith(' --verbose'));
  }
});
