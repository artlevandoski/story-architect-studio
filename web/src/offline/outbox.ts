/**
 * Outbox: changes made on this device that still have to reach the studio.
 *
 * Each entry keeps the Idempotency-Key of its first attempt, so a change that
 * reached the server before the connection dropped is replayed, never saved
 * twice. Entries are sent oldest first, one at a time. This module has no
 * browser dependencies; storage and sending are passed in, so it is unit-tested.
 */

/** Bump only with a migration of stored entries (see UPGRADE_POLICY.md). */
export const OUTBOX_VERSION = 1;

export type OutboxStatus = 'queued' | 'sending' | 'failed' | 'conflict';

export interface OutboxEntry {
  v: number;
  /** Idempotency-Key, also the entry's ID. */
  key: string;
  ws: string;
  userId: string;
  method: string;
  /** Workspace-relative path, e.g. /tasks/<id>. */
  path: string;
  body: Record<string, unknown>;
  /** What the person did, in words ("Capture: Rainy level idea"). */
  label: string;
  createdAt: number;
  attempts: number;
  /** Not before this time (ms), for backoff. */
  nextAt: number;
  status: OutboxStatus;
  error?: string;
  /** The server's current version, for conflicts. */
  current?: unknown;
}

export interface OutboxStorage {
  all(): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Thrown by a sender. Mirrors ApiFailure: status 0 means the network failed. */
export interface SendFailure { status: number; message: string; current?: unknown }
export type Sender = (entry: OutboxEntry) => Promise<unknown>;

export interface FlushResult { sent: number; stoppedBy: 'done' | 'offline' | 'busy' | 'signed-out' }

const MAX_DELAY = 5 * 60_000;
export const backoff = (attempts: number) => Math.min(MAX_DELAY, 2000 * 2 ** Math.max(0, attempts - 1));

export class Outbox {
  private entries: OutboxEntry[] = [];
  private listeners = new Set<() => void>();
  private running: Promise<FlushResult> | null = null;

  constructor(private storage: OutboxStorage, private send: Sender, private now: () => number = Date.now) {}

  list(): OutboxEntry[] {
    return this.entries;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.entries = [...this.entries].sort((a, b) => a.createdAt - b.createdAt);
    for (const fn of this.listeners) fn();
  }

  /** Re-reads storage (another tab may have added or sent entries). */
  async load(): Promise<void> {
    this.entries = await this.storage.all();
    this.emit();
  }

  async add(input: Omit<OutboxEntry, 'v' | 'createdAt' | 'attempts' | 'nextAt' | 'status'>): Promise<OutboxEntry> {
    const entry: OutboxEntry = { ...input, v: OUTBOX_VERSION, createdAt: this.now(), attempts: 0, nextAt: 0, status: 'queued' };
    await this.storage.put(entry);
    this.entries = [...this.entries.filter((e) => e.key !== entry.key), entry];
    this.emit();
    return entry;
  }

  private async update(entry: OutboxEntry, patch: Partial<OutboxEntry>) {
    const next = { ...entry, ...patch };
    await this.storage.put(next);
    this.entries = this.entries.map((e) => (e.key === entry.key ? next : e));
    this.emit();
    return next;
  }

  private async drop(key: string) {
    await this.storage.remove(key);
    this.entries = this.entries.filter((e) => e.key !== key);
    this.emit();
  }

  /**
   * Sends due entries for this user and workspace, oldest first. Stops at the
   * first network failure (still offline) or server trouble, so order is kept.
   * Conflicts and rejected changes are set aside for the person to decide.
   */
  flush(scope: { ws: string; userId: string }, force = false): Promise<FlushResult> {
    if (this.running) return Promise.resolve({ sent: 0, stoppedBy: 'busy' as const });
    this.running = this.flushNow(scope, force).finally(() => { this.running = null; });
    return this.running;
  }

