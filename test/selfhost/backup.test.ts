import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Backups, readState, toKeep } from '../../selfhost/src/backup';
import { cancelRestore, finishRestore, prepareRestore, showBackups } from '../../selfhost/src/restore';
import { Studio } from '../../selfhost/src/server';
import { zipSize, zipStream } from '../../selfhost/src/zip';
import { readZip } from '../../shared/zip';

const root = mkdtempSync(join(tmpdir(), 'sas-selfhost-backup-'));
const open = new Set<Studio>();
afterAll(async () => { for (const s of open) await s.close(); rmSync(root, { recursive: true, force: true }); });
const client = join(root, 'client');
mkdirSync(client);
writeFileSync(join(client, 'index.html'), '<!doctype html><title>app</title>');
const PASSWORD = 'correct horse battery';
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const quiet = { migrations: 'migrations', say: () => undefined };

let n = 0;
/** A studio with an owner, one workspace and a backup folder, used through its own handlers. */
async function studio(o: { data?: string; folder?: string; makeFolder?: boolean } = {}) {
  const data = o.data ?? join(root, `data-${++n}`), folder = o.folder ?? join(root, `backup-${++n}`);
  if (o.makeFolder !== false) mkdirSync(folder, { recursive: true });
  const s = new Studio({ data, client, migrations: 'migrations', backups: folder });
  open.add(s);
  const post = (path: string, body: unknown) => s.signIn.handle(new Request(`http://h/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), 'x');
  const sign = async () => (await post(s.signIn.needsSetup ? 'setup' : 'sign-in', { name: 'Robin', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0]!;
  const close = async () => { open.delete(s); await s.close(); };
  return { s, data, folder, sign, close };
}
type Made = Awaited<ReturnType<typeof studio>>;

const sql = (m: Made, text: string, ...v: (string | number)[]) => m.s.db.sqlite.prepare(text).run(...v);
async function seed(m: Made) {
  await m.sign();
  sql(m, "INSERT INTO users (id, idp, subject, display_name, created_at) VALUES ('u', 'test', 'u', 'Robin', 'x')");
  sql(m, "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('w', 'Kept', 'x', 'x')");
}
async function art(m: Made, text: string) {
  const id = randomUUID();
  sql(m, "INSERT INTO items (workspace_id, id, kind, title, created_at, updated_at) VALUES ('w', ?, 'artwork', ?, 'x', 'x')", id, text);
  const big = Buffer.from(text), small = Buffer.from(`thumb ${text}`);
  const keys = [`w/${id}/original`, `w/${id}/thumb`] as const;
  await m.s.env.MEDIA.put(keys[0], big);
  await m.s.env.MEDIA.put(keys[1], small);
  sql(m, `INSERT INTO assets (workspace_id, id, item_id, version, status, content_type, bytes, digest, original_key, thumb_type, thumb_bytes, thumb_digest, thumb_key, author_id, created_at, updated_at)
    VALUES ('w', ?, ?, 1, 'ready', 'image/png', ?, ?, ?, 'image/png', ?, ?, ?, 'u', 'x', 'x')`, id, id, big.length, sha(big), keys[0], small.length, sha(small), keys[1]);
  return { id, keys, digest: sha(big), file: join(m.data, 'media', ...keys[0].split('/')) };
}
const home = (m: Made) => join(m.folder, readdirSync(m.folder).find((f) => f.startsWith('story-architect-studio-'))!);
const list = (m: Made) => readdirSync(join(home(m), 'backups')).sort();
const stored = (m: Made, digest: string) => join(home(m), 'artwork', digest.slice(0, 2), digest);
/** The same backups with a clock the test sets. */
const at = (m: Made, time: () => Date) => new Backups({ data: m.data, folder: m.folder, db: m.s.db, signIn: m.s.signIn, now: time });

describe('automatic backups', () => {
  it('waits for an owner and a folder, then saves both databases and the artwork once', async () => {
    const m = await studio({ makeFolder: false });
    expect(await m.s.backups.report()).toMatchObject({ state: 'off', last: null });
    await m.s.backups.run('schedule');
    mkdirSync(m.folder);
    await m.s.backups.run('schedule');
    expect(readdirSync(m.folder)).toEqual([]); // no owner yet
    await seed(m);
    const a = await art(m, 'a dragon');
    expect(await m.s.backups.due()).toBe(true);
    await m.s.backups.run('schedule');
    const r = await m.s.backups.report();
    expect(r).toMatchObject({ state: 'ready', running: false, lastError: null, last: { trigger: 'schedule', artwork: 2, missingArtwork: 0 } });
    expect(await m.s.backups.due()).toBe(false);
    expect(readFileSync(stored(m, a.digest), 'utf8')).toBe('a dragon');
    const first = list(m);
    expect(first).toHaveLength(1);
    expect(readdirSync(join(home(m), 'backups', first[0]!)).sort()).toEqual(['backup.json', 'sign-in.sqlite', 'studio.sqlite']);
    await m.s.backups.run('manual');
    expect(list(m)).toHaveLength(2); // a second one the same day never replaces the first
    expect(list(m)).toContain(first[0]);
    expect(existsSync(join(m.data, 'backup-work'))).toBe(false);
  });

  it('keeps the newest of 7 days and of the 4 weeks before this one', () => {
    const all: string[] = [];
    let kept = new Set<string>();
    for (let d = 0; d < 80; d++) {
      const name = new Date(2027, 0, 1 + d, 12).toISOString().slice(0, 19).replaceAll(':', '-') + 'Z';
      kept = toKeep([...kept, name]);
      all.push(name);
    }
    // Several in one day: all stay for a day, then only the newest.
    const same = ['2027-03-21T18-00-00Z', '2027-03-21T20-00-00Z'];
    expect([...toKeep([...kept, ...same])]).toEqual(expect.arrayContaining(same));
    expect(toKeep([...same, '2027-03-22T20-00-00Z']).has(same[0]!)).toBe(false);
    // Run day by day, as the studio does: what was dropped is never needed later.
    expect(kept).toEqual(toKeep(all));
    // Day 80 is Sunday 21 March 2027: its week is the 7 days, then the four Sundays before.
    const days = [...kept].sort().map((x) => x.slice(0, 10));
    expect(days).toEqual(['2027-02-21', '2027-02-28', '2027-03-07', '2027-03-14', '2027-03-15', '2027-03-16', '2027-03-17', '2027-03-18', '2027-03-19', '2027-03-20', '2027-03-21']);
  });

  it('removes artwork only when no backup needs it any more', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'old'), b = await art(m, 'stays');
    let day = 0;
    const backups = at(m, () => new Date(2027, 0, 4 + day, 12));
    await backups.run('schedule');
    sql(m, 'DELETE FROM assets WHERE id = ?', a.id);
    day = 1;
    await backups.run('schedule');
    expect(existsSync(stored(m, a.digest))).toBe(true);
    for (day = 2; day < 50; day++) await backups.run('schedule');
    expect(existsSync(stored(m, a.digest))).toBe(false);
    expect(existsSync(stored(m, b.digest))).toBe(true);
    expect((await backups.report()).lastError).toBeNull();
    expect(list(m).length).toBeLessThanOrEqual(11);
  }, 60_000);

  it('stops when the folder is gone or is not its own, and starts in a new one only when told to', async () => {
    const m = await studio();
    await seed(m);
    await m.s.backups.run('schedule');
    const last = (await m.s.backups.report()).last;
    renameSync(m.folder, `${m.folder}-away`);
    await m.s.backups.run('schedule');
    expect(await m.s.backups.report()).toMatchObject({ state: 'missing', last, lastError: { message: 'The backup folder is missing.' } });
    mkdirSync(m.folder); // an empty mount point
    await m.s.backups.run('schedule');
    expect((await m.s.backups.report()).state).toBe('unmarked');
    expect(readdirSync(m.folder)).toEqual([]);
    await m.s.backups.run('manual', true);
    expect(await m.s.backups.report()).toMatchObject({ state: 'ready', lastError: null });
    expect(list(m)).toHaveLength(1);
  });

  it('reports a failure, keeps every older backup and leaves nothing half made', async () => {
    const m = await studio();
    await seed(m);
    await m.s.backups.run('schedule');
    const before = list(m);
    await art(m, 'new');
    rmSync(join(home(m), 'artwork'), { recursive: true, force: true });
    writeFileSync(join(home(m), 'artwork'), 'in the way');
    await m.s.backups.run('manual');
    const r = await m.s.backups.report();
    expect(r.lastError!.message).toMatch(/could not be finished/);
    expect(list(m).filter((f) => !f.endsWith('.part'))).toEqual(before);
    rmSync(join(home(m), 'artwork'));
    await m.s.backups.run('manual');
    expect((await m.s.backups.report()).lastError).toBeNull();
    expect(list(m).some((f) => f.endsWith('.part'))).toBe(false);
  });

  it('refuses a backup folder inside the data folder', async () => {
    const data = join(root, `data-${++n}`);
    const m = await studio({ data, folder: join(data, 'backups') });
    await seed(m);
    await m.s.backups.run('manual');
    expect((await m.s.backups.report()).lastError!.message).toMatch(/must be separate/);
  });

  it('repairs damaged stored artwork weekly, and says when the studio itself has lost some', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'precious');
    let day = 0;
    const backups = at(m, () => new Date(2027, 0, 4 + day, 12));
    await backups.run('schedule');
    writeFileSync(stored(m, a.digest), 'PRECIOUS'); // same size, different content
    day = 7;
    await backups.run('schedule');
    expect(readFileSync(stored(m, a.digest), 'utf8')).toBe('precious');
    // A good stored copy still covers for a lost original.
    rmSync(a.file);
    day = 8;
    await backups.run('schedule');
    expect((await backups.report()).last!.missingArtwork).toBe(0);
    const b = await art(m, 'lost');
    rmSync(b.file);
    day = 9;
    await backups.run('schedule');
    expect(await backups.report()).toMatchObject({ lastError: null, last: { artwork: 3, missingArtwork: 1 } });
  });

  it('answers Back up now through the API and shows the result', async () => {
    const m = await studio();
    const cookie = await m.sign();
    const worker = (await import('../../worker/src/index')).default;
    const call = async (method: string, path: string, headers = { cookie }) => {
      const r = await worker.fetch(new Request(`http://h${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'POST' ? '{}' : undefined }), m.s.env);
      return { status: r.status, body: await r.json() as any };
    };
    const ws = (await call('GET', '/api/session')).body.workspaces[0].id;
    expect((await call('POST', `/api/w/${ws}/health/backup`, { cookie: '' })).status).toBe(401);
    expect((await call('POST', `/api/w/${ws}/health/backup`)).body.backup).toMatchObject({ running: true });
    await m.s.backups.run('manual');
    expect((await call('GET', `/api/w/${ws}/health`)).body.backup).toMatchObject({ running: false, last: { trigger: 'manual' } });
  });
});

