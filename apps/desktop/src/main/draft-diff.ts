import { binding, git, mirror } from '@superwiki/core';
import type { DraftFileDiff, PublishedPreview } from '../shared.js';

function wholeFile(body: string, added: boolean) {
  if (!body) return '';
  const lines = body.split('\n');
  const terminated = lines.at(-1) === '';
  if (terminated) lines.pop();
  const range = lines.length === 1 ? '1' : '1,' + lines.length;
  const header = added ? '@@ -0,0 +' + range + ' @@' : '@@ -' + range + ' +0,0 @@';
  return [
    header,
    ...lines.map((line) => (added ? '+' : '-') + line),
    ...(terminated ? [] : ['\\ No newline at end of file']),
  ].join('\n');
}

export async function draftFileDiffs(preview: PublishedPreview): Promise<DraftFileDiff[]> {
  const path = preview.pr?.path ?? preview.id + (preview.files ? '' : '.md');
  if (!preview.changes) {
    const files = preview.files ?? [
      { path: '', text: preview.body, size: 0, hash: preview.hash, mode: '100644' },
    ];
    return files.map((file) => ({
      path: file.path ? path + '/' + file.path : path,
      status: '新增',
      text: file.text,
      patch:
        file.text === undefined
          ? '二进制文件 · ' + file.size + ' B · SHA-256 ' + file.hash
          : wholeFile(file.text, true),
      mode: file.mode,
    }));
  }
  const files: DraftFileDiff[] = [];
  for (const change of preview.changes) {
    if (change.before === change.after) continue;
    let patch: string;
    if (change.before === null || change.after === null) {
      patch = wholeFile(change.after ?? change.before ?? '', change.before === null);
    } else {
      const dir = await mirror(await binding(preview.projectDir));
      const blobs = await Promise.all(
        [change.before, change.after].map((input) => git(dir, ['hash-object', '-w', '--stdin'], { input })),
      );
      const diff = await git(dir, [
        'diff',
        '--patch',
        '--text',
        '--unified=3',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        ...blobs,
      ]);
      patch = diff.slice(diff.indexOf('\n@@') + 1);
    }
    files.push({
      path: change.path,
      text: change.after ?? undefined,
      reason: change.reason,
      localBefore: change.localBefore,
      status: change.before === null ? '新增' : change.after === null ? '删除' : '修改',
      patch,
    });
  }
  return files;
}
