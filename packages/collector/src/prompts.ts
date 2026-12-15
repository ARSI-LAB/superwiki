import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assetsRoot } from '@superwiki/core';

declare const SUPERWIKI_COLLECTOR_PROMPTS: Record<string, string>;

export async function collectorPrompt(name: string) {
  if (typeof SUPERWIKI_COLLECTOR_PROMPTS !== 'undefined' && SUPERWIKI_COLLECTOR_PROMPTS[name])
    return SUPERWIKI_COLLECTOR_PROMPTS[name];
  return readFile(join(assetsRoot(), 'collector', name), 'utf8');
}
