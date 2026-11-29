// Paths in Git trees are repository-relative and always use forward slashes.
export function isMemberInbox(path: string) {
  return /^wiki\/members\/[^/]+\/inbox(?:\/|$)/i.test(path);
}

export function memberInbox(login: string) {
  return 'wiki/members/' + login.toLowerCase() + '/inbox';
}

export function validWikiSegment(segment: string) {
  return (
    Boolean(segment) &&
    !/[\\:\x00-\x1f<>|?*"]|[. ]$/.test(segment) &&
    !/^(?:\.git|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)
  );
}
