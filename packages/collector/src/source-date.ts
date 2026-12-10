const isoTime = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z';
export const sessionSourceLine = new RegExp(
  '^(来源：Codex 会话 `[a-z\\d_-]+`(?:，线程 `[a-z\\d_-]+`)?)(，(?:会话证据更新时间|会话文件修改时间) `' +
    isoTime +
    '`)?。(?=\\r?$)',
  'gim',
);

export function datedSessionSource(source: string, updatedAt: number | undefined, mtime: number) {
  const label = updatedAt === undefined ? '会话文件修改时间' : '会话证据更新时间';
  return source + '，' + label + ' `' + new Date(updatedAt ?? mtime).toISOString() + '`。';
}
