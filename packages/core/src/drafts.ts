import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  atomicWrite,
  binding,
  checked,
  local,
  locked,
  readJson,
  writeJson,
  writeNewFile,
  type Project,
} from './local.js';
import { checkPendingSubmission, submissionStateFile, type Submission } from './submission-state.js';
import { checkMemberLogin, currentLogin, gitBytes } from './adapters.js';
import { markdownTitle, memberDirectory, validWikiSegment } from './wiki-format.js';

export interface Draft {
  attachmentHash?: string;
  modifiedAt?: string;
  readOnly?: boolean;
  memberEdit?: boolean;
  kind?: 'issue';
  id: string;
  file: string;
  body: string;
  title: string;
}
interface SkillFile {
  path: string;
  mode: string;
  bytes: Buffer;
}
export interface Preview extends Draft {
  projectId: string;
  base?: string | null;
  changes?: {
    path: string;
    before: string | null;
    localBefore?: string;
    after: string | null;
    reason: string;
  }[];
  projectDir: string;
  repo: string;
  hash: string;
  pr?: { kind?: 'issue'; title: string; path: string; body: string; login: string };
  files?: { path: string; size: number; mode: string; hash: string; text?: string }[];
}

export const exampleDraftBody = [
  '# 如何在［具体场景］下［达成目标］',
  '',
  '## 适用场景',
  '当［任务或环境］出现［可识别的现象］时，可以用这个方法。使用前先确认［必要条件］。',
  '',
  '## 关键步骤',
  '1. 检查［日志、配置或文件］。看到［判断依据］后，再继续。',
  '2. ［写下实际操作，保留复现所需的命令、路径或参数。］',
  '',
  '## 验证结果',
  '我用［测试命令或检查方法］验证，观察到［实际输出、指标变化或可见行为］。',
  '',
].join('\n');

export function isDraftId(id: string) {
  return /^[a-z\d][a-z\d_-]{0,119}$/i.test(id);
}
const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export async function draftImportChoices(dir: string) {
  const root = await local(await binding(dir), 'drafts');
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries
    .filter(
      (f) =>
        f.isFile() && !f.name.startsWith('.') && /\.md$/i.test(f.name) && !isDraftId(f.name.slice(0, -3)),
    )
    .map(({ name }) => ({ name }));
}
export async function previewDraftImport(dir: string, name: string) {
  const p = await binding(dir);
  if (!(await draftImportChoices(dir)).some((choice) => choice.name === name))
    throw Error('找不到这份待导入的 Markdown，请刷新列表。');
  const root = await local(p, 'drafts');
  const bytes = await readFile(await checked(root, name));
  const body = decode(bytes);
  const id = 'note-' + digest(name).slice(0, 16);
  const target = await draftPath(p, id + '.md');
  const existing = await existingStat(target.entry);
  const same = existing?.isFile() && (await readFile(target.entry)).equals(bytes);
  const conflict = (!!existing && !same) || !!(await existingStat(await checked(dirname(target.entry), id)));
  return { body, hash: digest(bytes), id, file: target.file, same: !!same, conflict };
}
export async function importDraft(dir: string, name: string, expectedHash: string) {
  const preview = await previewDraftImport(dir, name);
  if (preview.hash !== expectedHash) throw Error('源文件已变化，请重新预览。');
  if (preview.conflict) throw Error('当前项目中已有同名草稿，请先调整源文件名。');
  if (!preview.same && !(await writeNewFile(preview.file, preview.body)))
    throw Error('目标文件已变化，请重新预览。');
  return preview.file;
}

