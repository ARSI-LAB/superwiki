import { git, gitBytes } from '@superwiki/core';
import { InvalidDecision } from './agent.js';

export const memoryPath = 'curator/memory.md';
const maxBytes = 120_000;

export async function readMemory(dir: string, commit: string) {
  const entry = await git(dir, ['ls-tree', '-l', commit, '--', memoryPath]);
  if (!entry) throw new InvalidDecision('团队仓库缺少 ' + memoryPath + '，请恢复团队整理手册。');
  const blob = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t/.exec(entry);
  if (!blob || Number(blob[2]) > maxBytes)
    throw new InvalidDecision(memoryPath + ' 需要是 120 KB 以内的 UTF-8 Markdown 文件。');
  const bytes = await gitBytes(dir, ['cat-file', 'blob', blob[1]]);
  try {
    return { oid: blob[1], body: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    throw new InvalidDecision(memoryPath + ' 使用了无效的 UTF-8 编码。');
  }
}
