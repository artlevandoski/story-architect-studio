// Trash: projects, items, events, journal entries and questions can be moved to the trash and restored for
// 30 days, after which they are removed for good (DATA_PROTECTION.md).
//
// Moving something to the trash sets deleted_at on it and on everything that
// belongs to it, all with one timestamp, and records that timestamp in a trash
// entry. Restoring clears exactly the rows carrying that timestamp, so things
// that were trashed separately and earlier stay in the trash. Purging deletes
// the rows (children first, for the foreign keys) and then the private artwork
// objects, which belong to one asset version each and are never shared.
import { HttpError, badRequest, json, notFound } from './http';
import { id, now, on, write, type Ctx, type Row } from './api';
import { newId } from '../../shared/ids';
import type { JournalEntry, TrashEntry } from '../../shared/types';

export const TRASH_DAYS = 30;
const PURGE_PER_REQUEST = 20;

type Entity = TrashEntry['entity'];
interface Fragment { sql: string; binds: unknown[] }

/** The rows that belong to a trashed entity, per table, as WHERE fragments. */
function scopeOf(ws: string, entity: Entity, entityId: string): Record<string, Fragment> {
  if (entity === 'project') {
    const items = { sql: '(SELECT id FROM items WHERE workspace_id = ? AND project_id = ?)', binds: [ws, entityId] };
    return {
      items: { sql: 'project_id = ?', binds: [entityId] },
      tasks: { sql: `item_id IN ${items.sql}`, binds: items.binds },
      links: { sql: `item_id IN ${items.sql}`, binds: items.binds },
      assets: { sql: `item_id IN ${items.sql}`, binds: items.binds },
      pins: { sql: `(project_id = ? OR item_id IN ${items.sql})`, binds: [entityId, ...items.binds] },
      journal_entries: { sql: 'project_id = ?', binds: [entityId] },
      questions: { sql: 'project_id = ?', binds: [entityId] },
      events: { sql: `(project_id = ? OR task_id IN ${items.sql})`, binds: [entityId, ...items.binds] },
    };
  }
  if (entity === 'item') {
    return {
      tasks: { sql: 'item_id = ?', binds: [entityId] },
      links: { sql: 'item_id = ?', binds: [entityId] },
      assets: { sql: 'item_id = ?', binds: [entityId] },
      pins: { sql: 'item_id = ?', binds: [entityId] },
      events: { sql: 'task_id = ?', binds: [entityId] },
    };
  }
  if (entity === 'journal' || entity === 'question') return {};
  return { events: { sql: 'series_id = ?', binds: [entityId] } };
}

const MAIN_TABLE: Record<Entity, string> = { project: 'projects', item: 'items', event: 'events', journal: 'journal_entries', question: 'questions' };

/**
 * Statements that move an entity's children to the trash with timestamp t.
 * Each only runs if the entity itself now carries t, so a lost race changes nothing.
 */
export function trashChildren(db: D1Database, ws: string, entity: Entity, entityId: string, t: string): D1PreparedStatement[] {
  const guard = `EXISTS (SELECT 1 FROM ${MAIN_TABLE[entity]} WHERE workspace_id = ? AND id = ? AND deleted_at = ?)`;
  return Object.entries(scopeOf(ws, entity, entityId)).map(([table, f]) => db.prepare(
    `UPDATE ${table} SET deleted_at = ?, updated_at = ?, revision = revision + 1
     WHERE workspace_id = ? AND ${f.sql} AND deleted_at IS NULL AND ${guard}`,
  ).bind(t, t, ws, ...f.binds, ws, entityId, t));
}

