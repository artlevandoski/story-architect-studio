// Studio routes: editing items with revision history, tags, decisions, links,
// the project journal and workspace search.
import { HttpError, badRequest, json, notFound } from './http';
import type { WritePlan } from './mutations';
import {
  ITEM_SELECT, JOURNAL_SELECT, PROJECT_SELECT, id, itemOrThrow, now, on, projectOrThrow, revision, str, tagList, tagStatements,
  toItem, toJournal, toProject, write, type Ctx, type Row,
} from './api';
import { newId } from '../../shared/ids';
import { checkLink } from '../../shared/links';
import { ARTWORK_LABELS, DECISION_STATES, MAX_NEXT_ACTION_LENGTH, type Item, type JournalEntry, type Project, type RevisionEntry, type SearchResult } from '../../shared/types';

type Snapshot = RevisionEntry['snapshot'];
const snapshotOf = (i: Item): Snapshot => ({ title: i.title, body: i.body, tags: i.tags, approval: i.approval });

/**
 * One guarded item edit. The previous state is written to revisions, and every
 * dependent statement runs only if the guarded update won.
 */
function planItemEdit(c: Ctx, current: Item, change: Partial<Snapshot> & { link?: Item['link'] }): WritePlan {
  const db = c.env.DB;
  const t = now();
  const rev = current.revision;
  const next: Item = {
    ...current,
    title: change.title ?? current.title,
    body: change.body ?? current.body,
    approval: change.approval === undefined ? current.approval : change.approval,
    tags: change.tags ?? current.tags,
    link: change.link === undefined ? current.link : change.link,
    updatedAt: t, revision: rev + 1,
  };
  const cond = 'EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND revision = ? AND updated_at = ?)';
  const condArgs = [c.ws, current.id, next.revision, t];
  const statements: D1PreparedStatement[] = [
    db.prepare(
      'UPDATE items SET title = ?, body = ?, approval_state = ?, updated_at = ?, revision = ? WHERE workspace_id = ? AND id = ? AND revision = ?',
    ).bind(next.title, next.body, next.approval, t, next.revision, c.ws, current.id, rev),
    db.prepare(
      `INSERT INTO revisions (workspace_id, id, entity_type, entity_id, entity_revision, snapshot, author_id, created_at)
       SELECT ?, ?, 'item', ?, ?, ?, ?, ? WHERE ${cond}`,
    ).bind(c.ws, newId(), current.id, rev, JSON.stringify(snapshotOf(current)), c.userId, t, ...condArgs),
  ];
  if (change.tags) statements.push(...tagStatements(db, c.ws, current.id, change.tags, t, { revision: next.revision, updatedAt: t }));
  if (change.link && current.link) {
    statements.push(db.prepare(
      `UPDATE links SET url = ?, host = ?, provider = ?, private = ?, updated_at = ?, revision = revision + 1
       WHERE workspace_id = ? AND item_id = ? AND ${cond}`,
    ).bind(change.link.url, change.link.host, change.link.provider, change.link.private ? 1 : 0, t, c.ws, current.id, ...condArgs));
  }
  return {
    statements, status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This item changed elsewhere.', await itemOrThrow(db, c.ws, current.id)) },
  };
}

function approvalFor(kind: Item['kind'], value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  const allowed: readonly string[] | null = kind === 'artwork' ? ARTWORK_LABELS : kind === 'decision' ? DECISION_STATES : null;
  if (value === null && kind !== 'decision') return null;
  if (!allowed || typeof value !== 'string' || !allowed.includes(value)) throw badRequest('approval is not a supported value for this item.');
  return value;
}

