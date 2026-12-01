import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig, type UserConfig } from 'electron-vite';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const here = import.meta.dirname;
const { build } = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8'));
const root = path.resolve(here, '../..');
const dist = path.join(here, 'dist');
const nonce = randomBytes(18).toString('base64');

const config: UserConfig = {
  main: {
    define: {
      SUPERWIKI_RELEASE_REPO: JSON.stringify(build.win.publish.owner + '/' + build.win.publish.repo),
      SUPERWIKI_APP_ID: JSON.stringify(build.appId),
      SUPERWIKI_PRODUCT_NAME: JSON.stringify(build.productName),
    },
    ssr: { resolve: { conditions: ['superwiki-source', ...defaultServerConditions] } },
    build: {
      outDir: path.join(dist, 'main'),
      externalizeDeps: false,
      rollupOptions: {
        external: ['electron-updater'],
        input: {
          main: path.join(here, 'src/main/index.ts'),
        },
        output: { format: 'es', entryFileNames: '[name].mjs' },
      },
    },
    plugins: [
      {
        name: 'superwiki-distribution-assets',
        writeBundle() {
          execFileSync(process.execPath, [
            path.join(root, 'apps/cli/scripts/build.mjs'),
            path.join(dist, 'main/cli'),
          ]);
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
    resolve: { conditions: ['superwiki-source', ...defaultClientConditions] },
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
};

export default defineConfig(({ command }) => {
  // Electron 45 installs its binary on first use. electron-vite 5 reads path.txt directly.
  if (command === 'serve') process.env.ELECTRON_EXEC_PATH ??= createRequire(import.meta.url)('electron');
  return config;
});
