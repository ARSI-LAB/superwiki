import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export { writeJson as storeJson } from '@superwiki/core';

export function digest(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
export async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}
