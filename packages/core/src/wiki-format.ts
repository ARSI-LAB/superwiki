export function markdownTitle(body: string, fallback: string) {
  return /^\uFEFF?#\s+(.+)$/m.exec(body)?.[1]?.trim() || fallback;
}

// Paths in Git trees are repository-relative and always use forward slashes.
export function isMemberInbox(path: string) {
  return /^wiki\/members\/[^/]+\/inbox(?:\/|$)/i.test(path);
}

export function memberInbox(login: string) {
  return 'wiki/members/' + login.toLowerCase() + '/inbox';
}

export function codexMemoryEntry(login: string, paths: string[]) {
  const root = memberInbox(login) + '/memory/';
  if (
    !paths.length ||
    !paths.every((path) => {
      if (!path.startsWith(root)) return false;
      const name = path.slice(root.length);
      return name === 'memory_summary.md' || /^rollout_summaries\/[^/]+\.md$/.test(name);
    })
  )
    return;
  return paths.find((path) => path === root + 'memory_summary.md') ?? paths[0];
}

export function validWikiSegment(segment: string) {
  return (
    Boolean(segment) &&
    !/[\\:\x00-\x1f<>|?*"]|[. ]$/.test(segment) &&
    !/^(?:\.git|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)
  );
}