  private async flushNow(scope: { ws: string; userId: string }, force: boolean): Promise<FlushResult> {
    await this.load();
    let sent = 0;
    for (const entry of this.entries) {
      if (entry.ws !== scope.ws || entry.userId !== scope.userId) continue;
      if (entry.v !== OUTBOX_VERSION) {
        if (entry.status !== 'failed') await this.update(entry, { status: 'failed', error: 'Saved by an older version of the studio. Check it and send it again, or discard it.' });
        continue;
      }
      if (entry.status !== 'queued' && entry.status !== 'sending') continue;
      if (!force && entry.nextAt > this.now()) return { sent, stoppedBy: 'busy' };
      let current = await this.update(entry, { status: 'sending' });
      try {
        await this.send(current);
        await this.drop(entry.key);
        sent++;
      } catch (e) {
        const f = e as SendFailure;
        const status = typeof f?.status === 'number' ? f.status : 0;
        const attempts = current.attempts + 1;
        if (status === 0 || status === 408 || status === 429 || status >= 500) {
          current = await this.update(current, { status: 'queued', attempts, nextAt: this.now() + backoff(attempts), error: f?.message });
          return { sent, stoppedBy: 'offline' };
        }
        if (status === 401 || status === 403) {
          // Signed out or the session expired: keep it, send after signing in.
          await this.update(current, { status: 'queued', attempts, nextAt: this.now() + backoff(attempts), error: 'Sign in again to send this.' });
          return { sent, stoppedBy: 'signed-out' };
        }
        if (status === 409) {
          await this.update(current, { status: 'conflict', attempts, error: f.message, current: f.current });
        } else {
          await this.update(current, { status: 'failed', attempts, error: f?.message ?? 'The studio refused this change.' });
        }
      }
    }
    return { sent, stoppedBy: 'done' };
  }

  /** Try a set-aside or waiting entry again now. A new key is used only when the body changes. */
  async retry(key: string): Promise<void> {
    const e = this.entries.find((x) => x.key === key);
    if (e) await this.update(e, { status: 'queued', nextAt: 0, error: undefined, v: OUTBOX_VERSION });
  }

  async discard(key: string): Promise<void> {
    await this.drop(key);
  }

  /**
   * Resolves a conflict in favor of this device: the same change is sent again
   * against the server's current revision, under a new Idempotency-Key.
   */
  async applyMine(key: string, newKey: string): Promise<void> {
    const e = this.entries.find((x) => x.key === key);
    const rev = (e?.current as { revision?: unknown } | undefined)?.revision;
    if (!e || e.status !== 'conflict' || typeof rev !== 'number') return;
    await this.drop(key);
    await this.add({ key: newKey, ws: e.ws, userId: e.userId, method: e.method, path: e.path, body: { ...e.body, revision: rev }, label: e.label });
  }

  pendingCount(scope: { ws: string; userId: string }): number {
    return this.entries.filter((e) => e.ws === scope.ws && e.userId === scope.userId).length;
  }
}

/** Storage that lives only as long as the page (restricted devices). */
export function memoryStorage(): OutboxStorage {
  const map = new Map<string, OutboxEntry>();
  return {
    all: async () => [...map.values()],
    put: async (e) => { map.set(e.key, structuredClone(e)); },
    remove: async (k) => { map.delete(k); },
  };
}

/** Fields of a conflicted change next to the server's values, for display. */
export function conflictRows(entry: OutboxEntry): { field: string; mine: unknown; current: unknown }[] {
  const cur = (entry.current ?? {}) as Record<string, unknown>;
  const rows = Object.entries(entry.body)
    .filter(([k]) => k !== 'revision' && k !== 'id')
    .map(([field, mine]) => ({ field, mine, current: field === 'completed' ? cur.completedAt != null : cur[field] }));
  // A whole-form edit sends every field; show only the ones that disagree.
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const differing = rows.filter((r) => !same(r.mine, r.current));
  return differing.length ? differing : rows;
}
