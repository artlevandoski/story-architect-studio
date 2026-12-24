// Work sessions of connected AIs (selfhost/src/mcp.ts) and the notes they send.
// A note only waits here: the owner reviews it like a pasted one, and nothing in
// the project changes before that. Each AI works in its own session, so several
// can be open at once, on one project or on many.
import { HttpError, json, notFound } from './http';
import { now, on, write, type Row } from './api';
import { newId } from '../../shared/ids';
import type { AiSession, AiSessionNote } from '../../shared/types';

/** A session nobody ended stops being shown as running after a day. Its note is still welcome. */
const RUNNING_MS = 24 * 3600_000;
const KEEP_NOTES_MS = 30 * 86400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
const toSession = (r: Row): AiSession => ({
  id: String(r.id), projectId: String(r.project_id), projectName: String(r.project_name), aiName: String(r.ai_name),
  status: r.status as AiSession['status'], startedAt: s(r.started_at), sentAt: s(r.sent_at),
});
const SELECT = `SELECT a.*, p.name AS project_name FROM ai_sessions a
  JOIN projects p ON p.workspace_id = a.workspace_id AND p.id = a.project_id AND p.deleted_at IS NULL WHERE a.workspace_id = ?`;

/** Sessions running now and notes waiting for review. */
on('GET', '/ai-sessions', async (c) => {
  const { results } = await c.env.DB.prepare(
    `${SELECT} AND (a.status = 'waiting' OR (a.status = 'open' AND a.started_at > ?)) ORDER BY a.status DESC, COALESCE(a.sent_at, a.started_at)`,
  ).bind(c.ws, ago(RUNNING_MS)).all<Row>();
  return json(results.map(toSession));
});

on('GET', '/ai-sessions/:id', async (c) => {
  const r = await c.env.DB.prepare(`${SELECT} AND a.id = ?`).bind(c.ws, c.params[0]!).first<Row>();
  if (!r) throw notFound();
  return json({ ...toSession(r), note: s(r.note) } satisfies AiSessionNote);
});

/** Sets a waiting note aside, or an unfinished session. Bringing it back undoes that. */
on('POST', '/ai-sessions/:id/discard', (c) => write(c, 'ai_session.discard', async () => {
  const back = c.body.undo === true;
  const r = await c.env.DB.prepare('SELECT status, sent_at FROM ai_sessions WHERE workspace_id = ? AND id = ?').bind(c.ws, c.params[0]!).first<Row>();
  if (!r) throw notFound();
  if (back ? r.status !== 'discarded' : r.status !== 'waiting' && r.status !== 'open') throw new HttpError(409, 'conflict', 'This session changed elsewhere.');
  const status = !back ? 'discarded' : r.sent_at ? 'waiting' : 'open';
  return {
    statements: [c.env.DB.prepare('UPDATE ai_sessions SET status = ?, updated_at = ? WHERE workspace_id = ? AND id = ?').bind(status, now(), c.ws, c.params[0]!)],
    status: 200, body: { id: c.params[0], status },
  };
}));

// ---------- for connected AIs ----------

export interface Caller { ws: string; connectionId: string; aiName: string }

/** The connection's own unfinished session on a project, if any. */
const unfinished = (db: D1Database, who: Caller, projectId: string) => db.prepare(
  "SELECT * FROM ai_sessions WHERE workspace_id = ? AND project_id = ? AND connection_id = ? AND status = 'open' AND started_at > ? ORDER BY started_at DESC LIMIT 1",
).bind(who.ws, projectId, who.connectionId, ago(RUNNING_MS)).first<Row>();

/** Whether this connection already works on the project, perhaps in another conversation. */
export const hasAiSession = async (db: D1Database, who: Caller, projectId: string): Promise<boolean> => !!await unfinished(db, who, projectId);