describe('managing backups', () => {
  it('rotates automatic backups and never removes manual ones', async () => {
    const m = await studio();
    await seed(m);
    let day = 0;
    const backups = at(m, () => new Date(2027, 0, 4 + day, 12));
    await backups.run('manual');
    for (day = 1; day < 60; day++) await backups.run('schedule');
    const all = await backups.list();
    expect(all.filter((b) => b.trigger === 'manual')).toHaveLength(1);
    expect(all.at(-1)).toMatchObject({ trigger: 'manual', damaged: false, items: 0 });
    expect(all.filter((b) => b.trigger === 'schedule').length).toBeLessThanOrEqual(11);
  }, 60_000);

  it('deletes one backup with the artwork only it needed, and says which is now the last', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'shared');
    let day = 0;
    const backups = at(m, () => new Date(2027, 0, 4 + day, 12));
    await backups.run('schedule');
    const b = await art(m, 'only in the second');
    day = 1;
    await backups.run('manual');
    const [second, first] = await backups.list();
    await expect(backups.remove('../../x')).rejects.toMatchObject({ status: 404 });
    await backups.remove(second!.name);
    expect((await backups.list()).map((x) => x.name)).toEqual([first!.name]);
    expect([existsSync(stored(m, a.digest)), existsSync(stored(m, b.digest))]).toEqual([true, false]);
    expect((await backups.report()).last!.at).toBe(first!.at);
    expect(readFileSync(b.file, 'utf8')).toBe('only in the second'); // the studio's own file
    writeFileSync(join(home(m), 'backups', first!.name, 'backup.json'), 'not json');
    expect(await backups.list()).toMatchObject([{ damaged: true }]);
    await expect(backups.download(first!.name)).rejects.toMatchObject({ code: 'damaged_backup' });
    await backups.remove(first!.name);
    expect(await backups.list()).toEqual([]);
    expect((await backups.report()).last).toBeNull();
  });

  it('downloads a ZIP over HTTP that restores from any backup folder, and cuts off a damaged one', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'travels well');
    const cookie = await m.sign();
    await m.s.backups.run('manual');
    await new Promise<void>((ok) => m.s.server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(m.s.server.address() as { port: number }).port}`;
    const ws = (await (await fetch(`${base}/api/session`, { headers: { cookie } })).json() as any).workspaces[0].id;
    const name = list(m)[0]!;
    const url = `${base}/api/w/${ws}/health/backup-file?name=${name}`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(`${base}/api/w/${ws}/health/backup-file?name=..%2F..%2Fx`, { headers: { cookie } })).status).toBe(404);
    const res = await fetch(url, { headers: { cookie } });
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="story-architect-studio-backup-${name}.zip"`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(Number(res.headers.get('content-length')));

    const unpacked = join(root, `unzipped-${++n}`);
    for (const f of await readZip(bytes)) {
      mkdirSync(join(unpacked, f.path, '..'), { recursive: true });
      writeFileSync(join(unpacked, f.path), f.bytes);
    }
    const data = join(root, `data-${++n}`);
    mkdirSync(data);
    await prepareRestore({ data, folder: unpacked, ...quiet }, 'latest');
    finishRestore(data);
    expect(readFileSync(join(data, 'media', ...a.keys[0].split('/')), 'utf8')).toBe('travels well');

    writeFileSync(stored(m, a.digest), 'TRAVELS WELL');
    await expect(fetch(url, { headers: { cookie } }).then((r) => r.arrayBuffer())).rejects.toThrow();
    const gone = await fetch(`${base}/api/w/${ws}/health/backups/delete`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    expect([gone.status, await gone.json()]).toEqual([200, []]); // the failed download no longer holds it
  });

  it('will not delete a backup while it is being downloaded', async () => {
    const m = await studio();
    await seed(m);
    await m.s.backups.run('manual');
    const name = list(m)[0]!;
    const reader = (await m.s.backups.download(name)).body!.getReader();
    await reader.read();
    await expect(m.s.backups.remove(name)).rejects.toMatchObject({ status: 409 });
    await reader.cancel();
    await new Promise((ok) => setTimeout(ok, 50));
    await m.s.backups.remove(name);
    expect(list(m)).toEqual([]);
  });

  it('knows the size of a ZIP before sending it, also with very many files', async () => {
    for (const many of [0, 3, 70_000]) {
      const files = Array.from({ length: many }, (_, i) => ({ path: `é/${i}`, bytes: 1, from: Buffer.from('x') }));
      let size = 0, tail = Buffer.alloc(0);
      for await (const part of zipStream(files, new Date(2027, 0, 1))) { size += part.length; tail = part; }
      expect(size).toBe(zipSize(files));
      expect(tail.readUInt32LE(0)).toBe(0x06054b50);
    }
  }, 30_000);
});

