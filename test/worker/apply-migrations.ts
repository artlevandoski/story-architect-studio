import { applyD1Migrations, env } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env { DB: D1Database; MEDIA: R2Bucket; LOCAL_TEST_IDENTITY: string; TEST_MIGRATIONS: import('cloudflare:test').D1Migration[] }
  }
}

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
