import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assetsRoot } from './adapters.js';
import { atomicWrite, checked, maybeRead, readJson, writeJson, writeNewFile } from './local.js';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function skillFiles(root: string) {
  const source = join(assetsRoot(), 'skills/superwiki');
  const manifest = await checked(root, '.superwiki/state/skill-files.json');
  const previous = (await readJson<Record<string, string>>(manifest)) ?? {};
  const files = [];
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const target = await checked(root, '.agents/skills/superwiki', entry.name);
    const contents = await readFile(join(source, entry.name));
    const existing = await maybeRead(target);
    const changed = existing !== null && !existing.equals(contents);
    const custom = changed && hash(existing) !== previous[entry.name];
    files.push({ name: entry.name, target, contents, existing, changed, custom });
  }
  const conflicts = files.filter((file) => file.custom).map((file) => file.name);
  return { manifest, previous, files, conflicts };
}

export async function inspectMemberSkill(root: string, keepLocal = true) {
  const { conflicts } = await skillFiles(root);
  if (!keepLocal) requireManagedSkill(conflicts);
  return conflicts;
}

function requireManagedSkill(conflicts: string[]) {
  if (conflicts.length)
    throw Error(
      '本地成员 Skill 有独立修改：' +
        conflicts.join('、') +
        '。如需保留这些文件，在 project join 命令中加入 --keep-local-skill。',
    );
}

export async function installMemberSkill(root: string, keepLocal: boolean) {
  // Recheck after synchronization, under the checkout's join lock.
  const { manifest, previous, files, conflicts } = await skillFiles(root);
  if (!keepLocal) requireManagedSkill(conflicts);
  const installed: Record<string, string> = {};
  for (const file of files) {
    if (file.custom) {
      if (previous[file.name]) installed[file.name] = previous[file.name]!;
      continue;
    }
    if (!file.existing) {
      if (!(await writeNewFile(file.target, file.contents)))
        throw Error('本地 Skill 文件刚刚发生变化，请重新连接。');
    } else if (file.changed) {
      if (!(await maybeRead(file.target))?.equals(file.existing))
        throw Error('本地 Skill 文件刚刚发生变化，请重新连接。');
      await atomicWrite(file.target, file.contents);
    }
    installed[file.name] = hash(file.contents);
  }
  await writeJson(manifest, installed);
  return conflicts;
}
