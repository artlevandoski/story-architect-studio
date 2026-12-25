import { HttpError, badRequest, json, notFound, readJson } from './http';
import { RELEASE, recordError } from './monitor';
import { profilePicture } from './avatar';
import { requireMembership, resolveIdentity, type Env } from './identity';
import { idempotencyKey, runIdempotent, type WriteContext, type WritePlan } from './mutations';
import { ID_RE, newId } from '../../shared/ids';
import { addDays, isValidLocalDate } from '../../shared/dates';
import { joinNextAction } from '../../shared/nextAction';
import { byWorkDay, latestSession } from '../../shared/journal';
import { nextOccurrenceAfter, parseRule } from '../../shared/recurrence';
import { checkLink, checkProjectLink, MAX_DESCRIPTION_LENGTH, type ProjectLinkKind } from '../../shared/links';
import { TEMPLATE_VERSION, templateByKey } from '../../shared/templates';
import { cleanType, MAX_TYPE_LENGTH, typeColor } from '../../shared/projectTypes';
import {
  DECISION_STATES, MAX_DETAILS_LENGTH, MAX_LAST_ACTION_LENGTH, MAX_NAME_LENGTH, MAX_NEXT_ACTION_LENGTH, MAX_STANDING_LENGTH, PRIORITIES, PROJECT_STATES, TASK_TYPES,
  type AssetInfo, type Item, type JournalEntry, type Pin, type Project, type Question, type SessionInfo, type Standing, type StudioEnvironment, type Task,
} from '../../shared/types';

// ---------- row mapping ----------

export type Row = Record<string, unknown>;
export const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

export const PROJECT_SELECT = `SELECT p.*, ci.asset_id AS cover_asset, li.asset_id AS logo_asset,
  MAX(p.updated_at, COALESCE(p.session_started_at, ''),
    COALESCE((SELECT MAX(x.updated_at) FROM items x WHERE x.workspace_id = p.workspace_id AND x.project_id = p.id AND x.deleted_at IS NULL), ''),
    COALESCE((SELECT MAX(j.created_at) FROM journal_entries j WHERE j.workspace_id = p.workspace_id AND j.project_id = p.id AND j.deleted_at IS NULL), ''),
    COALESCE((SELECT MAX(q.updated_at) FROM questions q WHERE q.workspace_id = p.workspace_id AND q.project_id = p.id AND q.deleted_at IS NULL), '')
  ) AS last_used_at,
  (SELECT COUNT(*) FROM questions q WHERE q.workspace_id = p.workspace_id AND q.project_id = p.id AND q.status = 'open' AND q.deleted_at IS NULL) AS open_questions
  FROM projects p
  LEFT JOIN items ci ON ci.workspace_id = p.workspace_id AND ci.id = p.cover_item_id AND ci.deleted_at IS NULL
  LEFT JOIN items li ON li.workspace_id = p.workspace_id AND li.id = p.logo_item_id AND li.deleted_at IS NULL
  WHERE p.workspace_id = ? AND p.deleted_at IS NULL`;

/** Null when nothing works, is half done or is broken: a report needs one of them. */
export const toStanding = (r: Row): Standing | null => (r.standing_works || r.standing_half_done || r.standing_broken
  ? { works: s(r.standing_works), halfDone: s(r.standing_half_done), broken: s(r.standing_broken), date: String(r.standing_date ?? ''), by: s(r.standing_by) }
  : null);

export const toProject = (r: Row): Project => ({
  id: String(r.id), name: String(r.name), type: String(r.type), color: typeColor(String(r.type)),
  state: r.state as Project['state'], favorite: r.favorite === 1, lastAction: s(r.last_action), nextAction: s(r.next_action),
  nextSteps: s(r.next_steps), standing: toStanding(r), openQuestions: Number(r.open_questions ?? 0),
  createdAt: String(r.created_at), updatedAt: String(r.updated_at), revision: Number(r.revision),
  coverItemId: s(r.cover_item_id), coverAssetId: r.cover_item_id ? s(r.cover_asset) : null,
  logoItemId: s(r.logo_item_id), logoAssetId: r.logo_item_id ? s(r.logo_asset) : null,
  description: s(r.description), githubUrl: s(r.github_url), websiteUrl: s(r.website_url),
  templateKey: s(r.template_key),
  sessionStartedAt: s(r.session_started_at),
  ...(r.last_used_at ? { lastUsedAt: String(r.last_used_at) } : {}),
});

/** Items with their tags, link and current artwork version in one query. */
export const ITEM_SELECT = `SELECT i.*,
    (SELECT json_group_array(t.name) FROM item_tags x JOIN tags t ON t.workspace_id = x.workspace_id AND t.id = x.tag_id
      WHERE x.workspace_id = i.workspace_id AND x.item_id = i.id) AS tags_json,
    l.url AS link_url, l.host AS link_host, l.provider AS link_provider, l.private AS link_private,
    a.id AS a_id, a.version AS a_version, a.status AS a_status, a.content_type AS a_type, a.bytes AS a_bytes,
    a.width AS a_width, a.height AS a_height, a.created_at AS a_created
  FROM items i
  LEFT JOIN links l ON l.workspace_id = i.workspace_id AND l.item_id = i.id
  LEFT JOIN assets a ON a.workspace_id = i.workspace_id AND a.id = i.asset_id
  WHERE i.workspace_id = ? AND i.deleted_at IS NULL`;

export const toAsset = (r: Row, p = ''): AssetInfo => ({
  id: String(r[p + 'id']), itemId: String(r[p ? 'id' : 'item_id']), version: Number(r[p + 'version']),
  status: r[p + 'status'] as AssetInfo['status'], contentType: String(r[p + 'type'] ?? r.content_type),
  bytes: Number(r[p + 'bytes']), width: r[p + 'width'] == null ? null : Number(r[p + 'width']),
  height: r[p + 'height'] == null ? null : Number(r[p + 'height']), createdAt: String(r[p + 'created'] ?? r.created_at),
});

export const toItem = (r: Row): Item => ({
  id: String(r.id), projectId: s(r.project_id), kind: r.kind as Item['kind'], title: String(r.title),
  body: String(r.body ?? ''), approval: s(r.approval_state), decidedBy: s(r.decided_by),
  artRole: (s(r.art_role) as Item['artRole']) ?? null,
  tags: r.tags_json ? (JSON.parse(String(r.tags_json)) as string[]).sort((a, b) => a.localeCompare(b)) : [],
  link: r.link_url ? { url: String(r.link_url), host: String(r.link_host), provider: String(r.link_provider), private: r.link_private === 1 } : null,
  asset: r.a_id ? toAsset(r, 'a_') : null,
  createdAt: String(r.created_at), updatedAt: String(r.updated_at), revision: Number(r.revision),
});