/** The trash entry for an entity trashed at t (written only if the entity carries t). */
export function trashEntry(
  db: D1Database, ws: string, userId: string,
  e: { entity: Entity; entityId: string; kind: string; title: string; projectId: string | null }, t: string,
): D1PreparedStatement {
  const purgeAfter = new Date(Date.parse(t) + TRASH_DAYS * 86_400_000).toISOString();
  return db.prepare(
    `INSERT INTO trash (workspace_id, id, entity, entity_id, kind, title, project_id, deleted_at, deleted_by, purge_after)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE EXISTS (SELECT 1 FROM ${MAIN_TABLE[e.entity]} WHERE workspace_id = ? AND id = ? AND deleted_at = ?)`,
  ).bind(ws, newId(), e.entity, e.entityId, e.kind, e.title.slice(0, 500), e.projectId, t, userId, purgeAfter, ws, e.entityId, t);
}

async function trashOne(c: Ctx, entity: Entity, row: Row | null, kind: string, title: string, projectId: string | null) {
  if (!row) throw notFound();
  const db = c.env.DB;
  const t = now();
  const entityId = String(row.id);
  return {
    statements: [
      db.prepare(`UPDATE ${MAIN_TABLE[entity]} SET deleted_at = ?, updated_at = ?, revision = revision + 1
        WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL`).bind(t, t, c.ws, entityId),
      ...trashChildren(db, c.ws, entity, entityId, t),
      trashEntry(db, c.ws, c.userId, { entity, entityId, kind, title, projectId }, t),
    ],
    status: 200,
    body: { entity, id: entityId, deletedAt: t },
    guard: { index: 0, onStale: async () => notFound() },
  };
}

