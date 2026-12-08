import { posix, win32 } from 'node:path';
import { redact } from './privacy.js';

const masked = '[redacted]';
const privatePathStart =
  /(?:file:\/\/|[a-z]:[\\/]|\\\\|(?<!:)\/\/|~[\\/]|\/(?:users|home|root|mnt|private|tmp)\/)/i;
// A shell may quote a path with spaces, or escape whitespace in a bare word.
const shellPath =
  /(?<![\w./\\-])(?:"(ROOT[^"\r\n]*)"|'(ROOT[^'\r\n]*)'|(ROOT(?:\\[ \t]|[^\s"'\x60<>|;&)])*))/;
const windowsPath = /^(?:[a-z]:\/|\/\/)/i;

function slashPath(path: string) {
  return path
    .replaceAll('\\', '/')
    .replace(/^\/\/\?\/UNC\//i, '//')
    .replace(/^\/\/\?\/(?=[a-z]:\/)/i, '');
}

export function managerLog(workspace: string, runtimeWorkspace: string, key?: string) {
  // WSL reports its own absolute path in both shell commands and patch events.
  const roots = [...new Set([workspace, runtimeWorkspace].map(slashPath))];
  const prefixes = roots.map((root) =>
    root
      .split('/')
      .map((part) => part.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'))
      .join('[\\\\/]'),
  );
  const start = '(?:' + [...prefixes, privatePathStart.source].join('|') + ')';
  const pattern = new RegExp(
    shellPath.source.replaceAll('ROOT', () => start),
    'gi',
  );

  function relativePath(value: string) {
    const path = slashPath(value);
    if (/^(?:file:|~\/|[a-z]:(?!\/))/i.test(path)) return masked;
    const style = windowsPath.test(path) ? win32 : posix;
    const candidates = style.isAbsolute(path)
      ? roots
          .filter((root) => windowsPath.test(root) === windowsPath.test(path))
          .map((root) => style.relative(root, path))
      : [posix.normalize(path)];
    for (const candidate of candidates) {
      const relative = slashPath(candidate);
      if (!style.isAbsolute(relative) && relative !== '..' && !relative.startsWith('../'))
        return relative || '.';
    }
    return masked;
  }

  const maskKey = (value: string) => (key ? value.replaceAll(key, masked) : value);
  function sanitizePaths(value: string) {
    // Resolve or hide a whole path before user names, keys or other substrings can split it.
    const paths = value.replace(pattern, (_match, doubleQuoted, singleQuoted, bare) => {
      const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : '';
      const path = doubleQuoted ?? singleQuoted ?? bare;
      const relative = relativePath(!quote && path.startsWith('/') ? path.replace(/\\([ \t])/g, '$1') : path);
      return quote ? quote + relative + quote : relative.replace(/[ \t]/g, '\\$&');
    });
    return maskKey(paths);
  }

  function file({ kind = 'change', path }: { kind?: string; path: string }) {
    const action = ['add', 'update', 'delete'].includes(kind) ? kind : 'change';
    return action + ' ' + redact(maskKey(relativePath(path)));
  }
  return {
    text: (value: string) => redact(sanitizePaths(value)),
    command: (value: string) => redact(sanitizePaths(value), { keepCredentialNames: true }),
    file,
  };
}