export const toTask = (r: Row): Task => {
  const dueDate = s(r.due_date);
  const recurrence = s(r.recurrence);
  let nextDue = dueDate;
  if (recurrence && dueDate) {
    const rule = parseRule(recurrence);
    // The next occurrence after the last one completed; earlier missed ones are not carried forward.
    if (rule.ok) nextDue = nextOccurrenceAfter(dueDate, rule.rule, s(r.last_done));
  }
  return {
    id: String(r.item_id), projectId: s(r.project_id), title: String(r.title), dueDate,
    priority: r.priority as Task['priority'], completedAt: s(r.completed_at),
    createdAt: String(r.created_at), updatedAt: String(r.updated_at), revision: Number(r.revision),
    sourceItemId: s(r.source_item_id), type: r.task_type === 'test' ? 'test' : 'todo', details: String(r.details ?? ''), recurrence, nextDue,
  };
};
export const toQuestion = (r: Row): Question => ({
  id: String(r.id), projectId: String(r.project_id), question: String(r.question), status: r.status as Question['status'],
  answer: s(r.answer), askedBy: s(r.asked_by), answeredAt: s(r.answered_at),
  createdAt: String(r.created_at), updatedAt: String(r.updated_at), revision: Number(r.revision),
});
export const toJournal = (r: Row): JournalEntry => ({
  id: String(r.id), projectId: String(r.project_id), authorId: String(r.author_id), authorName: String(r.author_name ?? ''),
  kind: r.kind as JournalEntry['kind'], body: String(r.body ?? ''), nextAction: s(r.next_action), blockers: s(r.blockers),
  refs: s(r.refs), durationMin: r.duration_min === null || r.duration_min === undefined ? null : Number(r.duration_min),
  workDate: s(r.work_date), aiName: s(r.ai_name), commit: s(r.commit_ref), hasFullNote: r.has_full_note === 1, createdAt: String(r.created_at), revision: Number(r.revision),
});

export const TASK_SELECT = `SELECT t.item_id, i.project_id, i.title, i.body AS details, i.source_item_id, t.task_type, t.due_date, t.priority, t.completed_at,
  t.created_at, t.updated_at, t.revision, t.recurrence,
  (SELECT MAX(o.occurrence_date) FROM task_occurrences o WHERE o.workspace_id = t.workspace_id AND o.task_id = t.item_id) AS last_done
  FROM tasks t JOIN items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id
  WHERE t.workspace_id = ? AND t.deleted_at IS NULL AND i.deleted_at IS NULL`;

/** The day for sorting in SQL. Without a work date it is the UTC day, which can be one off the local day. */
export const JOURNAL_DAY = 'COALESCE(j.work_date, substr(j.created_at, 1, 10))';
/** Everything but the full note, which can be long and is read on its own. */
export const JOURNAL_COLUMNS = `j.id, j.project_id, j.author_id, j.kind, j.body, j.next_action, j.blockers, j.refs, j.duration_min, j.work_date,
  j.ai_name, j.commit_ref, j.full_note IS NOT NULL AS has_full_note, j.created_at, j.revision, u.display_name AS author_name`;
export const JOURNAL_FROM = ` FROM journal_entries j
  JOIN users u ON u.id = j.author_id WHERE j.workspace_id = ? AND j.deleted_at IS NULL`;
export const JOURNAL_SELECT = `SELECT ${JOURNAL_COLUMNS}${JOURNAL_FROM}`;
export const QUESTION_SELECT = 'SELECT * FROM questions q WHERE q.workspace_id = ? AND q.deleted_at IS NULL';

// ---------- validation ----------

export function str(body: Row, key: string, opts: { max: number; required?: boolean; allowEmpty?: boolean; keepSpace?: boolean }): string | undefined {
  const v = body[key];
  if (v === undefined || v === null) {
    if (opts.required) throw badRequest(`${key} is required.`);
    return undefined;
  }
  if (typeof v !== 'string') throw badRequest(`${key} must be text.`);
  const t = v.trim();
  if (!t && !opts.allowEmpty) throw badRequest(`${key} cannot be empty.`);
  if (t.length > opts.max) throw badRequest(`${key} is too long.`);
  // Imports keep text exactly as exported.
  return opts.keepSpace && t ? v : t;
}
export function id(body: Row, key: string, required = true): string | undefined {
  const v = body[key];
  if (v === undefined || v === null) {
    if (required) throw badRequest(`${key} is required.`);
    return undefined;
  }
  if (typeof v !== 'string' || !ID_RE.test(v)) throw badRequest(`${key} must be an opaque ID.`);
  return v;
}
/** A project type from a request: a built-in type or a custom name. Undefined when not sent. */
export function projectType(body: Row): string | undefined {
  if (body.type === undefined || body.type === null) return undefined;
  const t = cleanType(body.type);
  if (!t) throw badRequest(`type must be 1 to ${MAX_TYPE_LENGTH} characters.`);
  return t;
}

export function oneOf<T extends string>(body: Row, key: string, values: readonly T[]): T | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (!values.includes(v as T)) throw badRequest(`${key} is not a supported value.`);
  return v as T;
}
export function revision(body: Row): number {
  const v = body.revision;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw badRequest('revision is required.');
  return v;
}
export function int(body: Row, key: string, min: number, max: number, required = true): number | null {
  const v = body[key];
  if (v === undefined || v === null) {
    if (required) throw badRequest(`${key} is required.`);
    return null;
  }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw badRequest(`${key} is out of range.`);
  return v;
}
export function dateField(body: Row, key: string): string | null | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!isValidLocalDate(v)) throw badRequest(`${key} must be a calendar date (YYYY-MM-DD).`);
  return v;
}
export function isoInstant(body: Row, key: string): string {
  const v = body[key];
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v)) || !/Z$|[+-]\d{2}:\d{2}$/.test(v)) {
    throw badRequest(`${key} must be an ISO instant with an offset.`);
  }
  return new Date(v).toISOString();
}
export function zone(body: Row): string {
  const z = str(body, 'zone', { max: 64, required: true })!;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
  } catch {
    throw badRequest('zone must be an IANA time zone.');
  }
  return z;
}
/** The device's time zone, only used to tell which day a moment falls on. UTC when missing or unknown. */
export function dayZone(v: unknown): string {
  try {
    if (typeof v === 'string' && v) return new Intl.DateTimeFormat('en-US', { timeZone: v }).resolvedOptions().timeZone;
  } catch { /* unknown zone */ }
  return 'UTC';
}
/** A calendar date for work already done: not in the future (a day of slack for time zones). */
export function pastDate(body: Row, key: string, name: string): string | null | undefined {
  const d = dateField(body, key);
  if (d && d > addDays(new Date().toISOString().slice(0, 10), 1)) throw badRequest(`The ${name} cannot be in the future.`);
  return d;
}

