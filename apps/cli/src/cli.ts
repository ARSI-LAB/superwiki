import { fileURLToPath } from 'node:url';
const jsonOutput = process.argv.slice(2).includes('--json');
// A CLI consumer can parse the entire error stream as one JSON document.
if (jsonOutput) process.removeAllListeners('warning');
process.env.SUPERWIKI_CLI_ROOT ??= fileURLToPath(new URL('../', import.meta.url));
process.env.SUPERWIKI_ASSETS_DIR ??= fileURLToPath(new URL('./assets/', import.meta.url));
process.env.SUPERWIKI_CURATOR_ENTRY ??= fileURLToPath(new URL('./curator.js', import.meta.url));
try {
  const { main } = await import('./main.js');
  await main(process.argv.slice(2));
} catch (cause) {
  const error = cause instanceof Error ? cause.message : String(cause);
  console.error(jsonOutput ? JSON.stringify({ error }) : `SuperWiki · ${error}`);
  process.exitCode = 1;
}
