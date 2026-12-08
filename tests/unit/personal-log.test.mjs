import test from 'node:test';
import assert from 'node:assert/strict';
import { managerLog } from '../../packages/collector/dist/personal-log.js';
import { redact } from '../../packages/collector/dist/privacy.js';

const host = 'C:\\Users\\q12345678\\Temp\\team [1]\\workspace';
const wsl = '/mnt/c/Users/q12345678/Temp/team [1]/workspace';
const secret = 'opaque-fixture-provider-value';
const log = managerLog(host, wsl, secret);
const file = 'inbox/solver-defaults.md';

test('补丁事件保留动作，并将 Windows、WSL 和相对路径显示为同一工作区文件', () => {
  for (const path of [wsl + '/' + file, host.toUpperCase() + '\\inbox\\solver-defaults.md', './' + file])
    assert.equal(log.file({ kind: 'update', path }), 'update ' + file);
  for (const kind of ['add', 'delete'])
    assert.equal(log.file({ kind, path: 'conflicts/待决.md' }), kind + ' conflicts/待决.md');
  for (const path of [
    wsl + '-other/' + file,
    wsl + '/../other/secret.md',
    '../other/secret.md',
    '/srv/other/note.md',
  ])
    assert.equal(log.file({ kind: 'update', path }), 'update [redacted]');
  assert.equal(log.file({ kind: 'update', path: 'inbox/' + secret + '.md' }), 'update inbox/[redacted].md');
});

test('命令在遮盖用户或目录前识别工作区，工作区外的本机路径整段遮盖', () => {
  const { command } = log;
  assert.equal(command('cat ' + file), 'cat ' + file);
  assert.equal(command('cat "' + wsl + '/' + file + '"'), 'cat "' + file + '"');
  assert.equal(
    command("Get-Content '" + host + "\\inbox\\solver-defaults.md'"),
    "Get-Content '" + file + "'",
  );
  assert.equal(
    command('/bin/bash -lc \'cd "' + wsl + '" && ls -la && cat ' + file + "'"),
    '/bin/bash -lc \'cd "." && ls -la && cat ' + file + "'",
  );
  const external = '/mnt/c/Users/q12345678/private [notes]/leave no suffix.txt';
  assert.equal(command('cat "' + external + '" && echo done'), 'cat "[redacted]" && echo done');
  assert.equal(
    command('cat /mnt/c/Users/q12345678/private/leave-no-suffix; echo done'),
    'cat [redacted]; echo done',
  );
  assert.equal(command('cat "' + wsl + '-other/private.md"'), 'cat "[redacted]"');
  assert.equal(
    command('cat ' + wsl.replaceAll(' ', '\\ ') + '/inbox/old\\ notes.md'),
    'cat inbox/old\\ notes.md',
  );
});

test('操作日志保留凭据参数名、分隔符和其余参数，并遮盖实际服务密钥', () => {
  const { command } = log;
  assert.equal(
    command('example-client --token=TEST_VALUE --mode=check'),
    'example-client --token=[redacted] --mode=check',
  );
  assert.equal(command('client password=TEST_VALUE --mode=check'), 'client password=[redacted] --mode=check');
  assert.equal(
    command('client --api-key "two words" --mode=check'),
    'client --api-key "[redacted]" --mode=check',
  );
  assert.equal(
    command("/bin/bash -lc 'client --token=TEST_VALUE'"),
    "/bin/bash -lc 'client --token=[redacted]'",
  );
  assert.equal(command('client ' + secret + ' --mode=check'), 'client [redacted] --mode=check');
  assert.equal(
    command('client --data \'{"token":"fixture-only","mode":"check"}\''),
    'client --data \'{"token":"[redacted]","mode":"check"}\'',
  );
  assert.equal(
    command('client --access-token abc,def --mode=check'),
    'client --access-token [redacted] --mode=check',
  );
  assert.equal(command('TOKEN=one,two client --mode=check'), 'TOKEN=[redacted] client --mode=check');
  assert.equal(
    command("client -H 'Cookie: token=first; session=second' --mode=check"),
    "client -H 'Cookie: [redacted]' --mode=check",
  );
  assert.equal(
    command('client -H "Authorization: Bearer abc" --mode=check'),
    'client -H "Authorization: [redacted]" --mode=check',
  );
  assert.equal(
    redact('example-client --token=TEST_VALUE --mode=check'),
    'example-client [redacted] --mode=check',
  );
});
