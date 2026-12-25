import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { OwnerSignIn } from '../../selfhost/src/auth';
import { Database } from '../../selfhost/src/database';
import { FileStore } from '../../selfhost/src/files';
import { dailyCopy, migrate, migrationFiles } from '../../selfhost/src/migrate';
import { untilNextRun } from '../../selfhost/src/schedule';
import { requestUrl, Studio } from '../../selfhost/src/server';

const root = mkdtempSync(join(tmpdir(), 'sas-selfhost-server-'));
const open: { close(): unknown }[] = [];
afterAll(async () => { for (const o of open) await o.close(); rmSync(root, { recursive: true, force: true }); });
const client = join(root, 'client');
mkdirSync(join(client, 'assets'), { recursive: true });
writeFileSync(join(client, 'index.html'), '<!doctype html><title>app</title>');
writeFileSync(join(client, 'assets', 'a.js'), '1');
const PASSWORD = 'correct horse battery';

let n = 0;
async function studio(data = join(root, `data-${++n}`)) {
  const s = new Studio({ data, client, migrations: 'migrations' });
  open.push(s);
  await new Promise<void>((ok) => s.server.listen(0, '127.0.0.1', ok));
  const port = (s.server.address() as AddressInfo).port;
  /** Raw HTTP, so Host, Origin and cookies are exactly what the test says. */
  const call = (method: string, path: string, o: { body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {}) =>
    new Promise<{ status: number; headers: Record<string, any>; text: string; body: any; cookie: string }>((ok, fail) => {
      const payload = o.raw ?? (o.body === undefined ? undefined : Buffer.from(JSON.stringify(o.body)));
      const r = httpRequest({ host: '127.0.0.1', port, method, path, headers: {
        ...(o.body === undefined ? {} : { 'content-type': 'application/json' }), ...(payload ? { 'content-length': String(payload.length) } : {}), ...o.headers } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d) => parts.push(d)).on('end', () => {
          const text = Buffer.concat(parts).toString();
          let body; try { body = JSON.parse(text); } catch { body = null; }
          ok({ status: res.statusCode!, headers: res.headers, text, body, cookie: String(res.headers['set-cookie'] ?? '') });
        });
      });
      r.on('error', fail);
      r.end(payload);
    });
  const setup = async () => (await call('POST', '/api/auth/setup', { body: { name: 'Robin', password: PASSWORD } })).cookie.split(';')[0]!;
  return { s, call, setup, data };
}

