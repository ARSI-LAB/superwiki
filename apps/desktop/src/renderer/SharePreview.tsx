import type { PublishedPreview } from '../shared';
import { markdown } from './markdown';
import { api } from './model';
import { useWorkbench } from './workbench';

function MarkdownArticle({ body, label }: { body: string; label: string }) {
  const { run } = useWorkbench();
  return (
    <article
      className="markdown"
      aria-label={label}
      onClick={(event) => {
        const link = (event.target as Element).closest('a');
        if (!link) return;
        event.preventDefault();
        const href = link.getAttribute('href') ?? '';
        if (href.startsWith('https://github.com/')) run(() => api.open(href));
      }}
      dangerouslySetInnerHTML={{ __html: markdown(body) }}
    />
  );
}

export function SharePreview({
  repo,
  projectId,
  body,
  files,
}: Pick<PublishedPreview, 'repo' | 'projectId' | 'body' | 'files'>) {
  const attachments = files?.filter((file) => file.path !== 'SKILL.md');
  return (
    <>
      <p className="meta share-destination">
        分享到{' '}
        <strong>
          {repo} / {projectId}
        </strong>
        {files && ' · SKILL.md'}
      </p>
      <MarkdownArticle body={body} label="草稿预览" />
      {!!attachments?.length && (
        <section className="share-attachments" aria-label="随附文件">
          <h3>随附文件（{attachments.length}）</h3>
          {attachments.map((file) => (
            <details key={file.path}>
              <summary>
                {file.path} <small>{file.size} B</small>
              </summary>
              {file.text !== undefined && /\.md$/i.test(file.path) ? (
                <MarkdownArticle body={file.text} label={file.path} />
              ) : (
                <pre>{file.text ?? 'SHA-256  ' + file.hash}</pre>
              )}
            </details>
          ))}
        </section>
      )}
    </>
  );
}
