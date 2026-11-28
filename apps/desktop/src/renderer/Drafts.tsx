import type { draftsLoader } from './loaders';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate } from 'react-router-dom';
import { api, errorText } from './model';
import { Button, CopyPrompt, Empty, External, Heading, Modal, Refresh } from './ui';
import { useWorkbench } from './workbench';

type Draft = Awaited<ReturnType<typeof api.draft>>;
type Preview = Awaited<ReturnType<typeof api.preview>>;
type Receipt = Awaited<ReturnType<typeof api.publish>>;
const experiencePrompt = '请用 SuperWiki 整理刚完成的这次任务。根据本次会话里实际验证的结果，写清同事在什么情况下可以采用这个做法、怎么做，以及你如何验证它有效。如果依据不足，请告诉我还缺什么。\n\n请把适合分享的内容保存为当前项目的本地草稿，省略凭据和私人信息。完成后告诉我标题和保存路径，提醒我回到 SuperWiki 的「待分享」点刷新，由我预览并确认分享。';

function Editor({ draft }: { draft: Draft }) {
  const { busy, run, report, save } = useWorkbench();
  const navigate = useNavigate();
  const location = useLocation();
  const editor = useRef<HTMLTextAreaElement>(null);
  const saved = useRef(draft.body);
  const pending = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [status, setStatus] = useState('已保存到本机');
  const [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const field = editor.current;
    if (!field) return Promise.resolve();
    const text = field.value;
    const normalized = text.replace(/\r\n?/g, '\n');
    const write = pending.current
      .catch(() => {})
      .then(async () => {
        if (normalized !== saved.current.replace(/\r\n?/g, '\n')) {
          const body = normalized.replace(/\n/g, saved.current.match(/\r\n|\r|\n/)?.[0] ?? '\n');
          try {
            await api.save(draft.file, body, saved.current);
          } catch (err) {
            setConflict(true);
            setStatus('编辑尚未保存');
            throw err;
          }
          saved.current = body;
        }
        setConflict(false);
        if (field.value === text) setStatus('已保存到本机');
      });
    pending.current = write;
    return write;
  }, [draft.file]);
  useLayoutEffect(() => {
    save.current = flush;
    return () => {
      save.current = null;
      clearTimeout(timer.current);
    };
  }, [flush, save]);
  useEffect(() => {
    // Vite can request a full reload for HTML edits. Finish outstanding edits first.
    const unload = (e: BeforeUnloadEvent) => {
      if (!editor.current || editor.current.value === saved.current.replace(/\r\n?/g, '\n')) return;
      e.preventDefault();
      e.returnValue = false;
      editor.current.readOnly = true;
      void flush().then(
        () => window.location.reload(),
        (err) => {
          if (editor.current) editor.current.readOnly = false;
          report(errorText(err));
        },
      );
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [flush, report]);
  return (
    <section className="detail">
      <div className="toolbar flex flex-wrap items-center justify-between">
        <span className="meta" id="save-status">
          {status}
        </span>
        <Button kind="primary" action={() => run(async () => setPreview(await api.preview(draft.file)))}>
          预览分享
        </Button>
      </div>
      <textarea
        ref={editor}
        className="draft-editor"
        aria-label="草稿正文"
        spellCheck={false}
        readOnly={busy}
        defaultValue={draft.body}
        onChange={() => {
          setStatus('正在保存…');
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void flush().catch((err) => report(errorText(err))), 180);
        }}
      />
      <div id="save-recovery" hidden={!conflict}>
        <Button
          action={() =>
            run(async () => {
              clearTimeout(timer.current);
              await pending.current.catch(() => {});
              await api.copyDraftText(editor.current!.value);
              await navigate(location.pathname + location.search);
              report('你的编辑已复制，编辑器已载入磁盘版本');
            }, false)
          }
        >
          复制我的编辑并载入磁盘版本
        </Button>
      </div>
      {preview && (
        <Modal title="确认分享草稿" close={() => setPreview(null)}>
          <p>
            目标仓库　<strong>{preview.repo}</strong>
          </p>
          <p className="meta">
            {preview.files
              ? '以下文件将一起提交到 GitHub。'
              : '以下为将提交到 GitHub 的完整 Markdown 正文。'}
          </p>
          <pre className="preview-body" data-testid="preview-body">
            {preview.files
              ? preview.files
                  .map((f) => f.path + '  (' + f.size + ' B)\n' + (f.text ?? 'SHA-256  ' + f.hash))
                  .join('\n\n')
              : preview.body}
          </pre>
          <div className="actions end">
            <Button action={() => setPreview(null)}>继续编辑</Button>
            <Button
              kind="primary"
              action={() =>
                run(async () => {
                  const receipt = await api.publish(preview.token);
                  await navigate('/drafts', { state: { receipt } });
                })
              }
            >
              确认分享并提交 PR
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
export function Drafts() {
  const { drafts, draft } = useLoaderData<typeof draftsLoader>();
  const location = useLocation();
  const { go, home } = useWorkbench();
  const [dismissed, setDismissed] = useState('');
  const [showPrompt, setShowPrompt] = useState(false);
  const receipt: Receipt | undefined = location.state?.receipt;
  return (
    <>
      <Heading title="待分享" desc="内容保存在本地项目，确认分享后才会提交到团队知识库。">
        <div className="actions">
          <Button kind={draft ? 'secondary' : 'primary'} action={() => setShowPrompt(true)}>让 Agent 整理本次经验</Button>
          <Refresh to={'/drafts' + location.search} />
        </div>
      </Heading>
      {draft ? (
        <div className="split">
          <section className="index" aria-label="草稿列表">
            {drafts.map((item) => (
              <button
                type="button"
                className="list-button"
                data-act="draft"
                data-value={item.file}
                aria-current={item.file === draft.file}
                key={item.file}
                onClick={() => go('/drafts?file=' + encodeURIComponent(item.file))}
              >
                <strong>{item.title}</strong>
                <small>{item.id}</small>
              </button>
            ))}
          </section>
          <Editor key={location.key} draft={draft} />
        </div>
      ) : (
        <Empty title="还没有待分享的内容" hint="刚解决了一个问题？让 Agent 把验证过的做法写下来，你可以在这里修改、预览，再分享给同事。" />
      )}
      {showPrompt && (
        <Modal title="让 Agent 整理本次经验" close={() => setShowPrompt(false)}>
          <p>把下面的提示词发到你在 <strong>{home.project?.dir}</strong> 刚完成任务的 Agent 会话。</p>
          <textarea className="member-prompt" aria-label="整理经验提示词" readOnly value={experiencePrompt} />
          <p>Agent 保存后，回到「待分享」点「刷新」，选择对应标题，再点「预览分享」。</p>
          <div className="actions end">
            <Button action={() => setShowPrompt(false)}>关闭</Button>
            <CopyPrompt text={experiencePrompt} />
          </div>
        </Modal>
      )}
      {receipt && dismissed !== location.key && (
        <Modal title="投稿已提交" close={() => setDismissed(location.key)}>
          <p>
            已在 {home.team?.repo} 创建或找到投稿 PR #{receipt.number}。
          </p>
          <div className="actions end">
            <Button action={() => go('/submissions?item=' + receipt.number)}>查看我的投稿</Button>
            <External kind="primary" url={receipt.url}>
              打开投稿 PR
            </External>
          </div>
        </Modal>
      )}
    </>
  );
}
