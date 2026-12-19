import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { client, key, rawCall, uid } from './helpers';
import { exports } from 'cloudflare:workers';

type C = Awaited<ReturnType<typeof client>>;

async function feed(c: C, after?: number) {
  const r = await c.get(`/sync${after === undefined ? '' : `?after=${after}`}`);
  expect(r.status).toBe(200);
  return r.body as { cursor: number; changes: { seq: number; entity: string; id: string; op: string }[]; more: boolean; reset: boolean };
}

describe('change feed', () => {
  it('starts a new device with a reset, then delivers ordered changes with deletion markers', async () => {
    const a = await client('tester-a');
    const start = await feed(a);
    expect(start.reset).toBe(true);

    const p = await a.send('POST', '/projects', { id: uid(), name: 'Sync test', type: 'Novel' });
    const t = await a.send('POST', '/tasks', { id: uid(), title: 'Draft chapter', projectId: p.body.id, dueDate: '2027-01-04' });
    const done = await a.send('PATCH', `/tasks/${t.body.id}`, { completed: true, revision: t.body.revision });
    expect(done.status).toBe(200);
    const ev = await a.send('POST', '/events', {
      id: uid(), title: 'Table read', kind: 'meeting', zone: 'UTC', startAt: '2027-01-05T10:00:00.000Z', endAt: '2027-01-05T11:00:00.000Z',
    });
    await a.send('POST', `/events/${ev.body.id}/delete`, { revision: ev.body.revision });

    const page = await feed(a, start.cursor);
    expect(page.reset).toBe(false);
    const seqs = page.changes.map((c) => c.seq);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    const mine = page.changes.map((c) => `${c.entity}:${c.op}:${c.id}`);
    expect(mine).toContain(`project:upsert:${p.body.id}`);
    expect(mine).toContain(`task:upsert:${t.body.id}`);
    expect(mine).toContain(`event:upsert:${ev.body.id}`);
    expect(mine.at(-1)).toBe(`event:delete:${ev.body.id}`);
    expect(page.cursor).toBeGreaterThanOrEqual(seqs.at(-1)!);

    // Nothing new: an empty page that keeps the cursor.
    const again = await feed(a, page.cursor);
    expect(again.changes).toEqual([]);
    expect(again.reset).toBe(false);
  });

  it('records hard deletes (reopening a repeating task occurrence)', async () => {
    const a = await client('tester-a');
    const t = await a.send('POST', '/tasks', { id: uid(), title: 'Weekly backup', dueDate: '2027-02-01', recurrence: 'FREQ=WEEKLY' });
    const { cursor } = await feed(a, (await feed(a)).cursor);
    await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2027-02-01', done: true });
    await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2027-02-01', done: false });
    const page = await feed(a, cursor);
    const occ = page.changes.filter((c) => c.entity === 'task_occurrence').map((c) => c.op);
    expect(occ).toEqual(['upsert', 'delete']);
    expect(page.changes.find((c) => c.entity === 'task_occurrence')!.id).toBe(`${t.body.id}/2027-02-01`);
  });

  it('keeps workspaces apart', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const { cursor } = await feed(b);
    const p = await a.send('POST', '/projects', { id: uid(), name: 'Private to A', type: 'Novel' });
    const page = await feed(b, cursor);
    expect(page.changes.some((c) => c.id === p.body.id)).toBe(false);
    const cross = await rawCall('tester-b', 'GET', `/api/w/${a.ws}/sync?after=0`);
    expect(cross.status).toBe(404);
  });

  it('forces a full reload for expired, future or malformed cursors', async () => {
    const a = await client('tester-a');
    const { cursor } = await feed(a);
    expect((await feed(a, cursor + 1_000_000)).reset).toBe(true); // e.g. after a restore from backup
    await (env as any).DB.prepare('UPDATE workspaces SET sync_floor = ? WHERE id = ?').bind(cursor, a.ws).run();
    expect((await feed(a, cursor - 1)).reset).toBe(true);
    expect((await feed(a, cursor)).reset).toBe(false);
    expect((await a.get('/sync?after=-1')).status).toBe(400);
    expect((await a.get('/sync?after=abc')).status).toBe(400);
  });

  it('prunes changes past retention and raises the floor', async () => {
    const a = await client('tester-a');
    const { cursor } = await feed(a);
    await a.send('POST', '/projects', { id: uid(), name: 'Old change', type: 'Novel' });
    const db = (env as any).DB as D1Database;
    await db.prepare("UPDATE changes SET changed_at = '2000-01-01T00:00:00.000Z' WHERE workspace_id = ? AND seq > ?").bind(a.ws, cursor).run();
    expect((await feed(a, cursor)).reset).toBe(true);
    const left = await db.prepare("SELECT COUNT(*) AS n FROM changes WHERE workspace_id = ? AND changed_at < '2001-01-01'").bind(a.ws).first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});

describe('request protection', () => {
  async function write(headers: Record<string, string>) {
    const a = await client('tester-a');
    const res = await (exports as any).default.fetch(new Request(`http://localhost/api/w/${a.ws}/projects`, {
      method: 'POST',
      headers: { 'x-test-user': 'tester-a', 'content-type': 'application/json', 'idempotency-key': key(), ...headers },
      body: JSON.stringify({ id: uid(), name: 'Cross-site', type: 'Novel' }),
    }));
    return res.status;
  }

  it('refuses writes from other sites and accepts the studio itself', async () => {
    expect(await write({ origin: 'https://evil.example' })).toBe(403);
    expect(await write({ 'sec-fetch-site': 'cross-site' })).toBe(403);
    expect(await write({ 'sec-fetch-site': 'same-site' })).toBe(403);
    expect(await write({ origin: 'http://localhost', 'sec-fetch-site': 'same-origin' })).toBe(201);
    expect(await write({})).toBe(201);
  });

  it('refuses the test identity on a hosted address and in non-local builds', async () => {
    const hosted = await rawCall('tester-a', 'GET', '/api/session', undefined, undefined, 'https://studio-staging.example.workers.dev');
    expect(hosted.status).toBe(401);
    // An Access token sent to a build without Access settings is ignored, never trusted.
    const res = await (exports as any).default.fetch(new Request('https://studio-staging.example.workers.dev/api/session', {
      headers: { 'cf-access-jwt-assertion': 'x.y.z' },
    }));
    expect(res.status).toBe(401);
  });

  it('reports how the session signed in', async () => {
    const s = await rawCall('tester-a', 'GET', '/api/session');
    expect(s.body.identity).toBe('local-test');
    expect(s.body.signOutUrl).toBeNull();
    expect(s.body.user.email).toBeNull();
  });
});
