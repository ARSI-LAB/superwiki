import { SuperWikiError } from './errors.js';
export function markdownTitle(body: string, fallback: string) {
  return /^\uFEFF?#\s+(.+)$/m.exec(body)?.[1]?.trim() || fallback;
}

// Paths in Git trees are repository-relative and always use forward slashes.
export function projectId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,41}$/.test(value))
    throw new SuperWikiError(
      'INVALID_ARGUMENT',
      '请填写有效的项目标识（1 至 42 位，以小写字母或数字开头，可含短横线和下划线）。项目显示名称可以使用中文。',
    );
  if (value === 'templates' || !validWikiSegment(value))
    throw new SuperWikiError(
      'INVALID_ARGUMENT',
      '「' +
        value +
        '」是保留名。请避开 templates、con、prn、aux、nul 以及 com0–com9、lpt0–lpt9。显示名称可以使用中文。',
    );
  return value;
}

export function isMemberFile(path: string) {
  return /^[^/]+\/members\/[a-z\d-]+(?:\/|$)/i.test(path);
}

export function memberDirectory(project: string, login: string) {
  if (!/^[a-z\d][a-z\d-]*$/i.test(login) || !validWikiSegment(login)) throw Error('无效的 GitHub 账号。');
  return projectId(project) + '/members/' + login.toLowerCase();
}

export function validWikiSegment(segment: string) {
  return (
    Boolean(segment) &&
    !/[\\:\x00-\x1f<>|?*"]|[. ]$/.test(segment) &&
    !/^(?:\.git|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)
  );
}