on('PATCH', '/items/:id', (c) => write(c, 'item.update', async () => {
  const current = await itemOrThrow(c.env.DB, c.ws, c.params[0]!);
  const rev = revision(c.body);
  if (rev !== current.revision) throw new HttpError(409, 'conflict', 'This item changed elsewhere.', current);
  if (current.kind === 'task' && (c.body.body !== undefined || c.body.approval !== undefined)) {
    throw badRequest('Edit tasks through the task endpoint.');
  }
  let link: Item['link'] | undefined;
  if (current.kind === 'link' && (c.body.url !== undefined || typeof c.body.private === 'boolean')) {
    const check = checkLink(c.body.url ?? current.link?.url);
    if (!check.ok) throw badRequest(check.reason);
    link = { url: check.url, host: check.host, provider: check.provider, private: typeof c.body.private === 'boolean' ? c.body.private : !!current.link?.private };
  }
  return planItemEdit(c, current, {
    title: str(c.body, 'title', { max: 500 }),
    body: str(c.body, 'body', { max: 20_000, allowEmpty: true }),
    approval: approvalFor(current.kind, c.body.approval),
    tags: tagList(c.body),
    link,
  });
}));

on('GET', '/items/:id', async (c) => json(await itemOrThrow(c.env.DB, c.ws, c.params[0]!)));

on('GET', '/items/:id/revisions', async (c) => {
  const item = await itemOrThrow(c.env.DB, c.ws, c.params[0]!);
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.entity_revision, r.snapshot, r.created_at, u.display_name FROM revisions r JOIN users u ON u.id = r.author_id
     WHERE r.workspace_id = ? AND r.entity_type = 'item' AND r.entity_id = ? ORDER BY r.entity_revision DESC LIMIT 100`,
  ).bind(c.ws, item.id).all<Row>();
  const list: RevisionEntry[] = results.map((r) => ({
    id: String(r.id), entityRevision: Number(r.entity_revision), authorName: String(r.display_name),
    createdAt: String(r.created_at), snapshot: JSON.parse(String(r.snapshot)) as Snapshot,
  }));
  return json(list);
});

/** Restores an earlier version. The restore is itself a new revision, so nothing is lost. */
on('POST', '/items/:id/restore', (c) => write(c, 'item.restore', async () => {
  const current = await itemOrThrow(c.env.DB, c.ws, c.params[0]!);
  const rev = revision(c.body);
  if (rev !== current.revision) throw new HttpError(409, 'conflict', 'This item changed elsewhere.', current);
  const revisionId = id(c.body, 'revisionId')!;
  const row = await c.env.DB.prepare(
    "SELECT snapshot FROM revisions WHERE workspace_id = ? AND id = ? AND entity_type = 'item' AND entity_id = ?",
  ).bind(c.ws, revisionId, current.id).first<{ snapshot: string }>();
  if (!row) throw notFound();
  const snap = JSON.parse(row.snapshot) as Snapshot;
  return planItemEdit(c, current, { title: snap.title, body: snap.body, tags: snap.tags ?? [], approval: snap.approval ?? null });
}));

on('GET', '/tags', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.name, COUNT(i.id) AS n FROM tags t
     JOIN item_tags x ON x.workspace_id = t.workspace_id AND x.tag_id = t.id
     JOIN items i ON i.workspace_id = x.workspace_id AND i.id = x.item_id AND i.deleted_at IS NULL
     WHERE t.workspace_id = ? GROUP BY t.id ORDER BY t.name`,
  ).bind(c.ws).all<Row>();
  return json(results.map((r) => ({ name: String(r.name), count: Number(r.n) })));
});

// ---------- journal ----------

/**
 * Ends a session (completed work, next action, blockers, references) or adds a
 * free entry. What a session completed becomes the project's last action, and
 * its next action the project's next action, in the same atomic write, so the
 * banner and Resume always show them. A blank field keeps what was there.
 */
