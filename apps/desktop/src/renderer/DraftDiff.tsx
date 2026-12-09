import { useState } from 'react';
import type { DraftFileDiff, PublishedPreview } from '../shared';
import { MarkdownArticle } from './SharePreview';
import { WikiDiff } from './WikiDiff';

export function DraftDiff({
  files,
  pr,
  initialPath = '',
  onSelect,
}: {
  files: DraftFileDiff[];
  pr?: PublishedPreview['pr'];
  initialPath?: string;
  onSelect?: (path: string) => void;
}) {
  const [path, setPath] = useState(initialPath);
  const [compare, setCompare] = useState(false);
  const file =
    files.find((f) => f.path === path) ?? files.find((f) => f.path.endsWith('/SKILL.md')) ?? files[0];
  if (!file) return <p className="meta">没有文件变更</p>;

  // Personal drafts append the submission paths to the PR body. They already appear in the file picker.
  const suffix =
    pr &&
    '\n\n' +
      pr.path
        .split('\n')
        .map((p) => '• ' + p)
        .join('\n');
  const description = pr && suffix && pr.body.endsWith(suffix) ? pr.body.slice(0, -suffix.length) : pr?.body;
  const first = files.find((f) => f.path.endsWith('/SKILL.md'))?.path ?? files[0]!.path;
  const folder = first.slice(0, first.lastIndexOf('/') + 1);
  const notes = [...new Set([description?.trim(), file.reason?.trim()].filter(Boolean))].join('\n\n');
  const index = files.indexOf(file);
  const showDiff = compare || file.text === undefined;
  return (
    <section className="draft-diff" aria-label="草稿内容">
      {(pr || notes) && (
        <details className="draft-notes">
          <summary>{pr ? 'PR 说明' : '整理原因'}</summary>
          {pr && <strong className="draft-pr-title">{pr.title}</strong>}
          {notes && <MarkdownArticle body={notes} label="说明内容" />}
        </details>
      )}
      <div className="draft-reader-bar">
        <strong data-status={file.status}>{file.status}</strong>
        {files.length > 1 ? (
          <label className="draft-picker">
            <span>
              {index + 1} / {files.length}
            </span>
            <select
              aria-label="选择文件"
              title={file.path}
              value={file.path}
              onChange={(e) => {
                setPath(e.target.value);
                onSelect?.(e.target.value);
              }}
            >
              {files.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path.startsWith(folder) ? f.path.slice(folder.length) : f.path}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <code>{file.path}</code>
        )}
        {file.mode === '100755' && <span className="meta">可执行</span>}
        {file.text !== undefined && (
          <div role="group" aria-label="阅读方式" className="draft-modes">
            <button type="button" aria-pressed={!compare} onClick={() => setCompare(false)}>
              正文
            </button>
            <button type="button" aria-pressed={compare} onClick={() => setCompare(true)}>
              差异
            </button>
          </div>
        )}
      </div>
      <div className="draft-paper" key={file.path}>
        {files.length > 1 && folder && file.path.startsWith(folder) && (
          <code className="draft-folder">{folder}</code>
        )}
        {file.text === undefined && file.status !== '删除' ? (
          <pre>{file.patch}</pre>
        ) : showDiff ? (
          file.patch ? (
            <WikiDiff patch={file.patch} />
          ) : (
            <p>空文件</p>
          )
        ) : !file.text ? (
          <p>空文件</p>
        ) : /\.md$/i.test(file.path) ? (
          <MarkdownArticle body={file.text} label={pr ? '草稿预览' : '本地文件预览'} />
        ) : (
          <pre>{file.text}</pre>
        )}
        {file.localBefore !== undefined && (
          <details>
            <summary>查看本地原稿</summary>
            <pre>{file.localBefore}</pre>
          </details>
        )}
      </div>
    </section>
  );
}