/**
 * The next action from a request; undefined when not sent. With nextSteps the
 * action is one line. Without it, the text is kept whole, as older versions
 * send it. Together they fit where a session keeps them as one text.
 */
export function nextActionFields(body: Row): { nextAction: string | null; nextSteps: string | null } | undefined {
  if (body.nextAction === undefined && body.nextSteps === undefined) return undefined;
  const text = str(body, 'nextAction', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || null;
  const nextSteps = str(body, 'nextSteps', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || null;
  if (nextSteps && !text) throw badRequest('Write the next action above its steps.');
  const nextAction = text && typeof body.nextSteps === 'string' ? text.replace(/\s*[\r\n]+\s*/g, ' ') : text;
  if (nextAction && joinNextAction(nextAction, nextSteps).length > MAX_NEXT_ACTION_LENGTH) throw badRequest('The next action and its steps are too long together.');
  return { nextAction, nextSteps };
}

/** Where things stand, from a request: undefined when not sent, null to clear it. All three texts are replaced together. */
export function standingField(body: Row): Standing | null | undefined {
  if (body.standing === undefined) return undefined;
  if (body.standing === null) return null;
  if (typeof body.standing !== 'object' || Array.isArray(body.standing)) throw badRequest('standing is not valid.');
  const v = body.standing as Row;
  const part = (key: string) => str(v, key, { max: MAX_STANDING_LENGTH, allowEmpty: true }) || null;
  const [works, halfDone, broken] = [part('works'), part('halfDone'), part('broken')];
  if (!works && !halfDone && !broken) return null;
  const date = pastDate(v, 'date', 'date');
  if (!date) throw badRequest('Add the date of the report.');
  return { works, halfDone, broken, date, by: str(v, 'by', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null };
}

/** Tag names: trimmed, single-spaced, no leading #, at most 20 per item and 40 characters each. */
export function tagList(body: Row): string[] | undefined {
  const v = body.tags;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 20 || v.some((t) => typeof t !== 'string')) throw badRequest('tags must be a list of up to 20 names.');
  const out = new Map<string, string>();
  for (const raw of v as string[]) {
    const t = raw.replace(/^#+/, '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (t.length > 40) throw badRequest('A tag is too long.');
    out.set(t.toLowerCase(), t);
  }
  return [...out.values()];
}

/** A repeat rule from the request body: undefined when absent, null to stop repeating. */
export function recurrenceField(body: Row, zoneName?: string): string | null | undefined {
  const v = body.recurrence;
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw badRequest('recurrence must be a repeat rule.');
  const r = parseRule(v, zoneName);
  if (!r.ok) throw badRequest(r.reason);
  return v.replace(/^RRULE:/i, '').toUpperCase();
}

// ---------- reads ----------

/**
 * Not found, or in the trash. A change saved offline before something was moved
 * to the trash elsewhere arrives here; say why it was not applied.
 */
async function missing(db: D1Database, ws: string, table: 'projects' | 'items', id: string): Promise<HttpError> {
  const gone = await db.prepare(`SELECT 1 FROM ${table} WHERE workspace_id = ? AND id = ? AND deleted_at IS NOT NULL`).bind(ws, id).first();
  if (!gone) return notFound();
  return new HttpError(404, 'in_trash', table === 'projects'
    ? 'That project is in the trash, so this change was not applied. Restore the project from Trash first, or save this somewhere else.'
    : 'This is in the trash, so the change was not applied. Restore it from Trash first if you still want it.');
}

export async function projectOrThrow(db: D1Database, ws: string, projectId: string): Promise<Project> {
  const r = await db.prepare(PROJECT_SELECT + ' AND p.id = ?').bind(ws, projectId).first<Row>();
  if (!r) throw await missing(db, ws, 'projects', projectId);
  return toProject(r);
}
export async function itemOrThrow(db: D1Database, ws: string, itemId: string): Promise<Item> {
  const r = await db.prepare(ITEM_SELECT + ' AND i.id = ?').bind(ws, itemId).first<Row>();
  if (!r) throw await missing(db, ws, 'items', itemId);
  return toItem(r);
}
export async function taskOrThrow(db: D1Database, ws: string, taskId: string): Promise<Task> {
  const r = await db.prepare(TASK_SELECT + ' AND t.item_id = ?').bind(ws, taskId).first<Row>();
  if (!r) throw await missing(db, ws, 'items', taskId);
  return toTask(r);
}

/**
 * The latest session of a project by work day. SQL narrows it to the last two
 * days it can fall on; the device's zone then decides which is latest.
 */
const LATEST_SESSIONS = ` AND j.kind = 'session' AND ${JOURNAL_DAY} >= date((
    SELECT MAX(COALESCE(k.work_date, substr(k.created_at, 1, 10))) FROM journal_entries k
    WHERE k.workspace_id = j.workspace_id AND k.project_id = j.project_id AND k.kind = 'session' AND k.deleted_at IS NULL), '-1 day')`;
export async function lastSessionOf(db: D1Database, ws: string, projectId: string, zone: string): Promise<JournalEntry | null> {
  const { results } = await db.prepare(JOURNAL_SELECT + ' AND j.project_id = ?' + LATEST_SESSIONS).bind(ws, projectId).all<Row>();
  return latestSession(results.map(toJournal), zone);
}
/** The latest session of every project. */
export async function lastSessions(db: D1Database, ws: string, zone: string): Promise<JournalEntry[]> {
  const { results } = await db.prepare(JOURNAL_SELECT + LATEST_SESSIONS).bind(ws).all<Row>();
  const seen = new Set<string>();
  return results.map(toJournal).sort(byWorkDay(zone)).filter((j) => !seen.has(j.projectId) && seen.add(j.projectId));
}

async function projectDetail(db: D1Database, ws: string, projectId: string, zone: string) {
  const project = await projectOrThrow(db, ws, projectId);
  const [items, pins, tasks, journal, questions] = await db.batch([
    db.prepare(ITEM_SELECT + ' AND i.project_id = ? ORDER BY i.created_at DESC').bind(ws, projectId),
    db.prepare('SELECT id, item_id, position FROM pins WHERE workspace_id = ? AND project_id = ? AND deleted_at IS NULL ORDER BY position')
      .bind(ws, projectId),
    db.prepare(TASK_SELECT + ' AND i.project_id = ? ORDER BY t.due_date IS NULL, t.due_date, t.created_at').bind(ws, projectId),
    db.prepare(JOURNAL_SELECT + ' AND j.project_id = ? ORDER BY ' + JOURNAL_DAY + ' DESC, j.created_at DESC LIMIT 50').bind(ws, projectId),
    db.prepare(QUESTION_SELECT + " AND q.project_id = ? ORDER BY q.status <> 'open', q.created_at DESC").bind(ws, projectId),
  ]);
  const lastSession = await lastSessionOf(db, ws, projectId, zone);
  const itemList = (items!.results as Row[]).map(toItem);
  const byId = new Map(itemList.map((i) => [i.id, i]));
  return {
    project,
    items: itemList,
    pins: (pins!.results as Row[]).flatMap((r): Pin[] => {
      const item = byId.get(String(r.item_id));
      return item ? [{ id: String(r.id), projectId, itemId: item.id, position: Number(r.position), item }] : [];
    }),
    tasks: (tasks!.results as Row[]).map(toTask),
    journal: (journal!.results as Row[]).map(toJournal).sort(byWorkDay(zone)),
    lastSession,
    questions: (questions!.results as Row[]).map(toQuestion),
  };
}

// ---------- router ----------

export type Handler = (c: Ctx) => Promise<Response>;
export interface Ctx {
  request: Request; env: Env; url: URL; params: string[]; ws: string; userId: string; body: Row;
  write: WriteContext;
}
interface RouteOptions {
  /** The handler reads the raw request body itself (uploads). No JSON parsing and no idempotency ledger. */
  raw?: boolean;
  /** JSON body limit in bytes (default 64 KB). */
  maxBody?: number;
  /** A POST that only reads (for example, a duplicate check); no idempotency key needed. */
  readOnly?: boolean;
}
const routes: { method: string; re: RegExp; handler: Handler; opts: RouteOptions }[] = [];
export const on = (method: string, path: string, handler: Handler, opts: RouteOptions = {}) =>
  routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '([^/]+)') + '$'), handler, opts });