on('POST', '/projects/:id/journal', (c) => write(c, 'journal.create', async () => {
  const db = c.env.DB;
  const project = await projectOrThrow(db, c.ws, c.params[0]!);
  const kind = c.body.kind === 'session' ? 'session' : 'entry';
  const entryBody = str(c.body, 'body', { max: 10_000, allowEmpty: true }) ?? '';
  const nextAction = str(c.body, 'nextAction', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || null;
  const blockers = str(c.body, 'blockers', { max: 5000, allowEmpty: true }) || null;
  const refs = str(c.body, 'refs', { max: 5000, allowEmpty: true }) || null;
  if (kind === 'entry' && !entryBody) throw badRequest('Write something for the journal entry.');
  if (kind === 'session' && !entryBody && !nextAction) throw badRequest('Add what you completed or the next action.');
  const author = await db.prepare('SELECT display_name FROM users WHERE id = ?').bind(c.userId).first<{ display_name: string }>();
  const t = now();
  // A timed session (started with Start session) records its length; at most a day.
  const durationMin = kind === 'session' && project.sessionStartedAt
    ? Math.min(1440, Math.max(0, Math.round((Date.parse(t) - Date.parse(project.sessionStartedAt)) / 60_000)))
    : null;
  const entry: JournalEntry = {
    id: id(c.body, 'id')!, projectId: project.id, authorId: c.userId, authorName: author?.display_name ?? '',
    kind, body: entryBody, nextAction, blockers, refs, durationMin, createdAt: t, revision: 1,
  };
  const statements = [db.prepare(
    `INSERT INTO journal_entries (workspace_id, id, project_id, author_id, kind, body, next_action, blockers, refs, duration_min, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(c.ws, entry.id, project.id, c.userId, kind, entryBody, nextAction, blockers, refs, durationMin, t, t)];
  if (kind === 'session') {
    statements.push(db.prepare(
      `UPDATE projects SET last_action = COALESCE(?, last_action), next_action = COALESCE(?, next_action), session_started_at = NULL, updated_at = ?, revision = revision + 1
       WHERE workspace_id = ? AND id = ?`,
    ).bind(entryBody || null, nextAction, t, c.ws, project.id));
  }
  return { statements, status: 201, body: entry };
}));

/**
 * Edits a journal entry: the text, next action, blockers, references and, for
 * a session, its length. The project's own last and next action are left as they are.
 */
on('PATCH', '/journal/:id', (c) => write(c, 'journal.update', async () => {
  const db = c.env.DB;
  const row = await db.prepare(JOURNAL_SELECT + ' AND j.id = ?').bind(c.ws, c.params[0]!).first<Row>();
  if (!row) throw notFound();
  const current = toJournal(row);
  const revision = c.body.revision;
  if (typeof revision !== 'number') throw badRequest('revision is required.');
  if (revision !== current.revision) throw new HttpError(409, 'conflict', 'This entry changed elsewhere.', current);
  const pick = (key: string, max: number) =>
    c.body[key] === undefined ? undefined : (str(c.body, key, { max, allowEmpty: true }) ?? '');
  const body = pick('body', 10_000) ?? current.body;
  const nextAction = (pick('nextAction', MAX_NEXT_ACTION_LENGTH) ?? current.nextAction ?? '') || null;
  const blockers = (pick('blockers', 5000) ?? current.blockers ?? '') || null;
  const refs = (pick('refs', 5000) ?? current.refs ?? '') || null;
  let durationMin = current.durationMin;
  if (c.body.durationMin !== undefined) {
    const d = c.body.durationMin;
    if (d !== null && (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 1440)) throw badRequest('durationMin must be 0 to 1440 minutes, or empty.');
    if (current.kind !== 'session' && d !== null) throw badRequest('Only a session has a length.');
    durationMin = d as number | null;
  }
  if (current.kind === 'entry' && !body.trim()) throw badRequest('Write something for the journal entry.');
  if (current.kind === 'session' && !body.trim() && !nextAction) throw badRequest('Add what you completed or the next action.');
  const t = now();
  const next: JournalEntry = { ...current, body, nextAction, blockers, refs, durationMin, revision: current.revision + 1 };
  return {
    statements: [db.prepare(
      `UPDATE journal_entries SET body = ?, next_action = ?, blockers = ?, refs = ?, duration_min = ?, updated_at = ?, revision = revision + 1
       WHERE workspace_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL`,
    ).bind(body, nextAction, blockers, refs, durationMin, t, c.ws, current.id, current.revision)],
    status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This entry changed elsewhere.') },
  };
}));

on('GET', '/journal/latest', async (c) => {
  // Latest session summary per project, for Resume on the dashboard.
  const { results } = await c.env.DB.prepare(
    JOURNAL_SELECT + ` AND j.kind = 'session' AND j.created_at = (SELECT MAX(created_at) FROM journal_entries k
       WHERE k.workspace_id = j.workspace_id AND k.project_id = j.project_id AND k.kind = 'session' AND k.deleted_at IS NULL)`,
  ).bind(c.ws).all<Row>();
  return json(results.map(toJournal));
});

// ---------- search ----------

/** Escapes LIKE wildcards so a search for "100%" means the literal text. */
const likeTerm = (q: string) => '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';

function snippet(text: string, q: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return flat.slice(0, 140);
  const start = Math.max(0, at - 50);
  return (start > 0 ? '…' : '') + flat.slice(start, at + q.length + 90) + (at + q.length + 90 < flat.length ? '…' : '');
}

/** A project's line in the results: the last action when that is what matched, else the next action. */
function projectSnippet(p: Project, q: string): string {
  const has = (text: string | null) => !!text?.toLowerCase().includes(q.toLowerCase());
  if (p.lastAction && has(p.lastAction) && !has(p.nextAction)) return `Last: ${snippet(p.lastAction, q)}`;
  return p.nextAction ? `Next: ${snippet(p.nextAction, q)}` : p.type;
}

/** Searches titles, notes and tags within the caller's workspace only. URLs are not searched or logged. */
on('GET', '/search', async (c) => {
  const q = (c.url.searchParams.get('q') ?? '').replace(/\s+/g, ' ').trim();
  if (q.length < 2) return json([]);
  if (q.length > 100) throw badRequest('Search text is too long.');
  const like = likeTerm(q);
  const tag = q.replace(/^#/, '');
  const db = c.env.DB;
  const [projects, items, journal] = await db.batch([
    db.prepare(PROJECT_SELECT + " AND (p.name LIKE ? ESCAPE '\\' OR p.last_action LIKE ? ESCAPE '\\' OR p.next_action LIKE ? ESCAPE '\\') ORDER BY p.updated_at DESC LIMIT 20")
      .bind(c.ws, like, like, like),
    db.prepare(ITEM_SELECT + ` AND (i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\' OR EXISTS (
        SELECT 1 FROM item_tags x JOIN tags t ON t.workspace_id = x.workspace_id AND t.id = x.tag_id
        WHERE x.workspace_id = i.workspace_id AND x.item_id = i.id AND t.name = ?))
      ORDER BY i.updated_at DESC LIMIT 40`)
      .bind(c.ws, like, like, tag),
    db.prepare(JOURNAL_SELECT + " AND (j.body LIKE ? ESCAPE '\\' OR j.next_action LIKE ? ESCAPE '\\' OR j.blockers LIKE ? ESCAPE '\\') ORDER BY j.created_at DESC LIMIT 10")
      .bind(c.ws, like, like, like),
  ]);
  const out: SearchResult[] = [
    ...(projects!.results as Row[]).map(toProject).map((p): SearchResult => ({
      type: 'project', id: p.id, projectId: p.id, title: p.name, snippet: projectSnippet(p, q),
    })),
    ...(items!.results as Row[]).map(toItem).map((i): SearchResult => ({
      type: i.kind, id: i.id, projectId: i.projectId, title: i.title,
      snippet: i.tags.some((t) => t.toLowerCase() === tag.toLowerCase()) && !i.body.toLowerCase().includes(q.toLowerCase())
        ? i.tags.map((t) => '#' + t).join(' ') : snippet(i.body, q),
    })),
    ...(journal!.results as Row[]).map(toJournal).map((j): SearchResult => ({
      type: 'journal', id: j.id, projectId: j.projectId, title: j.kind === 'session' ? 'Session summary' : 'Journal entry',
      snippet: snippet([j.body, j.nextAction, j.blockers].filter(Boolean).join(' · '), q),
    })),
  ];
  return json(out);
});