describe('restoring a backup', () => {
  it('brings a studio back, keeps what it replaced, and signs every device out', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'a dragon');
    const session = new Request('http://h/', { headers: { cookie: await m.sign() } });
    await m.s.backups.run('schedule');
    sql(m, "UPDATE workspaces SET name = 'Changed later' WHERE id = 'w'");
    rmSync(a.file);
    const lines: string[] = [];
    await showBackups({ data: m.data, folder: m.folder, migrations: 'migrations', say: (l) => lines.push(l) });
    expect(lines.join('\n')).toContain(list(m)[0]);
    await prepareRestore({ data: m.data, folder: m.folder, ...quiet }, 'latest'); // while it runs
    expect(m.s.db.sqlite.prepare("SELECT name FROM workspaces WHERE id = 'w'").get()!.name).toBe('Changed later');
    await m.close();

    const again = await studio({ data: m.data, folder: m.folder });
    expect(again.s.db.sqlite.prepare("SELECT name FROM workspaces WHERE id = 'w'").get()!.name).toBe('Kept');
    expect(readFileSync(a.file, 'utf8')).toBe('a dragon');
    expect(await again.s.signIn.identify(session)).toBeNull();
    expect(await again.sign()).toMatch(/^sas_session=/);
    const aside = readdirSync(m.data).find((f) => f.startsWith('before-restore-'))!;
    expect(readdirSync(join(m.data, aside))).toEqual(expect.arrayContaining(['studio.sqlite', 'sign-in.sqlite', 'media']));
    expect(existsSync(join(m.data, 'restore-ready'))).toBe(false);
    // Backups carry on in the same folder.
    expect(await again.s.backups.due()).toBe(true);
    await again.s.backups.run('schedule');
    expect(readdirSync(m.folder)).toHaveLength(1);
  });

  it('restores onto a fresh install, which then backs up to a folder of its own', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'moved house');
    await m.s.backups.run('schedule');
    const fresh = await studio({ folder: m.folder });
    await prepareRestore({ data: fresh.data, folder: m.folder, ...quiet }, list(m)[0]!);
    await fresh.close();
    const back = await studio({ data: fresh.data, folder: m.folder });
    expect(back.s.signIn.needsSetup).toBe(false);
    expect(Buffer.from(await (await back.s.env.MEDIA.get(a.keys[0]))!.body as any).toString()).toBe('moved house');
    await back.s.backups.run('schedule');
    expect(readdirSync(m.folder)).toHaveLength(2);
    expect(readState(back.data)!.id).not.toBe(readState(m.data)!.id);
    await expect(prepareRestore({ data: fresh.data, folder: m.folder, ...quiet }, 'latest')).rejects.toThrow(/more than one studio/);
  });

  it('refuses damaged, incomplete, newer and unknown backups, and changes nothing', async () => {
    const m = await studio();
    await seed(m);
    const a = await art(m, 'fragile');
    await m.s.backups.run('schedule');
    const name = list(m)[0]!, dir = join(home(m), 'backups', name);
    const p = { data: m.data, folder: m.folder, ...quiet };
    const attempt = async (change: () => void, why: RegExp) => {
      const keep = join(root, `keep-${++n}`);
      cpSync(home(m), keep, { recursive: true });
      change();
      await expect(prepareRestore(p, name)).rejects.toThrow(why);
      expect(readdirSync(m.data).filter((f) => f.startsWith('restore'))).toEqual([]);
      const to = home(m);
      rmSync(to, { recursive: true, force: true });
      cpSync(keep, to, { recursive: true });
    };
    await attempt(() => writeFileSync(join(dir, 'studio.sqlite'), 'x', { flag: 'a' }), /damaged/);
    await attempt(() => writeFileSync(stored(m, a.digest), 'FRAGILE'), /damaged/);
    await attempt(() => rmSync(stored(m, a.digest)), /missing from this backup/);
    await attempt(() => writeFileSync(join(dir, 'backup.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')), version: 2 })), /newer version/);
    await attempt(() => { const j = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')); j.artwork[0].key = '../../x'; writeFileSync(join(dir, 'backup.json'), JSON.stringify(j)); }, /unsafe/);
    await expect(prepareRestore(p, '../x')).rejects.toThrow(/no backup named/);
    const older = join(root, `migrations-${++n}`);
    cpSync('migrations', older, { recursive: true });
    rmSync(join(older, readdirSync(older).filter((f) => f.endsWith('.sql')).sort().at(-1)!));
    await expect(prepareRestore({ ...p, migrations: older }, name)).rejects.toThrow(/Update the studio first/);
    await prepareRestore(p, name);
    expect(cancelRestore(m.data)).toBe(true);
    expect(cancelRestore(m.data)).toBe(false);
    expect(finishRestore(m.data)).toBeNull();
  });

  it('finishes a restore that was cut off at any point', async () => {
    const files = ['studio.sqlite', 'sign-in.sqlite', 'media'];
    for (const cut of ['aside', 'in'] as const) {
      const data = join(root, `cut-${cut}`), ready = join(data, 'restore-ready'), aside = join(data, 'before-restore-x');
      mkdirSync(ready, { recursive: true });
      mkdirSync(aside);
      for (const f of files) { writeFileSync(join(data, f), `old ${f}`); writeFileSync(join(ready, f), `new ${f}`); }
      writeFileSync(join(ready, 'restore.json'), JSON.stringify({ aside: 'before-restore-x' }));
      for (const f of cut === 'aside' ? files.slice(0, 1) : files) renameSync(join(data, f), join(aside, f));
      if (cut === 'in') { writeFileSync(join(ready, 'moved-aside'), ''); renameSync(join(ready, files[0]!), join(data, files[0]!)); }
      expect(finishRestore(data)).toBe(aside);
      for (const f of files) {
        expect(readFileSync(join(data, f), 'utf8')).toBe(`new ${f}`);
        expect(readFileSync(join(aside, f), 'utf8')).toBe(`old ${f}`);
      }
      expect(existsSync(ready)).toBe(false);
    }
  });
});
