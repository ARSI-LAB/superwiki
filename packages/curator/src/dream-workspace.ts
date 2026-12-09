import { appendFile, chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tool, type AgentTools, checkWikiPath, git, gitBytes } from '@superwiki/core';
import { redactExperienceText } from '@superwiki/collector';
import { runCodex } from './agent.js';
import { formalPath, actionPath } from './dream-paths.js';
import { parseDreamAction } from './dream-actions.js';
import { evidenceAt } from './dream-evidence.js';
import { dreamingInstructions, visibleSource } from './dream-material.js';
import type { TeamTask } from './team-agent.js';

function position(input: string, fallback: number, limit: number) {
  if (!input) return fallback;
  const n = Number(input);
  if (!Number.isSafeInteger(n) || n < 1) throw Error('页码和行号从 1 开始。');
  return Math.min(n, limit);
}
async function localPath(dir: string, path: string) {
  checkWikiPath(path, new Map());
  let current = dir;
  for (const part of path.split('/')) {
    current = join(current, part);
    const st = await lstat(current).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (st?.isSymbolicLink()) throw Error('仅支持普通文件。');
  }
  return current;
}
export async function dreamTools(dir: string, task: TeamTask, materials: Map<string, string>) {
  const { projectId: project, base } = task;
  const names = new Set(
    (await git(dir, ['ls-tree', '-rz', '--name-only', base, '--', project, 'format.md']))
      .split('\0')
      .filter((p) => visibleSource(project, p)),
  );
  for (const p of materials.keys()) names.add(p);
  async function contents(path: string, revision = '') {
    checkWikiPath(path, new Map());
    if (!revision && materials.has(path)) return Buffer.from(materials.get(path)!);
    if (!(visibleSource(project, path) || (!revision && actionPath(path)))) throw Error('超出项目可读范围。');
    if (!revision) return readFile(await localPath(dir, path));
    if (
      !/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(revision) ||
      (await git(dir, ['merge-base', revision, base])) !== revision
    )
      throw Error('只能读取本轮基线的历史提交。');
    const row = await git(dir, ['ls-tree', revision, '--', path]);
    if (!/^100(?:644|755) blob /.test(row)) throw Error('该历史版本没有这个普通文件。');
    return gitBytes(dir, ['show', revision + ':' + path]);
  }
  function writable(path: string) {
    if (!formalPath(project, path) && !actionPath(path))
      throw Error('只能修改本项目正式知识、索引和临时待办。');
  }
  async function write(path: string, bytes: Buffer) {
    writable(path);
    const dest = await localPath(dir, path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
    names.add(path);
    return path;
  }
  const checkEvidence = evidenceAt(dir, task.repo, project, base);
  const discussionUrls = new Set(
    [...materials]
      .filter(([p]) => p.startsWith('discussions/'))
      .flatMap(([, v]) =>
        v.split('\n').filter((l) => l.startsWith('https://github.com/' + task.repo + '/issues/')),
      ),
  );
  return {
    list_files: tool(
      '按路径列目录，每页 160 项。空前缀列全项目。',
      { prefix: '路径前缀，可空', page: '页码，可空' },
      ({ prefix, page }) => {
        const paths = [...names].filter((p) => p.startsWith(prefix)).sort(),
          start = (position(page, 1, Number.MAX_SAFE_INTEGER) - 1) * 160;
        return { total: paths.length, paths: paths.slice(start, start + 160) };
      },
    ),
    search_files: tool(
      '在路径和 Markdown 正文中查找关键词，返回匹配的路径、行号和短引。',
      { query: '搜索原文', prefix: '限制目录，可空', page: '页码，可空' },
      async ({ query, prefix, page }) => {
        if (!query.trim()) throw Error('请提供查询词。');
        const hits: { path: string; line: number; text: string }[] = [];
        const start = (position(page, 1, Number.MAX_SAFE_INTEGER) - 1) * 60;
        for (const path of [...names].sort()) {
          if (!path.startsWith(prefix) || !path.endsWith('.md')) continue;
          const lines = redactExperienceText((await contents(path)).toString()).split('\n');
          for (let i = 0; i < lines.length; i++)
            if (
              lines[i]!.toLowerCase().includes(query.toLowerCase()) ||
              (i === 0 && path.toLowerCase().includes(query.toLowerCase()))
            ) {
              hits.push({ path, line: i + 1, text: lines[i]!.slice(0, 400) });
              if (hits.length > start + 60) return { more: true, hits: hits.slice(start, start + 60) };
            }
        }
        return { more: false, hits: hits.slice(start) };
      },
    ),
    file_history: tool(
      '列出修改过本项目来源或正式页面的固定提交，可分页并用 read_file 查看当时正文。',
      { path: '当前或历史路径', page: '页码，可空' },
      async ({ path, page }) => {
        checkWikiPath(path, new Map());
        if (!visibleSource(project, path)) throw Error('超出项目可读范围。');
        const skip = (position(page, 1, 100000) - 1) * 40;
        const rows = await git(dir, [
          '--literal-pathspecs',
          'log',
          '--follow',
          '--skip=' + skip,
          '--max-count=40',
          '--format=%H %as',
          base,
          '--',
          path,
        ]);
        return rows ? rows.split('\n') : [];
      },
    ),
    read_file: tool(
      '分页读原件、旧页、历史提交、讨论和本轮文件。行号对应原文件。',
      {
        path: '完整路径',
        revision: '完整历史提交，当前工作内容留空',
        start: '第一行，可空',
        count: '行数，最多 240，可空',
      },
      async ({ path, revision, start, count }) => {
        const lines = redactExperienceText((await contents(path, revision)).toString())
          .replace(/\r/g, '')
          .split('\n');
        const offset = position(start, 1, Number.MAX_SAFE_INTEGER) - 1;
        return {
          path,
          start: offset + 1,
          total: lines.length,
          lines: lines.slice(offset, offset + position(count, 100, 240)),
        };
      },
    ),
    write_file: tool(
      '写入正式知识，或登记由程序在校验后创建或续办的求证或裁决 Issue。',
      {
        path: '正式文件完整路径，或 questions/<主题>.md、conflicts/<主题>.md。待办主题用小写字母、数字和连字符，同一问题沿用原路径。',
        body: '完整 Markdown。待办以一级标题写明问题。求证写明待补测的事实，附可核对的 Markdown 来源链接。裁决用二级标题「双方观察」「来源」「选项」「受影响页面」分别列清单。观察、不同来源链接和选项各至少两项，受影响页面每项只写项目内正式 Markdown 完整路径。',
      },
      async ({ path, body }) => {
        if (!path.endsWith('.md') || !body.trim() || body !== redactExperienceText(body))
          throw Error('请写入可分享的 Markdown 正文。');
        if (actionPath(path))
          await parseDreamAction(
            path,
            body,
            project,
            async (url) => discussionUrls.has(url) || (await checkEvidence(url)),
          );
        return write(path, Buffer.from(body.trimEnd() + '\n'));
      },
      false,
    ),
    copy_file: tool(
      '从本项目复制完整 Skill 文件或移动页面的原件，保留源文件执行权限。移动后另用 delete_file。',
      { from: '当前版本的源路径', to: '正式知识路径' },
      async ({ from, to }) => {
        if (!visibleSource(project, from) || !formalPath(project, to) || !names.has(from))
          throw Error('复制路径超出项目。');
        const bytes = await contents(from);
        await write(to, bytes);
        const mode = (await git(dir, ['ls-files', '--stage', '--', from])).slice(0, 6);
        if (mode === '100755') {
          await chmod(await localPath(dir, to), 0o755);
          await git(dir, ['add', '--chmod=+x', '--', to]);
        }
        return to;
      },
      false,
    ),
    delete_file: tool(
      '删除正式知识文件或本轮待办；移动时先复制并修正索引。',
      { path: '完整路径' },
      async ({ path }) => {
        writable(path);
        await rm(await localPath(dir, path));
        names.delete(path);
        return path;
      },
      false,
    ),
  };
}

export async function runDreamAgent(
  dir: string,
  task: TeamTask,
  materials: Map<string, string>,
  audit?: string,
  inspect?: () => Promise<unknown>,
) {
  const tools: AgentTools = await dreamTools(dir, task, materials);
  if (inspect)
    tools.check_changes = tool('核对实际 Git 差异、来源、导航和待办。修正报告的问题后再结束。', {}, inspect);
  if (audit) {
    for (const [name, entry] of Object.entries(tools)) {
      const call = entry.call.bind(entry);
      entry.call = async (args) => {
        const safe = Object.fromEntries(
          Object.entries(args)
            .filter(([key]) => key !== 'body')
            .map(([key, value]) => [key, redactExperienceText(String(value)).slice(0, 500)]),
        );
        await appendFile(join(audit, 'operations.jsonl'), JSON.stringify({ name, ...safe }) + '\n');
        return call(args);
      };
    }
  }
  const result = await runCodex<{ status: string; summary: string }>(
    (await dreamingInstructions()) +
      '\n\n本轮使用 SuperWiki 工作区工具。用 list_files、search_files、read_file、file_history 查阅输入和依据，' +
      '用 write_file、copy_file、delete_file 编辑正式文件及裁决材料。read_file 的当前版本 revision 留空。' +
      '用 check_changes 核对 Git 差异、来源和导航。已有讨论可在 discussions/ 查阅。' +
      '本轮无法通过 gh 创建或回复求证 Issue，把新的待求证事项写入 summary，并暂缓收录相关结论。',
    {
      status: { type: 'string', enum: ['completed', 'tool_error'] },
      summary: { type: 'string' },
    },
    task,
    tools,
    { timeout: 15 * 60_000 },
  );
  if (result.status !== 'completed' || !result.summary?.trim())
    throw Error('团队 Agent 本轮受阻：' + redactExperienceText(result.summary || '结果无效'));
  return redactExperienceText(result.summary);
}
