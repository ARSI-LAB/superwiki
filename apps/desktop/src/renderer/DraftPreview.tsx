import { api } from './model';
import { Modal } from './ui';
import { useWorkbench } from './workbench';
import { DraftDiff } from './DraftDiff';
import { Icon } from './Icon';
import { MarkdownArticle } from './SharePreview';

export type Preview = Awaited<ReturnType<typeof api.preview>>;
export function DraftPreview({
  preview,
  close,
  readingPath,
  backLabel = '继续编辑',
}: {
  preview: Preview | null;
  close(): void;
  readingPath?: string;
  backLabel?: string;
}) {
  const { busy, run } = useWorkbench();
  if (!preview) return null;
  return (
    <Modal
      title="确认分享草稿"
      close={close}
      preventCancel={busy}
      actions={
        <>
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {backLabel}
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await api.startShare(preview.token);
                close();
              })
            }
          >
            {preview.pr?.kind === 'issue' ? '确认分享并创建 Issue' : '确认分享并提交 PR'}
          </button>
        </>
      }
    >
      <div className="draft-confirm">
        <header>
          <span className="meta">
            <Icon name="git" />
            {preview.repo} / {preview.projectId}
            {preview.diff.length > 1 &&
              preview.pr?.kind !== 'issue' &&
              ` · 共提交 ${preview.diff.length} 个文件`}
          </span>
          {preview.pr?.kind === 'issue' && <h3>{preview.pr.title}</h3>}
        </header>
        {preview.pr?.kind === 'issue' ? (
          <section className="draft-issue">
            <h4>Issue 说明</h4>
            <MarkdownArticle body={preview.pr.body} label="Issue 正文" />
          </section>
        ) : (
          <DraftDiff files={preview.diff} pr={preview.pr} initialPath={readingPath} />
        )}
      </div>
    </Modal>
  );
}
