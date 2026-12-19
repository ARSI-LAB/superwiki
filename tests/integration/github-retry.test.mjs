import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { github } from '../../packages/core/dist/adapters.js';
import { installGh } from './fixtures/install-gh.mjs';

test('GitHub 列表瞬断只重试一次，写入和权限错误不重试', async (t) => {
  const bin = await mkdtemp(path.join(tmpdir(), 'superwiki-gh-retry-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await installGh(
    bin,
    `
    import { appendFileSync, existsSync } from 'node:fs';
    const first = !existsSync(process.env.CALLS);
    appendFileSync(process.env.CALLS, 'x');
    if (first || process.env.ALWAYS_FAIL) {
      console.error(process.env.FAILURE);
      process.exit(1);
    }
    console.log('[]');
  `,
  );
  const list = ['api', '--paginate', '--slurp', 'repos/example/wiki/pulls?state=open'];
  for (const [key, args, failure, expected] of [
    ['recover', list, 'Get: EOF', 2],
    ['offline', list, 'TLS handshake timeout', 2],
    ['auth', list, 'HTTP 403', 1],
    ['post', ['api', '--method', 'POST', 'repos/example/wiki/issues'], 'Post: EOF', 1],
    ['implicit', ['api', 'repos/example/wiki/issues', '-f', 'title=test'], 'Post: EOF', 1],
  ]) {
    const calls = path.join(bin, key);
    const request = github('example/wiki', args, {
      env: {
        PATH: bin + path.delimiter + process.env.PATH,
        CALLS: calls,
        FAILURE: failure,
        ALWAYS_FAIL: key === 'recover' ? '' : '1',
      },
    });
    if (key === 'recover') assert.equal(await request, '[]');
    else await assert.rejects(request, new RegExp(failure));
    assert.equal((await readFile(calls, 'utf8')).length, expected);
  }
});