async function existingStat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function draftPath(p: Project, input: string) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('请选择草稿文件或 Skill 目录。');
  const drafts = await local(p, 'drafts');
  const target =
    input.includes('/') || input.includes('\\') || isAbsolute(input)
      ? resolve(p.projectDir, input)
      : join(drafts, input);
  const dir = dirname(target);
  const memberDraft = p.memberLogin ? await local(p, 'member-drafts', p.memberLogin) : undefined;
  const draftLogin = dir === memberDraft ? p.memberLogin : undefined;
  const name = basename(target);
  const id = name.replace(/\.md$/i, '');
  if ((dir !== drafts && dir !== memberDraft) || !isDraftId(id))
    throw new Error('请选择 当前项目草稿目录 或当前成员草稿目录 下的 Markdown 文件或 Skill 目录。');
  const file = await checked(dir, name);
  if (id === name && (await existingStat(file))?.isDirectory()) {
    return { id, draftLogin, file, entry: await checked(dir, name, 'SKILL.md'), skill: true };
  }
  const entry = await checked(dir, id === name ? name + '.md' : name);
  return { id, draftLogin, file: entry, entry, skill: false };
}
function describe(id: string, file: string, body: string): Draft {
  return { id, file, body, title: markdownTitle(body, id) };
}
async function boundDraft(p: Project, input: string) {
  const { id, file, entry, skill } = await draftPath(p, input);
  const draft = describe(id, file, decode(await readFile(entry)));
  if (skill) draft.attachmentHash = await attachmentHash(file);
  return draft;
}
export async function readDraft(projectDir: string, file: string) {
  return boundDraft(await binding(projectDir), file);
}
export async function saveDraft(projectDir: string, file: string, body: string, previous?: string) {
  if (typeof body !== 'string') throw new Error('草稿正文必须是文本。');
  const project = await binding(projectDir);
  const target = await draftPath(project, file || randomUUID());
  return locked(await submissionStateFile(project, target, 'lock'), async () => {
    if (previous !== undefined) {
      const current = decode(await readFile(target.entry));
      if (current !== previous && current !== body)
        throw Error('草稿已在其他位置更改。请保留你的编辑，重新载入草稿后再保存。');
    }
    await atomicWrite(target.entry, body);
    return describe(target.id, target.file, body);
  });
}
export async function trashDraft(
  projectDir: string,
  file: string,
  previous: string,
  trash: (path: string) => Promise<void>,
  previousAttachments?: string,
) {
  const project = await binding(projectDir);
  const target = await draftPath(project, file);
  await locked(await submissionStateFile(project, target, 'lock'), async () => {
    const current = await draftPath(project, file);
    if (current.file !== file) throw Error('草稿路径已变化，请刷新待分享列表。');
    const record = await readJson<Submission>(await submissionStateFile(project, current, 'receipt'));
    if (record?.repo === project.repo && record.number > 0) throw Error('这份草稿已分享，请刷新待分享列表。');
    await checkPendingSubmission(project, current);
    if (decode(await readFile(current.entry)) !== previous) throw Error('草稿内容已变化，请刷新后再删除。');
    if (current.skill && previousAttachments !== (await attachmentHash(current.file)))
      throw Error('Skill 附件已变化，请刷新后再删除。');
    await trash(current.file);
    // A recreated draft with this name needs fresh confirmation and a fresh publishing account.
    for (const kind of ['intent', 'preview'] as const)
      await rm(await submissionStateFile(project, current, kind), { force: true });
  });
}

/** Install a complete new draft atomically without replacing the member's edits. */
export async function createAssistantDraft(projectDir: string, id: string, body: string) {
  const project = await binding(projectDir);
  const target = await draftPath(project, id);
  return writeNewFile(target.entry, body);
}
async function* draftSources(
  p: Project,
  onlyId?: string,
  warnings?: string[],
  managedFiles?: ReadonlySet<string>,
) {
  const directories = [await local(p, 'drafts')];
  if (p.memberLogin) directories.push(await local(p, 'member-drafts', p.memberLogin));
  for (const dir of directories) {
    const files = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const f of files) {
      if (managedFiles?.has(join(dir, f.name))) continue;
      const id = f.name.replace(/\.md$/i, '');
      if (!isDraftId(id) && (f.name.toLowerCase().endsWith('.md') || f.isDirectory()))
        warnings?.push(
          f.name +
            '：请用英文、数字、短横线或下划线命名，中文标题可放在正文第一行。Markdown 文件也可在待分享页面预览导入。',
        );
      if (!isDraftId(id) || (onlyId !== undefined && id !== onlyId)) continue;
      if (f.isDirectory() && id === f.name) {
        try {
          const entry = await checked(dir, id, 'SKILL.md');
          if (!(await existingStat(entry))?.isFile()) {
            warnings?.push(f.name + '：目录缺少 SKILL.md。');
            continue;
          }
        } catch (error) {
          if (onlyId !== undefined) throw error;
          warnings?.push(f.name + '：' + String(error));
          continue;
        }
      } else if (!f.isFile() || id === f.name) continue;
      yield { id, draftLogin: dir === directories[1] ? p.memberLogin : undefined, file: join(dir, f.name) };
    }
  }
}

