import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const here = import.meta.dirname;
const root = path.resolve(here, '../..');
const dist = path.join(here, 'dist');
const nonce = randomBytes(18).toString('base64');

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@superwiki/core': path.join(root, 'packages/core/src/index.ts'),
        '@superwiki/curator': path.join(root, 'packages/curator/src/index.ts'),
      },
    },
    build: {
      outDir: path.join(dist, 'main'),
      externalizeDeps: false,
      rollupOptions: {
        input: {
          main: path.join(here, 'src/main/index.ts'),
          curator: path.join(root, 'packages/curator/src/run.ts'),
        },
        output: { format: 'es', entryFileNames: '[name].mjs' },
      },
    },
    plugins: [
      {
        name: 'superwiki-distribution-assets',
        async writeBundle() {
          execFileSync(process.execPath, [
            path.join(root, 'apps/cli/scripts/build.mjs'), path.join(dist, 'main/cli'),
          ]);
          for (const item of ['wiki-template', 'skills/superwiki', 'curator']) {
            await cp(path.join(root, 'assets', item), path.join(dist, 'main/assets', item), {
              recursive: true,
            });
          }
        },
      },
    ],
  },
  preload: {
    build: {
      outDir: path.join(dist, 'preload'),
      rollupOptions: {
        input: { preload: path.join(here, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: path.join(here, 'src/renderer'),
    server: { host: '127.0.0.1' },
    build: { outDir: path.join(dist, 'renderer'), emptyOutDir: true, minify: true },
    plugins: [
      react(),
      tailwind(),
      {
        name: 'superwiki-dev-csp',
        apply: 'serve',
        config: () => ({ html: { cspNonce: nonce } }),
        transformIndexHtml(html) {
          return html
            .replace("script-src 'self'", "script-src 'self' 'nonce-" + nonce + "'")
            .replace("style-src 'self'", "style-src 'self' 'nonce-" + nonce + "'")
            .replace("default-src 'none'", "default-src 'none'; connect-src 'self'");
        },
      },
    ],
  },
});
