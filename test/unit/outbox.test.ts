import { describe, expect, it } from 'vitest';
import { Outbox, backoff, conflictRows, memoryStorage, type OutboxEntry, type SendFailure } from '../../web/src/offline/outbox';

const scope = { ws: 'ws-1', userId: 'u-1' };
const base = (key: string, extra: Partial<OutboxEntry> = {}) => ({
  key, ws: 'ws-1', userId: 'u-1', method: 'POST', path: '/items', body: { id: key, kind: 'idea', title: key }, label: `Capture: ${key}`, ...extra,
});

function setup() {
  let clock = 1_000_000;
  const sent: string[] = [];
  let mode: 'ok' | 'offline' | 'conflict' | 'reject' | 'signed-out' | 'server' = 'ok';
  const fail = (status: number, extra: Partial<SendFailure> = {}): SendFailure => ({ status, message: `status ${status}`, ...extra });
  const send = async (e: OutboxEntry) => {
    if (mode === 'offline') throw fail(0);
    if (mode === 'server') throw fail(503);
    if (mode === 'signed-out') throw fail(401);
    if (mode === 'reject') throw fail(400);
    if (mode === 'conflict' && typeof e.body.revision === 'number' && e.body.revision < 3) {
      throw fail(409, { current: { id: 't1', revision: 3, dueDate: '2027-01-09', completedAt: null } });
    }
    sent.push(`${e.key}:${JSON.stringify(e.body)}`);
    return {};
  };
  const storage = memoryStorage();
  const box = new Outbox(storage, send, () => clock);
  return {
    box, storage, sent,
    set: (m: typeof mode) => { mode = m; },
    tick: (ms: number) => { clock += ms; },
  };
}

describe('outbox', () => {
  it('sends queued changes in order, once each, under their original keys', async () => {
    const t = setup();
    await t.box.add(base('k1'));
    t.tick(1);
    await t.box.add(base('k2'));
    expect(await t.box.flush(scope)).toEqual({ sent: 2, stoppedBy: 'done' });
    expect(t.sent.map((s) => s.split(':')[0])).toEqual(['k1', 'k2']);
    expect(t.box.list()).toEqual([]);
    expect(await t.box.flush(scope)).toEqual({ sent: 0, stoppedBy: 'done' });
  });

  it('keeps changes while offline, backs off, and keeps order when the connection returns', async () => {
    const t = setup();
    t.set('offline');
    await t.box.add(base('k1'));
    await t.box.add(base('k2'));
    expect((await t.box.flush(scope)).stoppedBy).toBe('offline');
    const [first] = t.box.list();
    expect(first!.status).toBe('queued');
    expect(first!.attempts).toBe(1);
    // Not due yet: nothing is tried, the second entry never jumps the queue.
    t.set('ok');
    expect(await t.box.flush(scope)).toEqual({ sent: 0, stoppedBy: 'busy' });
    t.tick(backoff(1));
    expect((await t.box.flush(scope)).sent).toBe(2);
    expect(t.sent.map((s) => s.split(':')[0])).toEqual(['k1', 'k2']);
  });

  it('survives a reload: a new outbox on the same storage still sends', async () => {
    const t = setup();
    t.set('offline');
    await t.box.add(base('k1'));
    await t.box.flush(scope);
    const sent: string[] = [];
    const again = new Outbox(t.storage, async (e) => { sent.push(e.key); }, () => 9e12);
    expect((await again.flush(scope)).sent).toBe(1);
    expect(sent).toEqual(['k1']);
  });

  it('treats server trouble like offline and waits after sign-in expires', async () => {
    const t = setup();
    await t.box.add(base('k1'));
    t.set('server');
    expect((await t.box.flush(scope)).stoppedBy).toBe('offline');
    t.set('signed-out');
    expect((await t.box.flush(scope, true)).stoppedBy).toBe('signed-out');
    expect(t.box.list()[0]!.error).toMatch(/Sign in again/);
    expect(t.box.list()[0]!.status).toBe('queued');
  });

  it('sets conflicts aside with both versions and can apply mine against the current revision', async () => {
    const t = setup();
    t.set('conflict');
    await t.box.add(base('m1', { method: 'PATCH', path: '/tasks/t1', body: { dueDate: '2027-01-12', revision: 1 }, label: 'Move: Draft' }));
    await t.box.add(base('k2'));
    // The conflict does not block later, unrelated changes.
    expect(await t.box.flush(scope)).toEqual({ sent: 1, stoppedBy: 'done' });
    const c = t.box.list()[0]!;
    expect(c.status).toBe('conflict');
    expect(conflictRows(c)).toEqual([{ field: 'dueDate', mine: '2027-01-12', current: '2027-01-09' }]);
    await t.box.applyMine('m1', 'm1-again');
    expect(t.box.list()[0]!.key).toBe('m1-again');
    expect(t.box.list()[0]!.body.revision).toBe(3);
    await t.box.flush(scope);
    expect(t.sent.at(-1)).toBe('m1-again:{"dueDate":"2027-01-12","revision":3}');
    expect(t.box.list()).toEqual([]);
  });

  it('shows only the fields that disagree for a whole-form edit', () => {
    const entry = {
      ...base('e1', { method: 'PATCH', path: '/tasks/t1', body: { title: 'Draft', dueDate: '2027-01-12', priority: 'normal', recurrence: null, revision: 1 } }),
      v: 1, createdAt: 0, attempts: 1, nextAt: 0, status: 'conflict' as const,
      current: { title: 'Draft', dueDate: '2027-01-09', priority: 'normal', recurrence: null, revision: 3 },
    };
    expect(conflictRows(entry)).toEqual([{ field: 'dueDate', mine: '2027-01-12', current: '2027-01-09' }]);
  });

  it('keeps rejected changes for the person to retry or discard', async () => {
    const t = setup();
    t.set('reject');
    await t.box.add(base('k1'));
    await t.box.flush(scope);
    expect(t.box.list()[0]!.status).toBe('failed');
    t.set('ok');
    await t.box.flush(scope);
    expect(t.box.list()).toHaveLength(1); // failed entries wait for a decision
    await t.box.retry('k1');
    expect((await t.box.flush(scope)).sent).toBe(1);
    await t.box.add(base('k2'));
    await t.box.discard('k2');
    expect(t.box.list()).toEqual([]);
  });

  it('only sends for the signed-in user and workspace, and never sends entries from an unknown version', async () => {
    const t = setup();
    await t.box.add(base('other', { userId: 'u-2' }));
    await t.storage.put({ ...base('old'), v: 99, createdAt: 0, attempts: 0, nextAt: 0, status: 'queued' });
    await t.box.flush(scope);
    expect(t.sent).toEqual([]);
    const old = t.box.list().find((e) => e.key === 'old')!;
    expect(old.status).toBe('failed');
    expect(t.box.pendingCount(scope)).toBe(1);
    expect(t.box.pendingCount({ ws: 'ws-1', userId: 'u-2' })).toBe(1);
  });

  it('caps backoff at five minutes', () => {
    expect([1, 2, 3].map(backoff)).toEqual([2000, 4000, 8000]);
    expect(backoff(30)).toBe(300_000);
  });
});
