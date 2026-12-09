import type { PublishedPreview } from '../shared';
import { markdown } from './markdown';
import { api } from './model';
import { useWorkbench } from './workbench';

export function MarkdownArticle({ body, label }: { body: string; label: string }) {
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
}: Pick<PublishedPreview, 'repo' | 'projectId' | 'body'>) {
  return (
    <>
      <p className="meta share-destination">
        分享到{' '}
        <strong>
          {repo} / {projectId}
        </strong>
      </p>
      <MarkdownArticle body={body} label="草稿预览" />
    </>
  );
}
