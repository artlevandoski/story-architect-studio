// Importing a full export (DATA_PROTECTION.md): the page reads the archive,
// checks every artwork checksum, asks which records already exist (check), shows
// the preview, and only then commits in ordered chunks. Records whose ID already
// exists here, live or in the trash, are skipped: an import never overwrites.
import { cleanType, typeColor } from '../../shared/projectTypes';
// Artwork originals are uploaded afterwards through the normal media routes,
// which check size, type and checksum again.
import { badRequest, json } from './http';
import {
  dateField, id, int, isoInstant, now, on, oneOf, recurrenceField, standingField, str, tagList, tagStatements, write, zone,
  type Ctx, type Row,
} from './api';
import { checkLink, checkProjectLink, MAX_DESCRIPTION_LENGTH, type ProjectLinkKind } from '../../shared/links';
import {
  ART_ROLES, ARTWORK_LABELS, DECISION_STATES, EVENT_KINDS, IMAGE_TYPES, ITEM_KINDS, MAX_ANSWER_LENGTH, MAX_COMMIT_LENGTH, MAX_FULL_NOTE_LENGTH, MAX_LAST_ACTION_LENGTH,
  MAX_NAME_LENGTH, MAX_NEXT_ACTION_LENGTH, MAX_ORIGINAL_BYTES, MAX_QUESTION_LENGTH, MAX_THUMB_BYTES, PRIORITIES, PROJECT_STATES, QUESTION_STATES, TASK_TYPES, THUMB_TYPES,
} from '../../shared/types';

/** A banner link from an export: kept when valid, dropped (not refused) when not. */
const importedLink = (v: unknown, kind: ProjectLinkKind) => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const c = checkProjectLink(kind, v);
  return c.ok ? c.url : null;
};

const MAX_PER_CHUNK = 300;
const TABLE = {
  projects: { table: 'projects', key: 'id' },
  items: { table: 'items', key: 'id' },
  pins: { table: 'pins', key: 'id' },
  tasks: { table: 'tasks', key: 'item_id' },
  events: { table: 'events', key: 'id' },
  journal: { table: 'journal_entries', key: 'id' },
  questions: { table: 'questions', key: 'id' },
  aiNotes: { table: 'ai_sessions', key: 'id' },
  aiProposals: { table: 'ai_proposals', key: 'id' },
  assets: { table: 'assets', key: 'id' },
} as const;
type Kind = keyof typeof TABLE;

/** Which of these IDs already exist in this workspace, live or in the trash. */
async function existing(c: Ctx, kind: Kind, ids: string[]): Promise<{ live: Set<string>; trashed: Set<string> }> {
  const live = new Set<string>();
  const trashed = new Set<string>();
  const { table, key } = TABLE[kind];
  for (let i = 0; i < ids.length; i += 90) {
    const ch = ids.slice(i, i + 90);
    const { results } = await c.env.DB.prepare(
      `SELECT ${key} AS id, ${kind === 'aiNotes' || kind === 'aiProposals' ? 'NULL AS deleted_at' : 'deleted_at'} FROM ${table} WHERE workspace_id = ? AND ${key} IN (${ch.map(() => '?').join(',')})`,
    ).bind(c.ws, ...ch).all<{ id: string; deleted_at: string | null }>();
    for (const r of results) (r.deleted_at ? trashed : live).add(r.id);
  }
  return { live, trashed };
}

function ids(v: unknown, max: number): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max) throw badRequest('Too many records in one request.');
  return v.map((x) => id({ x }, 'x')!);
}

/** Read-only: which records of an export are already here. */
on('POST', '/restore/check', async (c) => {
  const out: Record<string, { live: string[]; trashed: string[] }> = {};
  for (const kind of Object.keys(TABLE) as Kind[]) {
    const found = await existing(c, kind, ids(c.body[kind], 20_000));
    out[kind] = { live: [...found.live], trashed: [...found.trashed] };
  }
  return json(out);
}, { readOnly: true, maxBody: 4_000_000 });

