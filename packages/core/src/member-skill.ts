import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { assetsRoot } from './adapters.js';
import {
  atomicWrite,
  binding,
  locked,
  checked,
  maybeRead,
  readJson,
  writeJson,
  writeNewFile,
} from './local.js';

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

export async function projectSkillStatus(dir: string) {
  const { projectDir } = await binding(dir);
  const { files, conflicts } = await skillFiles(projectDir);
  return {
    conflicts,
    comparisons: await Promise.all(
      files
        .filter((f) => f.custom && f.existing)
        .map(async (f) => ({
          patch: await new Promise<string>((resolve, reject) => {
            execFile(
              'git',
              [
                'diff',
                '--no-index',
                '--no-ext-diff',
                '--no-textconv',
                '--no-color',
                '--',
                f.target,
                join(assetsRoot(), 'skills/superwiki', f.name),
              ],
              (error, stdout) => {
                if (error && error.code !== 1) return reject(error);
                const at = stdout.indexOf('\n@@');
                resolve(at < 0 ? '' : stdout.slice(at + 1));
              },
            );
          }),
          name: f.name,
          current: f.existing!.toString('utf8'),
          distributed: f.contents.toString('utf8'),
          hash: hash(f.existing!),
        })),
    ),
    installed: files.some((file) => file.existing !== null),
    needsInstall: files.some((file) => !file.existing || (file.changed && !file.custom)),
  };
}

export async function installProjectSkill(dir: string, replacements: { name: string; hash: string }[] = []) {
  const lock = await checked(dir, '.superwiki/state/join.lock');
  return locked(lock, async () => {
    const { projectDir } = await binding(dir);
    const { files } = await skillFiles(projectDir);
    for (const replace of replacements) {
      const file = files.find((f) => f.name === replace.name && f.custom);
      if (!file?.existing || hash(file.existing) !== replace.hash)
        throw Error('本地 Skill 已变化，请重新打开设置后比较。');
      const backup = await checked(
        projectDir,
        '.superwiki/state/skill-backups',
        replace.hash,
        basename(file.name),
      );
      await writeNewFile(backup, file.existing);
      if (!(await maybeRead(file.target))?.equals(file.existing))
        throw Error('本地 Skill 刚刚变化，请重新比较。');
      await atomicWrite(file.target, file.contents);
    }
    await installMemberSkill(projectDir, true);
    return projectSkillStatus(projectDir);
  });
}