/**
 * Writes must come from the studio's own pages. Browsers send Sec-Fetch-Site and
 * Origin on cross-site requests; either one naming another site is refused, so a
 * signed-in browser cannot be made to write from someone else's page.
 */
export function refuseCrossSite(request: Request, url: URL) {
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if ((site && site !== 'same-origin' && site !== 'none') || (origin && origin !== url.origin)) {
    throw new HttpError(403, 'cross_site', 'This request did not come from the studio.');
  }
}

function studioEnvironment(env: Env): StudioEnvironment {
  const e = env.APP_ENV;
  return e === 'production' || e === 'staging' || e === 'self-hosted' ? e : 'local';
}

export async function handleApi(request: Request, env: Env): Promise<Response> {
  try {
    const url = new URL(request.url);
    const isWrite = request.method !== 'GET' && request.method !== 'HEAD';
    if (isWrite) refuseCrossSite(request, url);
    const identity = await resolveIdentity(request, env);
    if (env.API_LIMITER) {
      const { success } = await env.API_LIMITER.limit({ key: identity.userId });
      if (!success) throw new HttpError(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');
    }

    if (url.pathname === '/api/session' && request.method === 'GET') {
      const { results } = await env.DB.prepare(
        `SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = ? AND w.deleted_at IS NULL ORDER BY w.created_at`,
      ).bind(identity.userId).all<{ id: string; name: string; role: string }>();
      const pic = await env.DB.prepare('SELECT avatar_updated_at FROM users WHERE id = ? AND avatar IS NOT NULL')
        .bind(identity.userId).first<{ avatar_updated_at: string }>();
      const body: SessionInfo = {
        user: { id: identity.userId, displayName: identity.displayName, email: identity.email, avatarVersion: pic?.avatar_updated_at ?? null },
        workspaces: results, identity: identity.kind,
        signOutUrl: identity.kind === 'access' ? '/cdn-cgi/access/logout' : null,
        environment: studioEnvironment(env), release: RELEASE,
      };
      return json(body);
    }

    if (url.pathname === '/api/me/avatar') return await profilePicture(request, env, identity.userId);

    const m = /^\/api\/w\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!m) throw notFound();
    const [, ws, rest] = m as unknown as [string, string, string];
    if (!ID_RE.test(ws)) throw notFound();
    await requireMembership(env.DB, ws, identity.userId, isWrite);

    for (const r of routes) {
      if (r.method !== request.method) continue;
      const pm = r.re.exec(rest);
      if (!pm) continue;
      if (pm.slice(1).some((p) => !ID_RE.test(p) && !/^[a-z]+$/.test(p))) throw notFound();
      const jsonWrite = isWrite && !r.opts.raw;
      const body = jsonWrite && request.method !== 'DELETE' ? await readJson(request, r.opts.maxBody) : {};
      const ctx: Ctx = {
        request, env, url, params: pm.slice(1), ws, userId: identity.userId, body,
        write: jsonWrite && !r.opts.readOnly
          ? { db: env.DB, workspaceId: ws, userId: identity.userId, idempotencyKey: idempotencyKey(request) }
          : (undefined as unknown as WriteContext),
      };
      return await r.handler(ctx);
    }
    throw notFound();
  } catch (e) {
    if (e instanceof HttpError) {
      const body: { error: { code: string; message: string; current?: unknown } } = { error: { code: e.code, message: e.message } };
      if (e.current !== undefined) body.error.current = e.current;
      return json(body, e.status);
    }
    // Log only the error class; never request bodies, notes or URLs.
    const kind = e instanceof Error ? e.name : 'unknown';
    console.error('api_error', kind);
    await recordError(env, kind);
    return json({ error: { code: 'internal', message: 'Something went wrong. Try again.' } }, 500);
  }
}

