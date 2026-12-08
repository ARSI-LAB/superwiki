import { WikiDiff } from './WikiDiff';
import type { DraftFileDiff } from '../shared';

export function DraftDiff({ files }: { files: DraftFileDiff[] }) {
  return (
    <section className="draft-diff" aria-label="PR 文件差异">
      <h3>文件变更（{files.length}）</h3>
      {files.map((file) => (
        <details open key={file.path}>
          <summary>
            <strong>{file.status}</strong> <code>{file.path}</code>
            {file.mode === '100755' && ' · 可执行'}
          </summary>
          {file.reason && <p className="meta">{file.reason}</p>}
          {file.patch ? <WikiDiff patch={file.patch} /> : <p>空文件</p>}
          {file.localBefore !== undefined && (
            <details>
              <summary>查看本地原稿</summary>
              <pre>{file.localBefore}</pre>
            </details>
          )}
        </details>
      ))}
    </section>
  );
}
