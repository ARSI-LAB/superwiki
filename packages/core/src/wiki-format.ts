export function markdownTitle(body: string, fallback: string) {
  return /^\uFEFF?#\s+(.+)$/m.exec(body)?.[1]?.trim() || fallback;
}

// Paths in Git trees are repository-relative and always use forward slashes.
export function projectId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,41}$/.test(value) ||
    !validWikiSegment(value) ||
    value === 'templates'
  )
    throw Error('请填写有效的项目标识（小写字母、数字、短横线或下划线）。');
  return value;
}

export function isMemberInbox(path: string) {
  return memberExperienceAuthor(path) !== undefined;
}

export function memberExperienceAuthor(path: string) {
  const parts = path.split('/');
  if (parts[1] !== 'members' || parts.length < 4) return;
  const legacy = parts[2] === 'inbox' && parts.length >= 5;
  const login = parts[legacy ? 3 : 2];
  const relative = parts.slice(legacy ? 4 : 3).join('/');
  if (!relative || (!legacy && relative.toLowerCase() === 'index.md')) return;
  if (legacy && !/^[a-z0-9][a-z0-9-]*$/i.test(login)) return 'inbox';
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(login)) return;
  return login;
}

export function legacyMemberInbox(project: string, login: string) {
  return projectId(project) + '/members/inbox/' + login.toLowerCase();
}

export function memberInbox(project: string, login: string) {
  return projectId(project) + '/members/' + login.toLowerCase();
}

export function validWikiSegment(segment: string) {
  return (
    Boolean(segment) &&
    !/[\\:\x00-\x1f<>|?*"]|[. ]$/.test(segment) &&
    !/^(?:\.git|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)
  );
}