/** When this connection last read the project, so a reader without a session sees what is new too. */
export async function lastRead(db: D1Database, who: Caller, projectId: string): Promise<string | null> {
  const open = await unfinished(db, who, projectId);
  if (open) return s(open.since);
  const r = await db.prepare('SELECT MAX(COALESCE(read_at, created_at)) AS at FROM ai_sessions WHERE workspace_id = ? AND project_id = ? AND connection_id = ?')
    .bind(who.ws, projectId, who.connectionId).first<{ at: string | null }>();
  return r?.at ?? null;
}

/** Starts a session, or carries on with the one this connection already has on the project. */
export async function startAiSession(db: D1Database, who: Caller, projectId: string): Promise<{ id: string; since: string | null; resumed: boolean }> {
  const t = now();
  const open = await unfinished(db, who, projectId);
  if (open) {
    await db.prepare('UPDATE ai_sessions SET read_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?').bind(t, t, who.ws, String(open.id)).run();
    return { id: String(open.id), since: s(open.since), resumed: true };
  }
  const since = await lastRead(db, who, projectId);
  const id = newId();
  await db.batch([
    // The journal keeps the added ones word for word.
    db.prepare("UPDATE ai_sessions SET note = NULL WHERE workspace_id = ? AND note IS NOT NULL AND status IN ('added', 'discarded') AND updated_at < ?").bind(who.ws, ago(KEEP_NOTES_MS)),
    db.prepare(
      `INSERT INTO ai_sessions (workspace_id, id, project_id, ai_name, connection_id, since, started_at, read_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(who.ws, id, projectId, who.aiName, who.connectionId, since, t, t, t, t),
  ]);
  return { id, since, resumed: false };
}

/** Puts a finished note in front of the owner. Sent again before the review, it replaces the earlier text. */
export async function sendAiNote(db: D1Database, who: Caller, projectId: string, sessionId: string | null, note: string): Promise<{ id: string; replaced: boolean }> {
  const t = now();
  const row = sessionId
    ? await db.prepare('SELECT * FROM ai_sessions WHERE workspace_id = ? AND id = ? AND project_id = ? AND connection_id = ?').bind(who.ws, sessionId, projectId, who.connectionId).first<Row>()
    : await unfinished(db, who, projectId);
  if (sessionId && !row) throw notFound();
  if (row && (row.status === 'open' || row.status === 'waiting')) {
    await db.prepare("UPDATE ai_sessions SET status = 'waiting', note = ?, sent_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?").bind(note, t, t, who.ws, String(row.id)).run();
    return { id: String(row.id), replaced: row.status === 'waiting' };
  }
  const id = newId();
  await db.prepare(
    `INSERT INTO ai_sessions (workspace_id, id, project_id, ai_name, connection_id, status, note, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
  ).bind(who.ws, id, projectId, who.aiName, who.connectionId, note, t, t, t).run();
  return { id, replaced: false };
}

/** What adding a waiting note needs to know: its length, and whether another AI still works on the project. */
export async function waitingSession(db: D1Database, ws: string, id: string, projectId: string): Promise<{ minutes: number | null; othersRunning: boolean; note: string }> {
  const r = await db.prepare("SELECT * FROM ai_sessions WHERE workspace_id = ? AND id = ? AND status = 'waiting'").bind(ws, id).first<Row>();
  if (!r) throw new HttpError(409, 'note_handled', 'This note was already added or set aside, perhaps on another device. Close this window to see the latest.');
  const others = await db.prepare("SELECT 1 FROM ai_sessions WHERE workspace_id = ? AND project_id = ? AND id <> ? AND status = 'open' AND started_at > ? LIMIT 1")
    .bind(ws, projectId, id, ago(RUNNING_MS)).first();
  const minutes = r.started_at ? Math.min(1440, Math.max(0, Math.round((Date.parse(String(r.sent_at)) - Date.parse(String(r.started_at))) / 60_000))) : null;
  return { minutes, othersRunning: !!others, note: String(r.note) };
}