/** Moves a project, with its items, tasks, artwork, pins, journal, questions and events, to the trash. */
on('POST', '/projects/:id/trash', (c) => write(c, 'project.trash', async () => {
  const r = await c.env.DB.prepare('SELECT id, name, type FROM projects WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(c.ws, c.params[0]!).first<Row>();
  return trashOne(c, 'project', r, String(r?.type ?? ''), String(r?.name ?? ''), null);
}));

/** Moves an item (idea, note, task, artwork, link, decision) and what belongs to it to the trash. */
on('POST', '/items/:id/trash', (c) => write(c, 'item.trash', async () => {
  const r = await c.env.DB.prepare('SELECT id, kind, title, project_id FROM items WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(c.ws, c.params[0]!).first<Row>();
  return trashOne(c, 'item', r, String(r?.kind ?? ''), String(r?.title ?? ''), r?.project_id == null ? null : String(r.project_id));
}));

/** Moves one journal entry (a session summary or a free entry) to the trash. */
on('POST', '/journal/:id/trash', (c) => write(c, 'journal.trash', async () => {
  const r = await c.env.DB.prepare('SELECT id, kind, body, work_date, created_at, project_id FROM journal_entries WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(c.ws, c.params[0]!).first<Row>();
  return trashOne(c, 'journal', r, String(r?.kind ?? ''), journalTitle(r), r ? String(r.project_id) : null);
}));

/** Moves one question to the trash. A decision saved from its answer stays. */
on('POST', '/questions/:id/trash', (c) => write(c, 'question.trash', async () => {
  const r = await c.env.DB.prepare('SELECT id, status, question, project_id FROM questions WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(c.ws, c.params[0]!).first<Row>();
  return trashOne(c, 'question', r, String(r?.status ?? ''), String(r?.question ?? '').replace(/\s+/g, ' '), r ? String(r.project_id) : null);
}));

/** A readable name for a journal entry in the trash: its first line, else its date. */
function journalTitle(r: Row | null): string {
  if (!r) return '';
  const first = String(r.body ?? '').split('\n').map((l) => l.trim()).find(Boolean);
  const label = r.kind === 'session' ? 'Session summary' : 'Journal entry';
  return first ? `${label}: ${first.slice(0, 120)}` : `${label}, ${String(r.work_date ?? r.created_at).slice(0, 10)}`;
}

/**
 * Marks an idea as implemented: writes a journal entry on its project with the
 * idea's title and text, and moves the idea to the trash, in one write. The
 * idea can still be restored from the trash; the journal entry can be edited
 * or deleted like any other.
 */
on('POST', '/items/:id/implement', (c) => write(c, 'idea.implement', async () => {
  const db = c.env.DB;
  const r = await db.prepare('SELECT id, kind, title, body, project_id, revision FROM items WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(c.ws, c.params[0]!).first<Row>();
  if (!r) throw notFound();
  if (r.kind !== 'idea') throw badRequest('Only an idea can be marked as implemented.');
  if (r.project_id == null) throw badRequest('File the idea in a project first; the journal belongs to a project.');
  if (typeof c.body.revision === 'number' && c.body.revision !== Number(r.revision)) {
    throw new HttpError(409, 'conflict', 'This idea changed elsewhere. Look at it again before marking it implemented.');
  }
  const journalId = id(c.body, 'journalId', false) ?? newId();
  const projectId = String(r.project_id);
  const title = String(r.title);
  const text = String(r.body ?? '').trim();
  const entryBody = `Implemented: ${title}` + (text ? `\n\n${text}` : '');
  const plan = await trashOne(c, 'item', r, 'idea', title, projectId);
  const t = plan.body.deletedAt;
  const author = await db.prepare('SELECT display_name FROM users WHERE id = ?').bind(c.userId).first<{ display_name: string }>();
  // Written only if the idea really moved to the trash in this same write.
  plan.statements.push(db.prepare(
    `INSERT INTO journal_entries (workspace_id, id, project_id, author_id, kind, body, created_at, updated_at)
     SELECT ?, ?, ?, ?, 'entry', ?, ?, ?
     WHERE EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND deleted_at = ?)`,
  ).bind(c.ws, journalId, projectId, c.userId, entryBody, t, t, c.ws, String(r.id), t));
  const journal: JournalEntry = {
    id: journalId, projectId, authorId: c.userId, authorName: author?.display_name ?? '', kind: 'entry',
    body: entryBody, nextAction: null, blockers: null, refs: null, durationMin: null, workDate: null, aiName: null, commit: null, hasFullNote: false, createdAt: t, revision: 1,
  };
  return { ...plan, body: { idea: String(r.id), deletedAt: t, journal } };
}));

// ---------- reading ----------

const toEntry = (r: Row): TrashEntry => ({
  id: String(r.id), entity: r.entity as TrashEntry['entity'], entityId: String(r.entity_id), kind: String(r.kind),
  title: String(r.title), projectId: r.project_id == null ? null : String(r.project_id),
  projectName: r.project_name == null ? null : String(r.project_name),
  deletedAt: String(r.deleted_at), purgeAfter: String(r.purge_after), deletedBy: String(r.deleted_by_name ?? ''),
  contents: Number(r.contents ?? 0),
});

const ENTRY_SELECT = `SELECT t.*, p.name AS project_name, u.display_name AS deleted_by_name,
    CASE WHEN t.entity = 'project'
      THEN (SELECT COUNT(*) FROM items i WHERE i.workspace_id = t.workspace_id AND i.project_id = t.entity_id AND i.deleted_at = t.deleted_at)
      ELSE 0 END AS contents
  FROM trash t
  LEFT JOIN projects p ON p.workspace_id = t.workspace_id AND p.id = t.project_id
  LEFT JOIN users u ON u.id = t.deleted_by
  WHERE t.workspace_id = ?`;

on('GET', '/trash', async (c) => {
  await purgeExpired(c.env, c.ws);
  const { results } = await c.env.DB.prepare(ENTRY_SELECT + ' ORDER BY t.deleted_at DESC').bind(c.ws).all<Row>();
  return json(results.map(toEntry));
});

async function entryOrThrow(db: D1Database, ws: string, id: string): Promise<Row> {
  const r = await db.prepare('SELECT * FROM trash WHERE workspace_id = ? AND id = ?').bind(ws, id).first<Row>();
  if (!r) throw notFound();
  return r;
}

// ---------- restoring ----------

on('POST', '/trash/:id/restore', (c) => write(c, 'trash.restore', async () => {
  const db = c.env.DB;
  const e = await entryOrThrow(db, c.ws, c.params[0]!);
  const entity = e.entity as Entity;
  const entityId = String(e.entity_id);
  const ts = String(e.deleted_at);
  if (e.project_id && entity !== 'project') {
    const p = await db.prepare('SELECT deleted_at FROM projects WHERE workspace_id = ? AND id = ?').bind(c.ws, e.project_id).first<Row>();
    if (p && p.deleted_at !== null) {
      throw new HttpError(409, 'project_in_trash', 'Its project is in the trash. Restore the project first; this comes back with it if it was trashed together.');
    }
  }
  const t = now();
  const restore = (table: string, where: Fragment) => db.prepare(
    `UPDATE ${table} SET deleted_at = NULL, updated_at = ?, revision = revision + 1
     WHERE workspace_id = ? AND ${where.sql} AND deleted_at = ?`,
  ).bind(t, c.ws, ...where.binds, ts);
  // The entry goes first: if another restore already took it, nothing else happens.
  const statements = [
    db.prepare('DELETE FROM trash WHERE workspace_id = ? AND id = ?').bind(c.ws, String(e.id)),
    restore(MAIN_TABLE[entity], { sql: 'id = ?', binds: [entityId] }),
    ...Object.entries(scopeOf(c.ws, entity, entityId)).map(([table, f]) => restore(table, f)),
  ];
  return {
    statements, status: 200, body: { entity, id: entityId },
    guard: { index: 0, onStale: async () => notFound() },
  };
}));

// ---------- purging ----------

interface PurgePlan { statements: D1PreparedStatement[]; objectKeys: string[] }

/** Everything needed to remove an entity and what belongs to it for good. */
async function purgePlan(db: D1Database, ws: string, entity: Entity, entityId: string): Promise<PurgePlan> {
  if (entity === 'journal' || entity === 'question') {
    return {
      statements: [
        db.prepare(`DELETE FROM ${MAIN_TABLE[entity]} WHERE workspace_id = ? AND id = ?`).bind(ws, entityId),
        db.prepare('DELETE FROM trash WHERE workspace_id = ? AND entity = ? AND entity_id = ?').bind(ws, entity, entityId),
      ],
      objectKeys: [],
    };
  }
  // Item and event sets as subqueries; they stay valid until the rows they select are deleted.
  const items: Fragment = entity === 'project'
    ? { sql: '(SELECT id FROM items WHERE workspace_id = ? AND project_id = ?)', binds: [ws, entityId] }
    : entity === 'item' ? { sql: '(?)', binds: [entityId] } : { sql: '(SELECT NULL WHERE 0)', binds: [] };
  const events: Fragment = entity === 'project'
    ? { sql: `(SELECT id FROM events WHERE workspace_id = ? AND (project_id = ? OR task_id IN ${items.sql}))`, binds: [ws, entityId, ...items.binds] }
    : entity === 'item'
      ? { sql: '(SELECT id FROM events WHERE workspace_id = ? AND task_id = ?)', binds: [ws, entityId] }
      : { sql: '(SELECT id FROM events WHERE workspace_id = ? AND (id = ? OR series_id = ?))', binds: [ws, entityId, entityId] };

  const keys = await db.prepare(`SELECT original_key, thumb_key FROM assets WHERE workspace_id = ? AND item_id IN ${items.sql}`)
    .bind(ws, ...items.binds).all<{ original_key: string; thumb_key: string }>();
  const del = (table: string, where: string, binds: unknown[]) =>
    db.prepare(`DELETE FROM ${table} WHERE workspace_id = ? AND (${where})`).bind(ws, ...binds);

  const statements = [
    del('reminder_states', `event_id IN ${events.sql}`, events.binds),
    del('task_occurrences', `task_id IN ${items.sql}`, items.binds),
    del('item_tags', `item_id IN ${items.sql}`, items.binds),
    del('revisions', `(entity_type = 'item' AND entity_id IN ${items.sql}) OR (entity_type = 'project' AND entity_id = ?)`,
      [...items.binds, entity === 'project' ? entityId : null]),
    del('pins', `item_id IN ${items.sql}${entity === 'project' ? ' OR project_id = ?' : ''}`,
      entity === 'project' ? [...items.binds, entityId] : items.binds),
    del('links', `item_id IN ${items.sql}`, items.binds),
    del('assets', `item_id IN ${items.sql}`, items.binds),
    // Edited occurrences first, then the series and single events.
    del('events', `series_id IS NOT NULL AND id IN ${events.sql}`, events.binds),
    del('events', `id IN ${events.sql}`, events.binds),
    del('tasks', `item_id IN ${items.sql}`, items.binds),
    // Live records that pointed at these items keep working without the reference.
    db.prepare(`UPDATE items SET source_item_id = NULL WHERE workspace_id = ? AND source_item_id IN ${items.sql}`).bind(ws, ...items.binds),
    db.prepare(`UPDATE projects SET cover_item_id = NULL WHERE workspace_id = ? AND cover_item_id IN ${items.sql}`).bind(ws, ...items.binds),
    db.prepare(`UPDATE projects SET logo_item_id = NULL WHERE workspace_id = ? AND logo_item_id IN ${items.sql}`).bind(ws, ...items.binds),
  ];
  if (entity === 'project') {
    statements.push(
      del('journal_entries', 'project_id = ?', [entityId]),
      del('questions', 'project_id = ?', [entityId]),
      del('ai_sessions', 'project_id = ?', [entityId]),
      del('ai_proposals', 'project_id = ?', [entityId]),
      del('trash', `project_id = ? OR (entity = 'project' AND entity_id = ?)`, [entityId, entityId]),
      del('items', 'project_id = ?', [entityId]),
      del('projects', 'id = ?', [entityId]),
    );
  } else if (entity === 'item') {
    statements.push(
      del('trash', `entity = 'item' AND entity_id = ?`, [entityId]),
      del('items', 'id = ?', [entityId]),
    );
  } else {
    statements.push(del('trash', `entity = 'event' AND entity_id = ?`, [entityId]));
  }
  return { statements, objectKeys: keys.results.flatMap((k) => [k.original_key, k.thumb_key]) };
}

/** Removes entries for good: database rows first, then their artwork objects. */
export async function purge(env: { DB: D1Database; MEDIA: R2Bucket }, ws: string, entries: Row[]): Promise<number> {
  let removed = 0;
  for (const e of entries) {
    // A project purged earlier in this loop may already have taken this entry.
    const still = await env.DB.prepare('SELECT 1 FROM trash WHERE workspace_id = ? AND id = ?').bind(ws, String(e.id)).first();
    if (!still) continue;
    const plan = await purgePlan(env.DB, ws, e.entity as Entity, String(e.entity_id));
    await env.DB.batch(plan.statements);
    // Each key belongs to exactly one asset version, now gone, so nothing else refers to it.
    for (let i = 0; i < plan.objectKeys.length; i += 1000) await env.MEDIA.delete(plan.objectKeys.slice(i, i + 1000));
    removed++;
  }
  return removed;
}

export async function purgeExpired(env: { DB: D1Database; MEDIA: R2Bucket }, ws: string, at = new Date()): Promise<number> {
  const { results } = await env.DB.prepare('SELECT * FROM trash WHERE workspace_id = ? AND purge_after <= ? ORDER BY purge_after LIMIT ?')
    .bind(ws, at.toISOString(), PURGE_PER_REQUEST).all<Row>();
  return results.length ? purge(env, ws, results) : 0;
}

/** Deletes one trash entry now. The page confirms first; this cannot be undone. */
on('POST', '/trash/:id/purge', (c) => write(c, 'trash.purge', async () => {
  const e = await entryOrThrow(c.env.DB, c.ws, c.params[0]!);
  await purge(c.env, c.ws, [e]);
  // The removal already happened; the ledger entry records the answer for retries.
  return { statements: [], status: 200, body: { id: String(e.id), purged: true } };
}));
