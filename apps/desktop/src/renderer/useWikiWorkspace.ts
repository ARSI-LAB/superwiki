import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BufferState } from './CodePane';
import { api, errorText } from './model';
import { useWorkbench } from './workbench';

type Workspace = Awaited<ReturnType<typeof api.wikiEditor>>;
export type FileAction = 'new' | 'move' | 'remove';

export function useWikiWorkspace(initial: { workspace: Workspace; path: string; text: string | null }) {
  const { save, report } = useWorkbench();
  const [workspace, setWorkspace] = useState(initial.workspace);
  const [path, setPath] = useState(initial.path);
  const [body, setBody] = useState(initial.text);
  const [tabs, setTabs] = useState(initial.path ? [initial.path] : []);
  const [review, setReview] = useState<{ revision: string; patch: string } | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const saved = useRef(initial.text);
  const pendingSave = useRef(Promise.resolve());
  // 工作台先保存再执行切换等操作。此时页面可能尚未重绘，必须使用刚写入的版本。
  const session = useRef(initial.workspace);
  const update = useCallback((next: Workspace) => {
    session.current = next;
    setWorkspace(next);
  }, []);

  // 撤销可能恢复到上一次保存的正文，但尚未完成的写入仍会覆盖它。
  const dirty = saveState === 'saving' || body !== saved.current;
  useLayoutEffect(() => {
    const flush = () => {
      const pending = pendingSave.current
        .catch(() => {})
        .then(async () => {
          if (!path || body === null || saved.current === body) return;
          setSaveState('saving');
          try {
            update(await api.changeWikiFile(session.current.revision, { kind: 'save', path, text: body }));
            saved.current = body;
            setSaveState('idle');
          } catch (cause) {
            setSaveState('failed');
            throw cause;
          }
        });
      pendingSave.current = pending;
      return pending;
    };
    save.current = flush;
    const timer = dirty
      ? setTimeout(() => void flush().catch((err) => report(errorText(err))), 450)
      : undefined;
    return () => {
      clearTimeout(timer);
      if (save.current === flush) save.current = null;
    };
  }, [body, dirty, path, save, report, update]);

  const [buffers] = useState(() => new Map<string, BufferState>());
  useEffect(
    () => () => {
      for (const buffer of buffers.values()) buffer.model.dispose();
      buffers.clear();
    },
    [buffers],
  );
  useEffect(() => {
    for (const [file, buffer] of buffers)
      if (!tabs.includes(file)) {
        buffer.model.dispose();
        buffers.delete(file);
      }
  }, [tabs, buffers]);

  function display(file: string, text: string | null) {
    setSaveState('idle');
    setPath(file);
    saved.current = text;
    setBody(text);
    if (file) setTabs((old) => (old.includes(file) ? old : [...old, file]));
    setReview(null);
  }
  async function open(file: string) {
    const result = await api.wikiFile(session.current.revision, file);
    display(file, result.text);
  }
  async function close(file: string) {
    const remaining = tabs.filter((tab) => tab !== file);
    if (path === file) {
      const next = remaining[Math.min(tabs.indexOf(file), remaining.length - 1)];
      if (next) await open(next);
      else display('', null);
    }
    setTabs(remaining);
  }
  async function changeFile(action: FileAction, destination: string) {
    const { revision, files } = session.current;
    if (action === 'new') {
      if (files.some((file) => file.path === destination)) throw Error('目标文件已经存在。');
      update(await api.changeWikiFile(revision, { kind: 'save', path: destination, text: '' }));
      display(destination, '');
    } else if (action === 'move') {
      update(await api.changeWikiFile(revision, { kind: 'move', path, destination }));
      setTabs((old) => old.map((file) => (file === path ? destination : file)));
      display(destination, saved.current);
    } else {
      update(await api.changeWikiFile(revision, { kind: 'remove', path }));
      setTabs((old) => old.filter((file) => file !== path));
      display('', null);
    }
  }
  async function showReview() {
    const { revision } = session.current;
    setReview({ revision, patch: await api.wikiDiff(revision) });
  }
  async function publish(title: string, pushRepo: string) {
    if (!review) throw Error('请先查看工作区改动。');
    const receipt = await api.publishWikiEdit(review.revision, title, pushRepo);
    update(await api.wikiEditor());
    setTabs([]);
    display('', null);
    return receipt;
  }

  return {
    workspace,
    file: {
      path,
      body,
      change: setBody,
      status: !dirty ? 'saved' : saveState === 'failed' ? 'failed' : 'saving',
    },
    tabs,
    buffers,
    open,
    close,
    changeFile,
    review,
    showReview,
    closeReview: () => setReview(null),
    publish,
  };
}
