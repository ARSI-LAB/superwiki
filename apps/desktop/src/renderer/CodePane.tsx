import { useLayoutEffect, useRef, type RefObject } from 'react';
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/languages/definitions/markdown/register';
import 'monaco-editor/languages/definitions/yaml/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/shell/register';
import 'monaco-editor/languages/definitions/javascript/register';
import 'monaco-editor/languages/definitions/typescript/register';
import 'monaco-editor/features/find/register';
import 'monaco-editor/features/linesOperations/register';
import 'monaco-editor/features/toggleTabFocusMode/register';
import 'monaco-editor/features/clipboard/register';
import 'monaco-editor/features/tokenization/register';
import 'monaco-editor/features/codicon/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker&inline';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
function applyEditorTheme() {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const palette = getComputedStyle(document.documentElement);
  // Monaco's token theme requires six-digit hex values; CSS can shorten them.
  const color = (name: string) =>
    palette
      .getPropertyValue('--' + name)
      .trim()
      .replace(/^#([\da-f])([\da-f])([\da-f])$/i, '#$1$1$2$2$3$3');
  monaco.editor.defineTheme('superwiki', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'keyword.md', foreground: dark ? 'B9D9FF' : '345577' },
      { token: 'string.link.md', foreground: dark ? '9DE2D6' : '286B65' },
    ],
    colors: {
      'editor.background': color('paper'),
      'editor.foreground': color('ink'),
      'editorLineNumber.foreground': color('muted'),
      'editorLineNumber.activeForeground': color('primary'),
      'editor.lineHighlightBackground': color('canvas'),
      'editor.selectionBackground': color('active'),
      'editorCursor.foreground': color('primary'),
      'editorIndentGuide.background1': color('line'),
    },
  });
  monaco.editor.setTheme('superwiki');
}
export interface BufferState {
  model: monaco.editor.ITextModel;
  view: monaco.editor.ICodeEditorViewState | null;
}
interface Props {
  path: string;
  body: string;
  readOnly: boolean;
  buffers: Map<string, BufferState>;
  jump: RefObject<((line: number) => void) | null>;
  change: (text: string) => void;
  cursor: (line: number, column: number) => void;
  save: () => void;
}
export default function CodePane(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const widget = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    const { path, body, buffers } = latest.current;
    let entry = buffers.get(path);
    if (!entry) {
      const uri = monaco.Uri.from({ scheme: 'wiki', path: '/' + path });
      const model = monaco.editor.createModel(body, undefined, uri);
      entry = { model, view: null };
      buffers.set(path, entry);
    } else if (entry.model.getValue() !== body) entry.model.setValue(body);
    const media = matchMedia('(prefers-color-scheme: dark)');
    applyEditorTheme();
    media.addEventListener('change', applyEditorTheme);
    const editor = monaco.editor.create(host.current!, {
      model: entry.model,
      theme: 'superwiki',
      automaticLayout: true,
      ariaLabel: '知识文件正文',
      fontFamily: 'Menlo, Consolas, "PingFang SC", monospace',
      fontSize: 14,
      lineHeight: 24,
      minimap: { enabled: false },
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      wordWrap: 'on',
      padding: { top: 16 },
      overviewRulerLanes: 0,
      folding: false,
      glyphMargin: false,
      tabSize: 2,
      domReadOnly: latest.current.readOnly,
      readOnly: latest.current.readOnly,
      links: false,
      contextmenu: false,
      unicodeHighlight: { ambiguousCharacters: false, nonBasicASCII: false },
      renderLineHighlight: 'line',
      bracketPairColorization: { enabled: false },
      accessibilitySupport: 'on',
    });
    widget.current = editor;
    const jump = latest.current.jump;
    jump.current = (line) => {
      editor.setPosition({ lineNumber: line, column: 1 });
      editor.revealLineInCenter(line);
      editor.focus();
    };
    if (entry.view) editor.restoreViewState(entry.view);
    const cursor = () => {
      const pos = editor.getPosition();
      if (pos) latest.current.cursor(pos.lineNumber, pos.column);
    };
    const position = editor.onDidChangeCursorPosition(cursor);
    const edit = editor.onDidChangeModelContent(() => latest.current.change(editor.getValue()));
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => latest.current.save());
    cursor();
    return () => {
      media.removeEventListener('change', applyEditorTheme);
      jump.current = null;
      entry.view = editor.saveViewState();
      edit.dispose();
      position.dispose();
      editor.dispose();
      widget.current = null;
    };
  }, [props.path, props.buffers]);
  useLayoutEffect(() => {
    widget.current?.updateOptions({ readOnly: props.readOnly, domReadOnly: props.readOnly });
  }, [props.readOnly]);
  return <div className="ide-code" ref={host} />;
}