export async function listDrafts(
  projectDir: string,
  warnings?: string[],
  managedFiles?: ReadonlySet<string>,
) {
  const p = await binding(projectDir);
  const drafts: Draft[] = [];
  for await (const draft of draftSources(p, undefined, warnings, managedFiles)) {
    try {
      const record = await readJson<Submission>(await submissionStateFile(p, draft, 'receipt'));
      if (record?.repo === p.repo && record.number > 0) continue;
      const { entry } = await draftPath(p, draft.file);
      const bytes = await readFile(entry);
      const item = describe(draft.id, draft.file, decode(bytes));
      item.modifiedAt = (await lstat(entry)).mtime.toISOString();
      drafts.push(item);
    } catch (error) {
      const reason =
        (error as NodeJS.ErrnoException).code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
          ? '无法解码，请用编辑器另存为 UTF-8。'
          : '读取失败：' + (error instanceof Error ? error.message : String(error));
      warnings?.push(basename(draft.file) + '：' + reason);
    }
  }
  return drafts.sort((a, b) => a.title.localeCompare(b.title));
}

async function skillFiles(root: string) {
  const files: SkillFile[] = [];
  async function visit(prefix: string) {
    const dir = await checked(root, prefix);
    for (const name of (await readdir(dir)).sort()) {
      if (!validWikiSegment(name)) throw new Error('Skill 文件名无法在 Wiki 中保存：' + name);
      const path = prefix ? prefix + '/' + name : name;
      const file = await checked(root, path);
      const stat = await lstat(file);
      if (stat.isDirectory()) await visit(path);
      else if (stat.isFile())
        files.push({ path, mode: stat.mode & 0o100 ? '100755' : '100644', bytes: await readFile(file) });
      else throw new Error('Skill 只支持普通文件：' + path);
    }
  }
  await visit('');
  if (!files.length) return files;
  const [index, attributes] = await Promise.all([
    gitBytes(root, ['ls-files', '--stage', '-z', '--', '.']),
    gitBytes(root, ['check-attr', '-z', '--stdin', 'superwiki-executable'], {
      input: files.map((file) => file.path).join('\0') + '\0',
    }),
  ]);
  const modes = new Map<string, string>();
  for (const record of index.toString().split('\0')) {
    const match = /^(100644|100755) [a-f0-9]+ 0\t(.+)$/s.exec(record);
    if (match) modes.set(match[2], match[1]);
  }
  const values = attributes.toString().split('\0');
  for (let i = 0; i + 2 < values.length; i += 3) {
    if (values[i + 2] === 'set') modes.set(values[i], '100755');
    if (values[i + 2] === 'unset') modes.set(values[i], '100644');
  }
  for (const file of files) file.mode = modes.get(file.path) ?? file.mode;
  return files;
}
// The editor may save SKILL.md between opening the draft and confirming deletion.
async function attachmentHash(file: string) {
  const attachments = (await skillFiles(file)).filter((f) => f.path !== 'SKILL.md');
  return digest(JSON.stringify(attachments.map((f) => [f.path, f.mode, digest(f.bytes)])));
}
export async function readSelection(p: Project, input: string) {
  const target = await draftPath(p, input);
  if (!validWikiSegment(target.id)) throw Error('草稿名无法在 Wiki 中保存，请重命名：' + target.id);
  const files = target.skill
    ? await skillFiles(target.file)
    : [{ path: '', mode: '100644', bytes: await readFile(target.entry) }];
  const entry = target.skill ? files.find((f) => f.path === 'SKILL.md') : files[0];
  if (!entry) throw new Error('Skill 目录缺少 SKILL.md。');
  const body = decode(entry.bytes);
  if (!body.trim()) throw new Error('草稿为空，请先补充可分享的经验。');
  const manifest = files.map((f) => {
    let text: string | undefined;
    try {
      if (!f.bytes.includes(0)) text = decode(f.bytes);
    } catch {
      /* Binary attachment. */
    }
    return { path: f.path, mode: f.mode, size: f.bytes.length, hash: digest(f.bytes), text };
  });
  const preview: Preview = {
    ...describe(target.id, target.file, body),
    projectDir: p.projectDir,
    projectId: p.projectId,
    repo: p.repo,
    hash: target.skill
      ? digest(JSON.stringify(manifest.map((f) => [f.path, f.mode, f.hash])))
      : digest(entry.bytes),
    ...(target.skill ? { files: manifest } : {}),
  };

  return { preview, files };
}
// Both local source directories publish into the same per-account branch namespace.
export async function checkDraftIdentity(p: Project, draft: Preview, login: string) {
  checkMemberLogin(p.memberLogin, login);
  const account = login.toLowerCase();
  for await (const other of draftSources(p, draft.id)) {
    if (other.file !== draft.file && (!other.draftLogin || other.draftLogin === account)) {
      if ((await realpath(other.file)) === (await realpath(draft.file))) continue;
      throw Error('两份草稿使用同一投稿标识，请先为其中一份改名：' + draft.file + '、' + other.file);
    }
  }
  // The other source may already have been removed after a successful or interrupted publish.
  if (account === p.memberLogin) {
    const drafts = await local(p, 'drafts');
    const other = { id: draft.id, draftLogin: dirname(draft.file) === drafts ? account : undefined };
    const intent = await readJson<{ repo: string; login: string }>(
      await submissionStateFile(p, other, 'intent'),
    );
    const record = await readJson<Submission>(await submissionStateFile(p, other, 'receipt'));
    if (
      (intent?.repo === p.repo && intent.login.toLowerCase() === account) ||
      (record?.repo === p.repo && record.login.toLowerCase() === account)
    )
      throw Error('另一来源的草稿已使用投稿标识 ' + draft.id + '，请先为当前草稿改名。');
  }
}