describe('self-hosted server', () => {
  it('refuses everything until the owner is set up, then opens one studio', async () => {
    const { call, data } = await studio();
    expect((await call('GET', '/healthz')).text).toBe('ok');
    expect((await call('GET', '/api/session', { headers: { 'x-test-user': 'tester-a' } })).status).toBe(401);
    expect((await call('GET', '/api/auth/status')).body).toMatchObject({ signIn: 'owner', setup: true, setupOpen: true });
    expect((await call('POST', '/api/auth/setup', { body: { name: 'Robin', password: 'short' } })).status).toBe(400);
    const made = await call('POST', '/api/auth/setup', { body: { name: 'Robin', password: PASSWORD } });
    expect(made.status).toBe(200);
    expect(made.cookie).toMatch(/HttpOnly; SameSite=Lax/);
    expect(made.cookie).not.toMatch(/Secure/);
    // Nobody can set it up again.
    expect((await call('POST', '/api/auth/setup', { body: { name: 'Eve', password: PASSWORD } })).status).toBe(409);
    const cookie = made.cookie.split(';')[0]!;
    const session = (await call('GET', '/api/session', { headers: { cookie } })).body;
    expect(session).toMatchObject({ identity: 'owner', environment: 'self-hosted', signOutUrl: null, user: { displayName: 'Robin' } });
    expect(session.workspaces).toHaveLength(1);
    expect((await call('GET', `/api/w/${session.workspaces[0].id}/projects`, { headers: { cookie } })).body).toEqual([]);
    expect(readdirSync(data)).toEqual(expect.arrayContaining(['studio.sqlite', 'sign-in.sqlite']));
  });

  it('signs in, limits wrong passwords, signs out, and changing the password ends other sessions', async () => {
    const { call, setup } = await studio();
    const first = await setup();
    expect((await call('POST', '/api/auth/sign-in', { body: { password: 'wrong password here' } })).status).toBe(403);
    const second = (await call('POST', '/api/auth/sign-in', { body: { password: PASSWORD } })).cookie.split(';')[0]!;
    const status = async (cookie: string) => (await call('GET', '/api/session', { headers: { cookie } })).status;
    expect([await status(first), await status(second)]).toEqual([200, 200]);

    const changed = await call('POST', '/api/auth/password', { headers: { cookie: second }, body: { current: PASSWORD, next: 'another long password' } });
    expect(changed.status).toBe(200);
    expect([await status(first), await status(second), await status(changed.cookie.split(';')[0]!)]).toEqual([401, 401, 200]);
    expect((await call('POST', '/api/auth/password', { body: { current: PASSWORD, next: 'another long password' } })).status).toBe(401);

    const third = changed.cookie.split(';')[0]!;
    await call('POST', '/api/auth/sign-out', { headers: { cookie: third }, body: {} });
    expect(await status(third)).toBe(401);

    const tries = await Promise.all(Array.from({ length: 12 }, () => call('POST', '/api/auth/sign-in', { body: { password: PASSWORD } })));
    expect(tries.filter((t) => t.status === 403)).toHaveLength(10);
    expect(tries.filter((t) => t.status === 429)).toHaveLength(2);
    expect((await call('POST', '/api/auth/sign-in', { body: { password: 'another long password' } })).status).toBe(429);
  }, 30_000);

  it('refuses writes from other sites, and works behind an HTTPS proxy', async () => {
    const { call, setup } = await studio();
    const cookie = await setup();
    const ws = (await call('GET', '/api/session', { headers: { cookie } })).body.workspaces[0].id;
    const add = (headers: Record<string, string>) => call('POST', `/api/w/${ws}/items`, {
      headers: { cookie, 'idempotency-key': crypto.randomUUID(), ...headers }, body: { id: crypto.randomUUID(), kind: 'idea', title: 'x' },
    });
    expect((await add({ host: 'studio.example.com', origin: 'https://evil.example' })).status).toBe(403);
    expect((await add({ host: 'studio.example.com', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await add({ host: 'studio.example.com', origin: 'https://studio.example.com', 'x-forwarded-proto': 'https' })).status).toBe(201);
    expect((await add({ host: 'studio.example.com', origin: 'https://studio.example.com' })).status).toBe(201); // a proxy that sends no scheme
    expect((await add({ host: 'tower:8080', origin: 'http://tower:8080' })).status).toBe(201);
    expect((await call('POST', '/api/auth/sign-in', { headers: { host: 'studio.example.com', origin: 'https://evil.example' }, body: { password: PASSWORD } })).status).toBe(403);
    const https = await call('POST', '/api/auth/sign-in', { headers: { host: 'studio.example.com', origin: 'https://studio.example.com' }, body: { password: PASSWORD } });
    expect(https.cookie).toMatch(/; Secure/);
    expect(requestUrl({ host: 'tower' }, '//evil.example/api').host).toBe('tower');
  });

  it('serves the app for its pages, never files outside it, and refuses large bodies', async () => {
    const { call, setup } = await studio();
    expect((await call('GET', '/projects/abc')).text).toContain('<title>app');
    expect((await call('GET', '/')).headers['cache-control']).toBe('no-cache');
    expect((await call('GET', '/assets/a.js')).headers['cache-control']).toContain('immutable');
    expect((await call('GET', '/assets/missing.js')).status).toBe(404);
    for (const p of ['/../data-1/studio.sqlite', '/%2e%2e/data-1/studio.sqlite', '/..%5cdata-1%5cstudio.sqlite']) expect((await call('GET', p)).text).toContain('<title>app');
    expect((await call('POST', '/')).status).toBe(405);
    expect((await call('PUT', '/api/me/avatar', { raw: Buffer.alloc(10) })).status).toBe(401);
    const cookie = await setup();
    expect((await call('POST', '/api/auth/sign-in', { body: { password: 'x'.repeat(5000) } })).status).toBe(413);
    expect((await call('PUT', '/api/me/avatar', { raw: Buffer.alloc(300 * 1024), headers: { cookie } })).status).toBe(413);
  });

  it('keeps work across a restart and runs a missed daily check', async () => {
    const one = await studio();
    const cookie = await one.setup();
    const ws = (await one.call('GET', '/api/session', { headers: { cookie } })).body.workspaces[0].id;
    const id = crypto.randomUUID();
    await one.call('POST', `/api/w/${ws}/items`, { headers: { cookie, 'idempotency-key': crypto.randomUUID() }, body: { id, kind: 'idea', title: 'Still here' } });
    await one.s.close();
    open.splice(open.indexOf(one.s), 1);
    const two = await studio(one.data);
    await two.s.startSchedule();
    expect((await two.call('GET', `/api/w/${ws}/items/${id}`, { headers: { cookie } })).body.title).toBe('Still here');
    const health = (await two.call('GET', `/api/w/${ws}/health`, { headers: { cookie } })).body;
    expect(health).toMatchObject({ environment: 'self-hosted', lastCheck: { ok: true, trigger: 'schedule' } });
    expect(readdirSync(join(one.data, 'copies'))).toHaveLength(1);
  });
});

describe('owner sign-in over time', () => {
  it('closes setup after an hour, renews sessions in use, ends idle ones, and recovers', async () => {
    let t = Date.parse('2027-01-01T00:00:00Z');
    const a = new OwnerSignIn(join(root, 'time.sqlite'), () => t);
    open.push(a);
    a.openSetup();
    const post = (path: string, body: unknown) => a.handle(new Request(`http://h/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), 'x');
    t += 61 * 60_000;
    await expect(post('setup', { name: 'R', password: PASSWORD })).rejects.toMatchObject({ code: 'setup_closed' });
    a.openSetup();
    const made = await post('setup', { name: 'R', password: PASSWORD });
    const req = new Request('http://h/', { headers: { cookie: made.headers.get('set-cookie')!.split(';')[0]! } });
    expect(a.renewal(req)).toBeNull();
    t += 20 * 86400_000;
    expect(a.renewal(req)).toMatch(/Max-Age=2592000/);
    t += 20 * 86400_000;
    expect(await a.identify(req)).toMatchObject({ displayName: 'R' });
    t += 31 * 86400_000;
    expect(await a.identify(req)).toBeNull();
    a.reset();
    expect(a.needsSetup).toBe(true);
    await expect(post('sign-in', { password: PASSWORD })).rejects.toMatchObject({ code: 'needs_setup' });
    expect((await post('setup', { name: 'R', password: 'a brand new password' })).status).toBe(200);
  });
});

describe('data folder', () => {
  it('copies the database before an update, undoes a failed one, and refuses newer data', () => {
    const dir = join(root, 'migrations'), copies = join(root, 'copies');
    cpSync('migrations', dir, { recursive: true });
    const db = new Database(join(root, 'm.sqlite'));
    open.push(db);
    expect(migrate(db, dir, copies)).toEqual({ applied: migrationFiles(dir), copy: null });
    db.sqlite.exec("INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('w', 'Kept', 'x', 'x')");
    writeFileSync(join(dir, '9001_bad.sql'), 'CREATE TABLE half (a); INSERT INTO nowhere VALUES (1);');
    expect(() => migrate(db, dir, copies)).toThrow(/nowhere/);
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'half'").get()).toBeUndefined();
    writeFileSync(join(dir, '9001_bad.sql'), 'CREATE TABLE whole (a);');
    const done = migrate(db, dir, copies);
    expect(done.applied).toEqual(['9001_bad.sql']);
    const copy = new Database(done.copy!);
    expect(copy.sqlite.prepare('SELECT name FROM workspaces').get()!.name).toBe('Kept');
    copy.close();
    expect(() => migrate(db, 'migrations', copies)).toThrow(/newer version/);
    for (let d = 1; d <= 9; d++) dailyCopy(db, copies, new Date(Date.UTC(2027, 0, d)));
    expect(readdirSync(copies).filter((f) => f.startsWith('daily-'))).toHaveLength(7);
    expect(existsSync(join(copies, 'daily-2027-01-09.sqlite'))).toBe(true);
  });

  it('updates data from before questions and steps existed without losing anything', () => {
    const dir = join(root, 'migrations-11'), copies = join(root, 'copies-11');
    mkdirSync(dir);
    for (const f of migrationFiles('migrations').filter((x) => x < '0012')) cpSync(join('migrations', f), join(dir, f));
    const db = new Database(join(root, 'm11.sqlite'));
    open.push(db);
    migrate(db, dir, copies);
    db.sqlite.exec(`INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('w', 'Kept', 'x', 'x');
      INSERT INTO users (id, idp, subject, display_name, created_at) VALUES ('u', 'i', 's', 'Robin', 'x');
      INSERT INTO projects (workspace_id, id, name, type, color, next_action, created_at, updated_at) VALUES ('w', 'p', 'P', 'General', '#7BF2BD', 'Do' || char(10) || 'step', 'x', 'x');
      INSERT INTO trash (workspace_id, id, entity, entity_id, kind, title, project_id, deleted_at, deleted_by, purge_after) VALUES ('w', 't', 'journal', 'j', 'entry', 'Old', 'p', 'x', 'u', 'y');`);
    expect(migrate(db, 'migrations', copies).applied).toEqual(['0012_ai_notes.sql', '0013_question_trash.sql', '0014_ai_sessions.sql', '0015_ai_proposals.sql', '0016_art_role.sql']);
    expect({ ...db.sqlite.prepare('SELECT next_action, next_steps, standing_date FROM projects').get() }).toEqual({ next_action: 'Do\nstep', next_steps: null, standing_date: null });
    expect({ ...db.sqlite.prepare('SELECT * FROM trash').get() }).toEqual({
      workspace_id: 'w', id: 't', entity: 'journal', entity_id: 'j', kind: 'entry', title: 'Old', project_id: 'p', deleted_at: 'x', deleted_by: 'u', purge_after: 'y',
    });
  });

  it('never reads or writes outside the artwork folder, and refuses damaged files', async () => {
    const f = new FileStore(join(root, 'media'));
    for (const k of ['../x', 'a/../../x', '/etc/passwd', 'a\\..\\x', 'a//b', '.hidden', 'C:/x']) await expect(f.get(k), k).rejects.toThrow('Unsafe');
    await expect(f.put('a/b', new Uint8Array([1]), { sha256: 'no' })).rejects.toThrow('Checksum');
    expect(await f.head('a/b')).toBeNull();
    await f.put('a/b', new Uint8Array([1, 2]));
    expect((await f.get('a/b'))!.size).toBe(2);
    await f.delete(['a/b', 'a/none']);
    expect(await f.get('a/b')).toBeNull();
  });

  it('plans the daily job for the next 03:17', () => {
    expect(untilNextRun(new Date(2027, 0, 5, 3, 0))).toBe(17 * 60_000);
    expect(untilNextRun(new Date(2027, 0, 5, 3, 17))).toBe(24 * 3600_000);
  });
});