const rec = (v: unknown): Row => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('A record in the import is not valid.');
  return v as Row;
};
const instant = (r: Row, key: string, required = true): string | null => {
  if ((r[key] === null || r[key] === undefined) && !required) return null;
  return isoInstant(r, key);
};
const bool = (r: Row, key: string) => r[key] === true;

/**
 * Commits one chunk of one kind. The page sends kinds in dependency order:
 * projects, items, tasks, events, pins, journal, questions, aiNotes, aiProposals, assets, then "links" (item
 * sources, covers) once everything they point at exists.
 */
on('POST', '/restore/commit', (c) => write(c, 'restore.commit', async () => {
  const db = c.env.DB;
  const kind = typeof c.body.kind === 'string' ? c.body.kind : '';
  const raw = c.body.records;
  if (!Array.isArray(raw) || raw.length > MAX_PER_CHUNK) throw badRequest('Send at most 300 records at a time.');
  const records = raw.map(rec);
  const t = now();
  const statements: D1PreparedStatement[] = [];

  if (kind === 'links') {
    // Second pass: references that could only be set once their targets exist.
    for (const r of records) {
      const itemId = id(r, 'itemId', false);
      const sourceId = id(r, 'sourceItemId', false);
      const projectId = id(r, 'projectId', false);
      const coverId = id(r, 'coverItemId', false);
      const logoId = id(r, 'logoItemId', false);
      const assetId = id(r, 'assetId', false);
      if (itemId && assetId) {
        // Uploading shows the newest version; this puts back the one that was chosen.
        statements.push(db.prepare(`UPDATE items SET asset_id = ?, updated_at = ?, revision = revision + 1
          WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL AND asset_id IS NOT ?
          AND EXISTS (SELECT 1 FROM assets WHERE workspace_id = ? AND id = ? AND item_id = ? AND status = 'ready' AND deleted_at IS NULL)`)
          .bind(assetId, t, c.ws, itemId, assetId, c.ws, assetId, itemId));
      }
      if (itemId && sourceId) {
        statements.push(db.prepare(`UPDATE items SET source_item_id = ? WHERE workspace_id = ? AND id = ? AND source_item_id IS NULL
          AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ?)`).bind(sourceId, c.ws, itemId, c.ws, sourceId));
      }
      if (projectId && coverId) {
        statements.push(db.prepare(`UPDATE projects SET cover_item_id = ? WHERE workspace_id = ? AND id = ? AND cover_item_id IS NULL
          AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND project_id = ? AND kind = 'artwork')`)
          .bind(coverId, c.ws, projectId, c.ws, coverId, projectId));
      }
      if (projectId && logoId) {
        statements.push(db.prepare(`UPDATE projects SET logo_item_id = ? WHERE workspace_id = ? AND id = ? AND logo_item_id IS NULL
          AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND project_id = ? AND kind = 'artwork')`)
          .bind(logoId, c.ws, projectId, c.ws, logoId, projectId));
      }
    }
    return { statements, status: 200, body: { kind, added: [] as string[], skipped: 0 } };
  }
  if (!(kind in TABLE)) throw badRequest('Unknown record kind.');
  const k = kind as Kind;
  const keyOf = (r: Row) => id(r, k === 'tasks' ? 'itemId' : 'id')!;
  const have = await existing(c, k, records.map(keyOf));
  const fresh = records.filter((r) => !have.live.has(keyOf(r)) && !have.trashed.has(keyOf(r)));
  // Artwork whose upload was interrupted by an earlier import: refresh its thumbnail details so the page can upload again.
  const resumed: string[] = [];
  if (k === 'assets' && have.live.size) {
    const live = [...have.live];
    const { results } = await db.prepare(
      `SELECT id, digest FROM assets WHERE workspace_id = ? AND status = 'pending' AND id IN (${live.map(() => '?').join(',')})`,
    ).bind(c.ws, ...live).all<{ id: string; digest: string }>();
    const pending = new Map(results.map((x) => [x.id, x.digest]));
    for (const r of records) {
      const aid = keyOf(r);
      if (pending.get(aid) !== r.digest) continue;
      const thumbDigest = str(r, 'thumbDigest', { max: 64, required: true })!;
      const thumbType = oneOf(r, 'thumbType', THUMB_TYPES);
      if (!/^[0-9a-f]{64}$/.test(thumbDigest) || !thumbType) throw badRequest('Unsupported thumbnail in the import.');
      statements.push(db.prepare(
        "UPDATE assets SET thumb_type = ?, thumb_bytes = ?, thumb_digest = ? WHERE workspace_id = ? AND id = ? AND status = 'pending' AND thumb_ok = 0",
      ).bind(thumbType, int(r, 'thumbBytes', 1, MAX_THUMB_BYTES), thumbDigest, c.ws, aid));
      resumed.push(aid);
    }
  }

  for (const r of fresh) {
    if (k === 'projects') {
      const standing = standingField(r) ?? null;
      statements.push(db.prepare(
        `INSERT INTO projects (workspace_id, id, name, type, color, state, favorite, last_action, next_action, template_key, template_version,
           archived_at, created_at, updated_at, description, github_url, website_url,
           next_steps, standing_works, standing_half_done, standing_broken, standing_date, standing_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'id'), str(r, 'name', { max: 120, required: true }), cleanType(r.type) ?? 'General',
        typeColor(cleanType(r.type) ?? 'General'), oneOf(r, 'state', PROJECT_STATES) ?? 'idea', bool(r, 'favorite') ? 1 : 0,
        str(r, 'lastAction', { max: MAX_LAST_ACTION_LENGTH, allowEmpty: true }) || null,
        str(r, 'nextAction', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || null, str(r, 'templateKey', { max: 40 }) ?? null,
        int(r, 'templateVersion', 1, 1000, false), instant(r, 'archivedAt', false), instant(r, 'createdAt'), instant(r, 'updatedAt'),
        str(r, 'description', { max: MAX_DESCRIPTION_LENGTH, allowEmpty: true }) || null,
        importedLink(r.githubUrl, 'github'), importedLink(r.websiteUrl, 'website'),
        str(r, 'nextSteps', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || null,
        standing?.works ?? null, standing?.halfDone ?? null, standing?.broken ?? null, standing?.date ?? null, standing?.by ?? null));
    } else if (k === 'items') {
      const itemKind = oneOf(r, 'kind', ITEM_KINDS);
      if (!itemKind) throw badRequest('An item in the import has an unknown kind.');
      const approval = itemKind === 'artwork' ? oneOf(r, 'approval', ARTWORK_LABELS) ?? 'concept'
        : itemKind === 'decision' ? oneOf(r, 'approval', DECISION_STATES) ?? 'proposed' : null;
      const itemId = id(r, 'id')!;
      statements.push(db.prepare(
        `INSERT INTO items (workspace_id, id, project_id, kind, title, body, approval_state, decided_by, art_role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, itemId, id(r, 'projectId', false) ?? null, itemKind, str(r, 'title', { max: 500, required: true }),
        str(r, 'body', { max: 20_000, allowEmpty: true, keepSpace: true }) ?? '', approval,
        itemKind === 'decision' ? str(r, 'decidedBy', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null : null,
        itemKind === 'artwork' ? oneOf(r, 'artRole', ART_ROLES) ?? null : null, instant(r, 'createdAt'), instant(r, 'updatedAt')));
      statements.push(...tagStatements(db, c.ws, itemId, tagList(r) ?? [], t, null));
      if (itemKind === 'link') {
        const link = r.link && typeof r.link === 'object' ? r.link as Row : null;
        const check = checkLink(link?.url);
        if (!check.ok) throw badRequest(check.reason);
        statements.push(db.prepare(
          'INSERT INTO links (workspace_id, item_id, url, host, provider, private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(c.ws, itemId, check.url, check.host, check.provider, link?.private === true ? 1 : 0, t, t));
      }
    } else if (k === 'tasks') {
      statements.push(db.prepare(
        `INSERT INTO tasks (workspace_id, item_id, due_date, priority, completed_at, recurrence, task_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'itemId'), dateField(r, 'dueDate') ?? null, oneOf(r, 'priority', PRIORITIES) ?? 'normal',
        instant(r, 'completedAt', false), recurrenceField(r) ?? null, oneOf(r, 'type', TASK_TYPES) ?? 'todo', instant(r, 'createdAt'), instant(r, 'updatedAt')));
      const occ = Array.isArray(r.occurrences) ? (r.occurrences as unknown[]).map(rec) : [];
      if (occ.length > 2000) throw badRequest('Too many completed occurrences for one task.');
      for (const o of occ) {
        statements.push(db.prepare(
          `INSERT INTO task_occurrences (workspace_id, task_id, occurrence_date, completed_at, author_id) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        ).bind(c.ws, id(r, 'itemId'), dateField(o, 'date'), instant(o, 'completedAt'), c.userId));
      }
    } else if (k === 'events') {
      const evKind = oneOf(r, 'kind', EVENT_KINDS);
      if (!evKind) throw badRequest('An event in the import has an unknown kind.');
      const allDay = bool(r, 'allDay');
      const z = zone(r);
      const exdates = Array.isArray(r.exdates) ? (r.exdates as unknown[]).map((d) => dateField({ d }, 'd')) : [];
      const reminders = Array.isArray(r.reminders) ? (r.reminders as unknown[]).map((m) => int({ m }, 'm', 0, 40_320)) : [];
      statements.push(db.prepare(
        `INSERT INTO events (workspace_id, id, project_id, task_id, kind, title, all_day, start_at, end_at, start_date, end_date, zone, notes,
           recurrence, exdates, series_id, original_date, reminders, ics_uid, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'id'), id(r, 'projectId', false) ?? null, id(r, 'taskId', false) ?? null, evKind,
        str(r, 'title', { max: 500, required: true }), allDay ? 1 : 0,
        allDay ? null : instant(r, 'startAt'), allDay ? null : instant(r, 'endAt'),
        allDay ? dateField(r, 'startDate') ?? null : null, allDay ? dateField(r, 'endDate') ?? null : null, z,
        str(r, 'notes', { max: 10_000, allowEmpty: true, keepSpace: true }) ?? '', recurrenceField(r, z) ?? null, JSON.stringify(exdates),
        id(r, 'seriesId', false) ?? null, dateField(r, 'originalDate') ?? null, JSON.stringify(reminders),
        str(r, 'icsUid', { max: 500 }) ?? null, instant(r, 'createdAt'), instant(r, 'updatedAt')));
    } else if (k === 'pins') {
      statements.push(db.prepare(
        `INSERT INTO pins (workspace_id, id, project_id, item_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      ).bind(c.ws, id(r, 'id'), id(r, 'projectId'), id(r, 'itemId'),
        typeof r.position === 'number' && Number.isFinite(r.position) ? r.position : 1, t, t));
    } else if (k === 'journal') {
      statements.push(db.prepare(
        `INSERT INTO journal_entries (workspace_id, id, project_id, author_id, kind, body, next_action, blockers, refs, duration_min,
           work_date, ai_name, commit_ref, full_note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'id'), id(r, 'projectId'), c.userId, r.kind === 'session' ? 'session' : 'entry',
        str(r, 'body', { max: 10_000, allowEmpty: true, keepSpace: true }) ?? '', str(r, 'nextAction', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || null,
        str(r, 'blockers', { max: 5000, allowEmpty: true }) || null, str(r, 'refs', { max: 5000, allowEmpty: true }) || null,
        int(r, 'durationMin', 0, 1440, false), dateField(r, 'workDate') ?? null,
        str(r, 'aiName', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null, str(r, 'commit', { max: MAX_COMMIT_LENGTH, allowEmpty: true }) || null,
        str(r, 'fullNote', { max: MAX_FULL_NOTE_LENGTH, allowEmpty: true, keepSpace: true }) || null, instant(r, 'createdAt'), instant(r, 'updatedAt')));
    } else if (k === 'questions') {
      const status = oneOf(r, 'status', QUESTION_STATES);
      if (!status) throw badRequest('A question in the import has an unknown status.');
      statements.push(db.prepare(
        `INSERT INTO questions (workspace_id, id, project_id, author_id, question, status, answer, asked_by, answered_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'id'), id(r, 'projectId'), c.userId, str(r, 'question', { max: MAX_QUESTION_LENGTH, required: true }), status,
        str(r, 'answer', { max: MAX_ANSWER_LENGTH, allowEmpty: true }) || null, str(r, 'askedBy', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null,
        instant(r, 'answeredAt', false), instant(r, 'createdAt'), instant(r, 'updatedAt')));
    } else if (k === 'aiNotes') {
      // Connections are never exported, so this note belongs to none here. It can still be reviewed.
      statements.push(db.prepare(
        `INSERT INTO ai_sessions (workspace_id, id, project_id, ai_name, connection_id, started_at, status, note, sent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', ?, 'waiting', ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'id'), id(r, 'projectId'), str(r, 'aiName', { max: MAX_NAME_LENGTH, required: true }), instant(r, 'startedAt', false),
        str(r, 'note', { max: MAX_FULL_NOTE_LENGTH, required: true, keepSpace: true }), instant(r, 'sentAt'), instant(r, 'createdAt'), instant(r, 'updatedAt')));
    } else if (k === 'aiProposals') {
      const type = cleanType(r.type);
      if (!type) throw badRequest('A proposed project in the import has an unknown type.');
      statements.push(db.prepare(
        `INSERT INTO ai_proposals (workspace_id, id, ai_name, connection_id, name, type, description, note, sent_at, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, id(r, 'id'), str(r, 'aiName', { max: MAX_NAME_LENGTH, required: true }), str(r, 'name', { max: 120, required: true }), type,
        str(r, 'description', { max: MAX_DESCRIPTION_LENGTH, allowEmpty: true }) || null, str(r, 'note', { max: MAX_FULL_NOTE_LENGTH, required: true, keepSpace: true }),
        instant(r, 'sentAt'), instant(r, 'createdAt'), instant(r, 'updatedAt')));
    } else if (k === 'assets') {
      // Recorded as pending; the page uploads the original and a fresh thumbnail next.
      const assetId = id(r, 'id')!;
      const digest = str(r, 'digest', { max: 64, required: true })!;
      const thumbDigest = str(r, 'thumbDigest', { max: 64, required: true })!;
      if (!/^[0-9a-f]{64}$/.test(digest) || !/^[0-9a-f]{64}$/.test(thumbDigest)) throw badRequest('Digests must be SHA-256 hex.');
      const contentType = oneOf(r, 'contentType', IMAGE_TYPES);
      const thumbType = oneOf(r, 'thumbType', THUMB_TYPES);
      if (!contentType || !thumbType) throw badRequest('Unsupported image type in the import.');
      statements.push(db.prepare(
        `INSERT INTO assets (workspace_id, id, item_id, version, content_type, bytes, digest, width, height, original_key,
           thumb_type, thumb_bytes, thumb_digest, thumb_key, author_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, assetId, id(r, 'itemId'), int(r, 'version', 1, 100_000), contentType, int(r, 'bytes', 1, MAX_ORIGINAL_BYTES), digest,
        int(r, 'width', 1, 50_000, false), int(r, 'height', 1, 50_000, false), `w/${c.ws}/assets/${assetId}/original`,
        thumbType, int(r, 'thumbBytes', 1, MAX_THUMB_BYTES), thumbDigest, `w/${c.ws}/assets/${assetId}/thumb`, c.userId,
        instant(r, 'createdAt'), t));
    }
  }
  return {
    statements, status: 200,
    body: { kind, added: [...fresh.map(keyOf), ...resumed], skipped: records.length - fresh.length - resumed.length },
  };
}), { maxBody: 2_000_000 });