export const now = () => new Date().toISOString();
export const write = (c: Ctx, op: string, plan: () => Promise<WritePlan>) =>
  runIdempotent(c.write, op, { params: c.params, body: c.body }, plan);

// ---------- projects ----------

on('GET', '/projects', async (c) => {
  const { results } = await c.env.DB.prepare(
    PROJECT_SELECT + ' AND p.archived_at IS NULL ORDER BY p.favorite DESC, p.updated_at DESC',
  ).bind(c.ws).all<Row>();
  return json(results.map(toProject));
});

/** A new project with nothing in it yet. */
export const blankProject = (pid: string, name: string, type: string, state: Project['state'], t: string): Project => ({
  id: pid, name, type, color: typeColor(type), state, favorite: false, lastAction: null, nextAction: null, nextSteps: null, standing: null, createdAt: t, updatedAt: t, revision: 1,
  coverItemId: null, coverAssetId: null, logoItemId: null, logoAssetId: null,
  description: null, githubUrl: null, websiteUrl: null,
  templateKey: null, sessionStartedAt: null,
});

on('POST', '/projects', (c) => write(c, 'project.create', async () => {
  const pid = id(c.body, 'id')!;
  const name = str(c.body, 'name', { max: 120, required: true })!;
  const templateKey = str(c.body, 'template', { max: 40 });
  const template = templateKey ? templateByKey(templateKey) : undefined;
  if (templateKey && !template) throw badRequest('template is not a supported value.');
  const type = projectType(c.body) ?? template?.type ?? 'General';
  const color = typeColor(type);
  const state = oneOf(c.body, 'state', PROJECT_STATES) ?? 'idea';
  const nextAction = str(c.body, 'nextAction', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true }) || template?.nextAction || null;
  const t = now();
  const db = c.env.DB;
  const project: Project = { ...blankProject(pid, name, type, state, t), nextAction, templateKey: template?.key ?? null };
  const statements = [db.prepare(
    `INSERT INTO projects (workspace_id, id, name, type, color, state, next_action, template_key, template_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(c.ws, pid, name, type, color, state, nextAction, template?.key ?? null, template ? TEMPLATE_VERSION : null, t, t)];
  // Template defaults are copied once, now. Later template changes never reach this project.
  if (template) {
    template.notes.forEach((n, i) => {
      const nid = newId();
      // Stagger timestamps so the notes keep the template's order.
      const at = new Date(Date.parse(t) - i).toISOString();
      statements.push(db.prepare(
        "INSERT INTO items (workspace_id, id, project_id, kind, title, body, created_at, updated_at) VALUES (?, ?, ?, 'note', ?, ?, ?, ?)",
      ).bind(c.ws, nid, pid, n.title, n.body, at, at));
      if (i === 0) {
        statements.push(db.prepare(
          'INSERT INTO pins (workspace_id, id, project_id, item_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
        ).bind(c.ws, newId(), pid, nid, t, t));
      }
    });
    for (const title of template.tasks) {
      const tid = newId();
      statements.push(
        db.prepare("INSERT INTO items (workspace_id, id, project_id, kind, title, created_at, updated_at) VALUES (?, ?, ?, 'task', ?, ?, ?)")
          .bind(c.ws, tid, pid, title, t, t),
        db.prepare('INSERT INTO tasks (workspace_id, item_id, created_at, updated_at) VALUES (?, ?, ?, ?)').bind(c.ws, tid, t, t),
      );
    }
  }
  return { statements, status: 201, body: project };
}));

on('GET', '/projects/:id', async (c) => json(await projectDetail(c.env.DB, c.ws, c.params[0]!, dayZone(c.request.headers.get('x-time-zone')))));

on('PATCH', '/projects/:id', (c) => write(c, 'project.update', async () => {
  const pid = c.params[0]!;
  const db = c.env.DB;
  const current = await projectOrThrow(db, c.ws, pid);
  const rev = revision(c.body);
  if (rev !== current.revision) throw new HttpError(409, 'conflict', 'This project changed elsewhere.', current);
  let coverItemId = current.coverItemId;
  let coverAssetId = current.coverAssetId;
  if (c.body.coverItemId !== undefined) {
    coverItemId = id(c.body, 'coverItemId', false) ?? null;
    coverAssetId = null;
    if (coverItemId) {
      const art = await itemOrThrow(db, c.ws, coverItemId);
      if (art.kind !== 'artwork' || art.projectId !== pid) throw badRequest('The cover must be artwork in this project.');
      coverAssetId = art.asset?.id ?? null;
    }
  }
  let logoItemId = current.logoItemId;
  let logoAssetId = current.logoAssetId;
  if (c.body.logoItemId !== undefined) {
    logoItemId = id(c.body, 'logoItemId', false) ?? null;
    logoAssetId = null;
    if (logoItemId) {
      const art = await itemOrThrow(db, c.ws, logoItemId);
      if (art.kind !== 'artwork' || art.projectId !== pid) throw badRequest('The logo must be artwork in this project.');
      logoAssetId = art.asset?.id ?? null;
    }
  }
  const projectLink = (field: 'githubUrl' | 'websiteUrl', kind: ProjectLinkKind) => {
    const v = c.body[field];
    if (v === undefined) return current[field];
    if (v === null || (typeof v === 'string' && !v.trim())) return null;
    const check = checkProjectLink(kind, v);
    if (!check.ok) throw badRequest(check.reason);
    return check.url;
  };
  const standing = standingField(c.body);
  const planned = nextActionFields(c.body);
  const next: Project = {
    ...current,
    name: str(c.body, 'name', { max: 120 }) ?? current.name,
    type: projectType(c.body) ?? current.type,
    state: oneOf(c.body, 'state', PROJECT_STATES) ?? current.state,
    favorite: typeof c.body.favorite === 'boolean' ? c.body.favorite : current.favorite,
    lastAction: c.body.lastAction === undefined ? current.lastAction : (str(c.body, 'lastAction', { max: MAX_LAST_ACTION_LENGTH, allowEmpty: true }) || null),
    ...(planned ?? {}),
    // A device that has not updated yet sends the action without its steps: keep them while the action is the same.
    ...(planned && c.body.nextSteps === undefined && planned.nextAction === current.nextAction ? { nextSteps: current.nextSteps } : {}),
    ...(standing === undefined ? {} : { standing }),
    coverItemId, coverAssetId, logoItemId, logoAssetId,
    description: c.body.description === undefined ? current.description
      : (str(c.body, 'description', { max: MAX_DESCRIPTION_LENGTH, allowEmpty: true }) || null),
    githubUrl: projectLink('githubUrl', 'github'),
    websiteUrl: projectLink('websiteUrl', 'website'),
    updatedAt: now(), revision: current.revision + 1,
  };
  next.color = typeColor(next.type);
  return {
    statements: [
      db.prepare(
        `UPDATE projects SET name = ?, type = ?, color = ?, state = ?, favorite = ?, last_action = ?, next_action = ?, next_steps = ?,
           standing_works = ?, standing_half_done = ?, standing_broken = ?, standing_date = ?, standing_by = ?, cover_item_id = ?,
           logo_item_id = ?, description = ?, github_url = ?, website_url = ?, updated_at = ?, revision = ?
         WHERE workspace_id = ? AND id = ? AND revision = ?`,
      ).bind(next.name, next.type, next.color, next.state, next.favorite ? 1 : 0, next.lastAction, next.nextAction, next.nextSteps,
        next.standing?.works ?? null, next.standing?.halfDone ?? null, next.standing?.broken ?? null, next.standing?.date ?? null, next.standing?.by ?? null, next.coverItemId,
        next.logoItemId, next.description, next.githubUrl, next.websiteUrl, next.updatedAt, next.revision, c.ws, pid, rev),
      db.prepare(
        `INSERT INTO revisions (workspace_id, id, entity_type, entity_id, entity_revision, snapshot, author_id, created_at)
         SELECT ?, ?, 'project', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM projects WHERE workspace_id = ? AND id = ? AND revision = ? AND updated_at = ?)`,
      ).bind(c.ws, newId(), pid, current.revision, JSON.stringify({ name: current.name, lastAction: current.lastAction, nextAction: current.nextAction, nextSteps: current.nextSteps, standing: current.standing, state: current.state }),
        c.userId, next.updatedAt, c.ws, pid, next.revision, next.updatedAt),
    ],
    status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This project changed elsewhere.', await projectOrThrow(db, c.ws, pid)) },
  };
}));

// ---------- items: capture, inbox, file ----------

on('GET', '/inbox', async (c) => {
  const { results } = await c.env.DB.prepare(
    ITEM_SELECT + " AND i.project_id IS NULL AND i.kind IN ('idea', 'note', 'link', 'artwork', 'decision') ORDER BY i.created_at DESC",
  ).bind(c.ws).all<Row>();
  return json(results.map(toItem));
});

on('POST', '/items', (c) => write(c, 'item.create', async () => {
  const db = c.env.DB;
  const iid = id(c.body, 'id')!;
  const kind = oneOf(c.body, 'kind', ['idea', 'note', 'link', 'decision'] as const) ?? 'idea';
  const body = str(c.body, 'body', { max: 20_000, allowEmpty: true }) ?? '';
  const projectId = id(c.body, 'projectId', false) ?? null;
  if (projectId) await projectOrThrow(db, c.ws, projectId);
  const tags = tagList(c.body) ?? [];
  const approval = kind === 'decision' ? (oneOf(c.body, 'approval', DECISION_STATES) ?? 'proposed') : null;
  const decidedBy = kind === 'decision' ? str(c.body, 'decidedBy', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null : null;
  let link: Item['link'] = null;
  if (kind === 'link') {
    const check = checkLink(c.body.url);
    if (!check.ok) throw badRequest(check.reason);
    link = { url: check.url, host: check.host, provider: check.provider, private: c.body.private === true };
  }
  const title = str(c.body, 'title', { max: 500, required: kind !== 'link' }) || (link ? `${link.provider} · ${link.host}` : '');
  const t = now();
  const item: Item = { id: iid, projectId, kind, title, body, approval, decidedBy, tags, link, asset: null, createdAt: t, updatedAt: t, revision: 1 };
  const statements = [db.prepare(
    'INSERT INTO items (workspace_id, id, project_id, kind, title, body, approval_state, decided_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(c.ws, iid, projectId, kind, title, body, approval, decidedBy, t, t)];
  if (link) {
    statements.push(db.prepare(
      'INSERT INTO links (workspace_id, item_id, url, host, provider, private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(c.ws, iid, link.url, link.host, link.provider, link.private ? 1 : 0, t, t));
  }
  statements.push(...tagStatements(db, c.ws, iid, tags, t, null));
  return { statements, status: 201, body: item };
}));

/**
 * Statements that set an item's tags. With a condition, every statement only
 * runs if the guarded item update in the same batch succeeded.
 */
export function tagStatements(db: D1Database, ws: string, itemId: string, tags: string[], t: string, cond: { revision: number; updatedAt: string } | null): D1PreparedStatement[] {
  const where = cond ? ' AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND revision = ? AND updated_at = ?)' : '';
  const condArgs = cond ? [ws, itemId, cond.revision, cond.updatedAt] : [];
  const out: D1PreparedStatement[] = [];
  if (cond) out.push(db.prepare('DELETE FROM item_tags WHERE workspace_id = ? AND item_id = ?' + where).bind(ws, itemId, ...condArgs));
  for (const name of tags) {
    out.push(
      db.prepare(`INSERT OR IGNORE INTO tags (workspace_id, id, name, created_at) SELECT ?, ?, ?, ? WHERE 1 = 1${where}`)
        .bind(ws, newId(), name, t, ...condArgs),
      db.prepare(`INSERT OR IGNORE INTO item_tags (workspace_id, item_id, tag_id, created_at)
          SELECT ?, ?, id, ? FROM tags WHERE workspace_id = ? AND name = ?${where}`)
        .bind(ws, itemId, t, ws, name, ...condArgs),
    );
  }
  return out;
}

/** File an item into a project (or back to the Inbox with projectId null). The item moves; it is never copied. */
on('POST', '/items/:id/file', (c) => write(c, 'item.file', async () => {
  const iid = c.params[0]!;
  const current = await itemOrThrow(c.env.DB, c.ws, iid);
  const rev = revision(c.body);
  if (rev !== current.revision) throw new HttpError(409, 'conflict', 'This item changed elsewhere.', current);
  const projectId = id(c.body, 'projectId', false) ?? null;
  if (projectId) await projectOrThrow(c.env.DB, c.ws, projectId);
  const t = now();
  // In another project the picture is nobody's logo or cover, so it is listed as ordinary artwork there.
  const artRole = projectId === current.projectId ? current.artRole ?? null : null;
  const next: Item = { ...current, projectId, artRole, updatedAt: t, revision: rev + 1 };
  const statements = [c.env.DB.prepare(
    'UPDATE items SET project_id = ?, art_role = ?, updated_at = ?, revision = ? WHERE workspace_id = ? AND id = ? AND revision = ?',
  ).bind(projectId, artRole, t, rev + 1, c.ws, iid, rev)];
  // Pins belong to a project board; moving the item removes pins on other boards (never the item).
  statements.push(c.env.DB.prepare(
    `UPDATE pins SET deleted_at = ?, updated_at = ?, revision = revision + 1
     WHERE workspace_id = ? AND item_id = ? AND deleted_at IS NULL AND project_id IS NOT ?
       AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND revision = ?)`,
  ).bind(t, t, c.ws, iid, projectId, c.ws, iid, rev + 1));
  // A cover and a logo belong to their project too.
  statements.push(c.env.DB.prepare(
    `UPDATE projects SET cover_item_id = NULL, updated_at = ?, revision = revision + 1
     WHERE workspace_id = ? AND cover_item_id = ? AND id IS NOT ?
       AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND revision = ?)`,
  ).bind(t, c.ws, iid, projectId, c.ws, iid, rev + 1));
  statements.push(c.env.DB.prepare(
    `UPDATE projects SET logo_item_id = NULL, updated_at = ?, revision = revision + 1
     WHERE workspace_id = ? AND logo_item_id = ? AND id IS NOT ?
       AND EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND id = ? AND revision = ?)`,
  ).bind(t, c.ws, iid, projectId, c.ws, iid, rev + 1));
  return {
    statements, status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This item changed elsewhere.', await itemOrThrow(c.env.DB, c.ws, iid)) },
  };
}));

// ---------- pins ----------

on('POST', '/projects/:id/pins', (c) => write(c, 'pin.create', async () => {
  const projectId = c.params[0]!;
  await projectOrThrow(c.env.DB, c.ws, projectId);
  const pinId = id(c.body, 'id')!;
  const itemId = id(c.body, 'itemId')!;
  const item = await itemOrThrow(c.env.DB, c.ws, itemId);
  if (item.projectId !== projectId) throw badRequest('File the item into this project before pinning it.');
  if (item.kind === 'task') throw badRequest('Tasks live in the task list, not on the board.');
  const existing = await c.env.DB.prepare(
    'SELECT id, position FROM pins WHERE workspace_id = ? AND project_id = ? AND item_id = ?',
  ).bind(c.ws, projectId, itemId).first<{ id: string; position: number }>();
  const max = await c.env.DB.prepare(
    'SELECT COALESCE(MAX(position), 0) AS p FROM pins WHERE workspace_id = ? AND project_id = ? AND deleted_at IS NULL',
  ).bind(c.ws, projectId).first<{ p: number }>();
  const position = (max?.p ?? 0) + 1;
  const t = now();
  if (existing) {
    // Re-pinning restores the existing pin row (unique per project/item).
    const pin: Pin = { id: existing.id, projectId, itemId, position, item };
    return {
      statements: [c.env.DB.prepare(
        'UPDATE pins SET deleted_at = NULL, position = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?',
      ).bind(position, t, c.ws, existing.id)],
      status: 200, body: pin,
    };
  }
  const pin: Pin = { id: pinId, projectId, itemId, position, item };
  return {
    statements: [c.env.DB.prepare(
      'INSERT INTO pins (workspace_id, id, project_id, item_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(c.ws, pinId, projectId, itemId, position, t, t)],
    status: 201, body: pin,
  };
}));

/** Moves a pin one place earlier or later on the board (the keyboard alternative to dragging). */
on('POST', '/projects/:id/pins/:pin/move', (c) => write(c, 'pin.move', async () => {
  const [projectId, pinId] = c.params as [string, string];
  const direction = oneOf(c.body, 'direction', ['earlier', 'later'] as const);
  if (!direction) throw badRequest('direction is required.');
  const { results } = await c.env.DB.prepare(
    'SELECT id, position FROM pins WHERE workspace_id = ? AND project_id = ? AND deleted_at IS NULL ORDER BY position',
  ).bind(c.ws, projectId).all<{ id: string; position: number }>();
  const i = results.findIndex((p) => p.id === pinId);
  if (i < 0) throw notFound();
  const j = direction === 'earlier' ? i - 1 : i + 1;
  if (j < 0 || j >= results.length) return { statements: [], status: 200, body: { id: pinId, moved: false } };
  const a = results[i]!, b = results[j]!;
  const t = now();
  const upd = 'UPDATE pins SET position = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?';
  return {
    statements: [
      c.env.DB.prepare(upd).bind(b.position, t, c.ws, a.id),
      c.env.DB.prepare(upd).bind(a.position, t, c.ws, b.id),
    ],
    status: 200, body: { id: pinId, moved: true },
  };
}));

/** Unpin removes the pin only. The item stays in the project. */
on('DELETE', '/projects/:id/pins/:pin', (c) => write(c, 'pin.delete', async () => {
  const [projectId, pinId] = c.params as [string, string];
  const row = await c.env.DB.prepare(
    'SELECT id FROM pins WHERE workspace_id = ? AND project_id = ? AND id = ? AND deleted_at IS NULL',
  ).bind(c.ws, projectId, pinId).first();
  if (!row) throw notFound();
  const t = now();
  return {
    statements: [c.env.DB.prepare(
      'UPDATE pins SET deleted_at = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?',
    ).bind(t, t, c.ws, pinId)],
    status: 200, body: { id: pinId, unpinned: true },
  };
}));

// ---------- tasks ----------

on('GET', '/tasks', async (c) => {
  const status = c.url.searchParams.get('status') ?? 'all';
  const sql = TASK_SELECT + (status === 'open' ? ' AND t.completed_at IS NULL' : '') +
    ' ORDER BY t.completed_at IS NOT NULL, t.due_date IS NULL, t.due_date, t.created_at';
  const { results } = await c.env.DB.prepare(sql).bind(c.ws).all<Row>();
  // Repeating tasks sort by their next occurrence rather than their first date.
  const order = (t: Task) => (t.completedAt ? '2' : '0') + (t.nextDue ?? '9999-99-99');
  return json(results.map(toTask).sort((a, b) => order(a).localeCompare(order(b))));
});

export function createTaskStatements(db: D1Database, ws: string, task: Task): D1PreparedStatement[] {
  return [
    db.prepare(
      "INSERT INTO items (workspace_id, id, project_id, kind, title, body, source_item_id, created_at, updated_at) VALUES (?, ?, ?, 'task', ?, ?, ?, ?, ?)",
    ).bind(ws, task.id, task.projectId, task.title, task.details, task.sourceItemId, task.createdAt, task.createdAt),
    db.prepare(
      'INSERT INTO tasks (workspace_id, item_id, due_date, priority, completed_at, recurrence, task_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(ws, task.id, task.dueDate, task.priority, task.completedAt, task.recurrence, task.type, task.createdAt, task.createdAt),
  ];
}

const detailsField = (body: Row) => str(body, 'details', { max: MAX_DETAILS_LENGTH, allowEmpty: true });

on('POST', '/tasks', (c) => write(c, 'task.create', async () => {
  const tid = id(c.body, 'id')!;
  const title = str(c.body, 'title', { max: 500, required: true })!;
  const projectId = id(c.body, 'projectId', false) ?? null;
  const dueDate = dateField(c.body, 'dueDate') ?? null;
  const priority = oneOf(c.body, 'priority', PRIORITIES) ?? 'normal';
  const recurrence = recurrenceField(c.body) ?? null;
  if (recurrence && !dueDate) throw badRequest('A repeating task needs a first due date.');
  if (projectId) await projectOrThrow(c.env.DB, c.ws, projectId);
  const t = now();
  const task: Task = {
    id: tid, projectId, title, dueDate, priority, completedAt: null, createdAt: t, updatedAt: t, revision: 1,
    sourceItemId: null, type: oneOf(c.body, 'type', TASK_TYPES) ?? 'todo', details: detailsField(c.body) ?? '', recurrence, nextDue: dueDate,
  };
  // The item and its task row commit together.
  return { statements: createTaskStatements(c.env.DB, c.ws, task), status: 201, body: task };
}));

/** Converts an idea (or note or decision) into a task that links back to it. The original stays. */
on('POST', '/items/:id/task', (c) => write(c, 'item.to_task', async () => {
  const source = await itemOrThrow(c.env.DB, c.ws, c.params[0]!);
  if (source.kind === 'task') throw badRequest('This is already a task.');
  const t = now();
  const task: Task = {
    id: id(c.body, 'id')!, projectId: source.projectId,
    title: str(c.body, 'title', { max: 500 }) ?? source.title,
    dueDate: dateField(c.body, 'dueDate') ?? null, priority: oneOf(c.body, 'priority', PRIORITIES) ?? 'normal',
    completedAt: null, createdAt: t, updatedAt: t, revision: 1, sourceItemId: source.id, type: oneOf(c.body, 'type', TASK_TYPES) ?? 'todo', details: detailsField(c.body) ?? '', recurrence: null, nextDue: null,
  };
  task.nextDue = task.dueDate;
  return { statements: createTaskStatements(c.env.DB, c.ws, task), status: 201, body: task };
}));

on('PATCH', '/tasks/:id', (c) => write(c, 'task.update', async () => {
  const tid = c.params[0]!;
  const db = c.env.DB;
  const current = await taskOrThrow(db, c.ws, tid);
  const rev = revision(c.body);
  if (rev !== current.revision) throw new HttpError(409, 'conflict', 'This task changed elsewhere.', current);
  const t = now();
  const completed = typeof c.body.completed === 'boolean' ? c.body.completed : undefined;
  const dueDate = dateField(c.body, 'dueDate');
  let projectId = current.projectId;
  if (c.body.projectId !== undefined) {
    projectId = id(c.body, 'projectId', false) ?? null;
    if (projectId) await projectOrThrow(db, c.ws, projectId);
  }
  const recurrence = recurrenceField(c.body);
  const next: Task = {
    ...current,
    title: str(c.body, 'title', { max: 500 }) ?? current.title,
    priority: oneOf(c.body, 'priority', PRIORITIES) ?? current.priority,
    dueDate: dueDate === undefined ? current.dueDate : dueDate,
    completedAt: completed === undefined ? current.completedAt : completed ? (current.completedAt ?? t) : null,
    recurrence: recurrence === undefined ? current.recurrence : recurrence,
    projectId,
    type: oneOf(c.body, 'type', TASK_TYPES) ?? current.type,
    details: detailsField(c.body) ?? current.details,
    updatedAt: t, revision: rev + 1,
  };
  if (next.recurrence && !next.dueDate) throw badRequest('A repeating task needs a first due date.');
  if (next.recurrence !== current.recurrence || next.dueDate !== current.dueDate) {
    // A new rule or first date starts the series again; earlier completions stay recorded.
    next.nextDue = toTask({ item_id: next.id, due_date: next.dueDate, recurrence: next.recurrence, last_done: null, priority: next.priority,
      title: next.title, created_at: next.createdAt, updated_at: t, revision: next.revision }).nextDue;
  }
  return {
    statements: [
      db.prepare(
        `UPDATE tasks SET due_date = ?, priority = ?, completed_at = ?, recurrence = ?, task_type = ?, updated_at = ?, revision = ?
         WHERE workspace_id = ? AND item_id = ? AND revision = ?`,
      ).bind(next.dueDate, next.priority, next.completedAt, next.recurrence, next.type, t, next.revision, c.ws, tid, rev),
      // Title, details and project live on the item; only applied if the guarded task update above succeeded.
      db.prepare(
        `UPDATE items SET title = ?, body = ?, project_id = ?, updated_at = ?, revision = revision + 1
         WHERE workspace_id = ? AND id = ? AND (title <> ? OR body <> ? OR project_id IS NOT ?)
           AND EXISTS (SELECT 1 FROM tasks WHERE workspace_id = ? AND item_id = ? AND revision = ? AND updated_at = ?)`,
      ).bind(next.title, next.details, next.projectId, t, c.ws, tid, next.title, next.details, next.projectId, c.ws, tid, next.revision, t),
    ],
    status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This task changed elsewhere.', await taskOrThrow(db, c.ws, tid)) },
  };
}));

// Calendar, events, reminders and calendar files: see calendar.ts.

