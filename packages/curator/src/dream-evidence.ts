import { git, gitBytes, checkWikiPath } from '@superwiki/core';
import { visibleSource } from './dream-material.js';

export function fixedSource(repo: string, url: string) {
  const prefix = 'https://github.com/' + repo + '/blob/';
  if (!url.toLowerCase().startsWith(prefix.toLowerCase())) return;
  const match = /^([a-f\d]{40}(?:[a-f\d]{24})?)\/([^?#]+)(?:#(L\d+(?:-L\d+)?))?$/.exec(
    url.slice(prefix.length),
  );
  if (!match) throw Error('Wiki 来源需要固定提交和有效行段：' + url);
  const path = decodeURIComponent(match[2]!);
  checkWikiPath(path, new Map());
  return { commit: match[1]!, path, range: match[3] };
}

export function evidenceAt(dir: string, repo: string, project: string, base: string) {
  const ancestry = new Map<string, Promise<string>>();
  const checked = new Map<string, Promise<boolean>>();
  async function check(url: string) {
    const ref = fixedSource(repo, url);
    if (!ref) return false;
    const historicalCase =
      ref.path.startsWith(project + '/curator/conflicts/team/') &&
      /^tc-[a-f0-9]{24}\.json$/.test(ref.path.split('/').at(-1)!);
    if (!visibleSource(project, ref.path) && !historicalCase) throw Error('来源不在本项目：' + url);
    if (!ancestry.has(ref.commit))
      ancestry.set(
        ref.commit,
        git(dir, ['merge-base', ref.commit, base]).catch(() => ''),
      );
    if ((await ancestry.get(ref.commit)!) !== ref.commit) throw Error('来源提交不在项目历史中：' + url);
    const row = await git(dir, ['ls-tree', ref.commit, '--', ref.path]);
    if (!/^100(?:644|755) blob /.test(row)) throw Error('来源文件不存在：' + url);
    const oid = row.split(' ')[2]!.split('\t')[0]!;
    let quote: string | undefined;
    if (ref.range) {
      const source = (await gitBytes(dir, ['cat-file', 'blob', oid]))
        .toString()
        .replace(/\r\n/g, '\n')
        .replace(/\n$/, '')
        .split('\n');
      const [a, b] = ref.range.split('-').map((s) => Number(s.slice(1))),
        end = b ?? a!;
      if (a! < 1 || end < a! || end > source.length) throw Error('来源行段无效：' + url);
      quote = source.slice(a! - 1, end).join('\n');
    }
    if (historicalCase) return false;
    if (ref.commit === base) return true;
    const current = await git(dir, ['ls-tree', base, '--', ref.path]);
    if (current.split(' ')[2]?.split('\t')[0] === oid) return true;
    if (current && quote?.trim()) {
      const body = (await gitBytes(dir, ['show', base + ':' + ref.path])).toString().replace(/\r\n/g, '\n');
      if (('\n' + body.trimEnd() + '\n').includes('\n' + quote + '\n')) return true;
    }
    // Follow a Git-recognized rename within the same project. An identical file from
    // a different member is independent evidence and needs its own citation.
    const changes = (
      await git(dir, ['diff', '-M', '--name-status', '-z', ref.commit, base, '--', project])
    ).split('\0');
    for (let i = 0; i < changes.length;) {
      const status = changes[i++]!,
        before = changes[i++]!;
      if (!status.startsWith('R')) continue;
      const after = changes[i++]!;
      if (before !== ref.path || !visibleSource(project, after)) continue;
      const latest = await git(dir, ['ls-tree', base, '--', after]);
      if (latest.split(' ')[2]?.split('\t')[0] === oid) return true;
      if (quote?.trim()) {
        const text = (await gitBytes(dir, ['show', base + ':' + after])).toString().replace(/\r\n/g, '\n');
        return ('\n' + text.trimEnd() + '\n').includes('\n' + quote + '\n');
      }
    }
    return false;
  }
  return (url: string) => {
    if (!checked.has(url)) checked.set(url, check(url));
    return checked.get(url)!;
  };
}