export function submissionDescription(draft: Preview, login: string) {
  if (draft.id.toLowerCase() === 'index') throw Error('index.md 用于成员首页，请给经验换一个文件名。');
  const path = memberDirectory(draft.projectId, login) + '/' + draft.id + (draft.files ? '' : '.md');
  return {
    login,
    title: draft.title.slice(0, 240),
    path,
    body: '来自成员的草稿 `' + path + '`。请将原始材料归档到此成员的目录。',
  };
}

export async function preview(projectDir: string, file: string) {
  const project = await binding(projectDir);
  return boundPreview(project, file);
}

export async function localDraftPreview(project: Project, file: string) {
  const { preview } = await readSelection(project, file);
  if (project.memberLogin) preview.pr = submissionDescription(preview, project.memberLogin);
  return preview;
}

async function boundPreview(project: Project, file: string) {
  const { preview } = await readSelection(project, file);
  if (!preview.files && preview.body.trim().replace(/\r\n/g, '\n') === exampleDraftBody.trim())
    throw Error('请先填写经验模板中的实际做法与验证结果，再预览分享。');
  const login = await currentLogin().catch(() => project.memberLogin);
  if (login) {
    await checkDraftIdentity(project, preview, login);
    preview.pr = submissionDescription(preview, login);
  }
  return preview;
}

/** Remember the exact selection shown by this CLI invocation, across processes. */
export async function previewForPublish(projectDir: string, file: string) {
  const project = await binding(projectDir);
  const path = await draftPath(project, file);
  return locked(await submissionStateFile(project, path, 'lock'), async () => {
    const preview = await boundPreview(project, file);
    const { repo, file: selected, hash } = preview;
    await writeJson(await submissionStateFile(project, path, 'preview'), {
      repo,
      file: selected,
      hash,
      pr: preview.pr,
    });
    return preview;
  });
}
