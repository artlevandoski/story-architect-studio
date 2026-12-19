import { cpSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { licenses } from './scripts/licenses.ts';
import { release } from './scripts/release.ts';

// Builds the self-hosted edition into dist-selfhost: the web app (client/), then
// with --ssr the server as one file (server.js) and the migrations beside it.
// No Cloudflare tooling is involved.
export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react(), ...(isSsrBuild ? [{ name: 'finish-folder', closeBundle() { cpSync('migrations', 'dist-selfhost/migrations', { recursive: true }); writeFileSync('dist-selfhost/client/licenses.txt', licenses()); writeFileSync('dist-selfhost/package.json', '{ "type": "module" }\n'); } }] : [])],
  define: { __RELEASE__: JSON.stringify(release()) },
  publicDir: isSsrBuild ? false : 'public',
  ssr: { noExternal: true, target: 'node' },
  build: isSsrBuild
    ? {
        outDir: 'dist-selfhost', emptyOutDir: false, target: 'node24',
        rollupOptions: { output: { entryFileNames: 'server.js' } },
      }
    : { outDir: 'dist-selfhost/client', emptyOutDir: true },
}));
