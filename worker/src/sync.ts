import { on } from './api';
import { badRequest, json } from './http';
import type { SyncChange, SyncPage } from '../../shared/types';

/** Changes older than this are pruned; a device that was away longer reloads everything. */
export const RETENTION_DAYS = 30;
const PAGE = 500;

/**
 * Ordered change feed for one workspace, including deletion markers.
 *
 * - No `after`: a new device. Returns `reset` and the current cursor; the device
 *   loads everything and then follows the feed.
 * - `after` older than the pruned floor, or newer than anything on the server
 *   (for example after a restore from backup): `reset`, so the device reconciles
 *   fully instead of trusting a cursor that no longer means anything.
 * - Otherwise up to 500 changes after the cursor, oldest first, with `more`.
 */
on('GET', '/sync', async (c) => {
  const raw = c.url.searchParams.get('after');
  if (raw !== null && !/^\d{1,15}$/.test(raw)) throw badRequest('after must be a change number.');
  const db = c.env.DB;
  await prune(db, c.ws);

  const [floorRow, maxRow] = await db.batch([
    db.prepare('SELECT sync_floor FROM workspaces WHERE id = ?').bind(c.ws),
    // Global maximum: sequence numbers are shared by every workspace. If every
    // row were pruned this could fall below a device's cursor, which only causes
    // a harmless full reload.
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS top FROM changes'),
  ]);
  const floor = Number((floorRow!.results[0] as { sync_floor: number } | undefined)?.sync_floor ?? 0);
  const top = Number((maxRow!.results[0] as { top: number }).top);

  const after = raw === null ? null : Number(raw);
  if (after === null || after < floor || after > top) {
    const page: SyncPage = { cursor: top, changes: [], more: false, reset: true };
    return json(page);
  }

  const { results } = await db
    .prepare(
      `SELECT seq, entity, entity_id, op, changed_at FROM changes
       WHERE workspace_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
    )
    .bind(c.ws, after, PAGE + 1)
    .all<{ seq: number; entity: string; entity_id: string; op: 'upsert' | 'delete'; changed_at: string }>();
  const more = results.length > PAGE;
  const rows = results.slice(0, PAGE);
  const changes: SyncChange[] = rows.map((r) => ({ seq: r.seq, entity: r.entity, id: r.entity_id, op: r.op, at: r.changed_at }));
  // With no further changes the cursor jumps to the global top, so other
  // workspaces' activity never makes this device look behind.
  const cursor = more ? rows[rows.length - 1]!.seq : top;
  const page: SyncPage = { cursor, changes, more, reset: false };
  return json(page);
});

/** Removes changes past retention and raises the floor. Bounded so a read stays cheap. */
async function prune(db: D1Database, ws: string) {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString();
  const row = await db
    .prepare('SELECT MAX(seq) AS seq FROM (SELECT seq FROM changes WHERE workspace_id = ? AND changed_at < ? ORDER BY seq LIMIT 1000)')
    .bind(ws, cutoff)
    .first<{ seq: number | null }>();
  if (!row?.seq) return;
  await db.batch([
    db.prepare('DELETE FROM changes WHERE workspace_id = ? AND seq <= ?').bind(ws, row.seq),
    db.prepare('UPDATE workspaces SET sync_floor = MAX(sync_floor, ?) WHERE id = ?').bind(row.seq, ws),
  ]);
}
