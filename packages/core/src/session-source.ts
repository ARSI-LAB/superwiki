// The first capture identifies a session independently of the optional timestamp.
// Inbox edits may omit that timestamp before the Collector restores it.
export const sessionSourceLine =
  /^(来源：Codex 会话 `[a-z\d_-]+`(?:，线程 `[a-z\d_-]+`)?)(?:，(会话证据更新时间|会话文件修改时间) `(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)`)?。(?=\r?$)/gim;

export function sessionSource(
  sessionId: string,
  threadId: string,
  updatedAt: number | undefined,
  mtime: number,
) {
  const source =
    '来源：Codex 会话 `' + sessionId + '`' + (threadId === sessionId ? '' : '，线程 `' + threadId + '`');
  const label = updatedAt === undefined ? '会话文件修改时间' : '会话证据更新时间';
  return {
    undated: source + '。',
    dated: source + '，' + label + ' `' + new Date(updatedAt ?? mtime).toISOString() + '`。',
  };
}

// A member page may aggregate sessions. Only an unambiguous UTC evidence day
// belongs in its title. A file's modification time is local metadata.
export function sessionEvidenceDate(body: string) {
  let date: string | undefined;
  for (const [, , label, timestamp] of body.matchAll(sessionSourceLine)) {
    if (label !== '会话证据更新时间') continue;
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== timestamp.toUpperCase()) return;
    const day = timestamp.slice(0, 10);
    if (date && date !== day) return;
    date = day;
  }
  return date;
}
