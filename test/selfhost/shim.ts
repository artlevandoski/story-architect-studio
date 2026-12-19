// Runs test/worker against the self-hosted edition: stands in for the
// "cloudflare:workers" and "cloudflare:test" modules those tests import.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import worker from '../../worker/src/index';
import { Database } from '../../selfhost/src/database';
import { FileStore } from '../../selfhost/src/files';
import { migrate } from '../../selfhost/src/migrate';

const dir = mkdtempSync(join(tmpdir(), 'sas-selfhost-test-'));
const db = new Database(join(dir, 'studio.sqlite'));
migrate(db, 'migrations', join(dir, 'copies'));
afterAll(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

export const env = { DB: db.binding, MEDIA: new FileStore(join(dir, 'media')).binding, LOCAL_TEST_IDENTITY: 'enabled', TEST_MIGRATIONS: [] };
export const exports = { default: { fetch: (r: Request) => worker.fetch(r, env as never) } };
export const applyD1Migrations = async () => undefined;
