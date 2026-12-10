import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSessionPath, sessionPathVariants } from '../../packages/collector/dist/session-index.js';

test('Windows 扩展路径可还原并与普通路径相互匹配', () => {
  assert.equal(normalizeSessionPath('\\\\?\\C:\\work\\project'), 'C:\\work\\project');
  assert.equal(normalizeSessionPath('\\\\?\\UNC\\server\\share\\project'), '\\\\server\\share\\project');
  assert.deepEqual(sessionPathVariants('C:\\work\\project'), [
    'C:\\work\\project',
    '\\\\?\\C:\\work\\project',
  ]);
  assert.deepEqual(sessionPathVariants('\\\\server\\share\\project'), [
    '\\\\server\\share\\project',
    '\\\\?\\UNC\\server\\share\\project',
  ]);
});
