import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

const shim = fileURLToPath(new URL('./test/selfhost/shim.ts', import.meta.url));

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'], environment: 'node' },
      },
      {
        plugins: [
          cloudflareTest(async () => ({
            main: './worker/src/index.ts',
            wrangler: { configPath: './wrangler.jsonc' },
            miniflare: {
              // Tests enable the local identity explicitly; .dev.vars is not required.
              bindings: { LOCAL_TEST_IDENTITY: 'enabled', TEST_MIGRATIONS: await readD1Migrations('./migrations') },
            },
          })),
        ],
        test: { name: 'worker', include: ['test/worker/**/*.test.ts'], setupFiles: ['./test/worker/apply-migrations.ts'] },
      },
      {
        // The same server tests again, on the self-hosted edition's SQLite file and folder.
        resolve: { alias: { 'cloudflare:workers': shim, 'cloudflare:test': shim } },
        test: { name: 'selfhost', include: ['test/worker/**/*.test.ts', 'test/selfhost/**/*.test.ts'], environment: 'node' },
      },
    ],
  },
});
