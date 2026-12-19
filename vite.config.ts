import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { release } from './scripts/release.ts';

/**
 * The Cloudflare plugin copies .dev.vars into the build output for `vite preview`.
 * .dev.vars holds the local test identity switch, so it must never appear in a
 * build artifact. Use `npm run dev` for local work.
 */
function stripDevVars(): Plugin {
  return {
    name: 'strip-dev-vars',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const name of Object.keys(bundle)) {
        if (name === '.dev.vars' || name.endsWith('/.dev.vars')) delete bundle[name];
      }
    },
  };
}

// One command (`npm run dev`) serves the React app and the Worker API together,
// with D1 emulated locally under .wrangler/state. No remote bindings are used.
export default defineConfig({
  plugins: [react(), cloudflare({ remoteBindings: false }), stripDevVars()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  define: { __RELEASE__: JSON.stringify(release()) },
});
