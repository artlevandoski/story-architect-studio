// Adding a note an AI wrote. The page reads the note and shows what it would
// change (shared/aiNote.ts, shared/noteReview.ts); this saves what the owner
// kept, all of it or nothing, and can take it back. No AI is contacted.
import { HttpError, badRequest, json, notFound } from './http';
import {
  createTaskStatements, dayZone, id, lastSessionOf, nextActionFields, now, on, oneOf, pastDate, projectOrThrow, standingField, str, write, type Row,
} from './api';
import { onlyIf } from './mutations';
import { waitingSession } from './aiSessions';
import { JOURNAL_BODY, minutesField, noteField } from './studio';
import { ID_RE, newId } from '../../shared/ids';
import { workDay } from '../../shared/journal';
import {
  DECISION_STATES, MAX_COMMIT_LENGTH, MAX_DETAILS_LENGTH, MAX_LAST_ACTION_LENGTH, MAX_NAME_LENGTH, MAX_NEXT_ACTION_LENGTH, MAX_QUESTION_LENGTH, TASK_TYPES,
  type NoteCheck, type NoteDuplicate, type NoteSaved, type Task,
} from '../../shared/types';

const MAX_ENTRIES = 200;

/** One text that changes whenever a project or anything shown in its review does. Binds: workspace, project. */
const part = (from: string) => `(SELECT COUNT(*) || '-' || COALESCE(SUM(x.revision), 0) || '-' || COALESCE(MAX(x.updated_at), '') FROM ${from} AND x.deleted_at IS NULL)`;
const VERSION = `(SELECT p.revision || '/' || ${part('items x WHERE x.workspace_id = p.workspace_id AND x.project_id = p.id')}
  || '/' || ${part('tasks x JOIN items i ON i.workspace_id = x.workspace_id AND i.id = x.item_id WHERE x.workspace_id = p.workspace_id AND i.project_id = p.id')}
  || '/' || ${part('questions x WHERE x.workspace_id = p.workspace_id AND x.project_id = p.id')}
  || '/' || ${part('journal_entries x WHERE x.workspace_id = p.workspace_id AND x.project_id = p.id')}
  FROM projects p WHERE p.workspace_id = ? AND p.id = ? AND p.deleted_at IS NULL)`;

/** The same text, whatever its line endings and outer blank space. */
const sameNote = (text: string) => text.replace(/\r\n?/g, '\n').trim();
const STORED = (column: string) => `trim(replace(replace(${column}, char(13) || char(10), char(10)), char(13), char(10)), char(9) || char(10) || ' ')`;

/**
 * A note is a repeat when its whole text is already in the journal of any
 * project, or this project has a session with the same day and summary, which
 * is how the same note looks when only part of it was copied.
 */
async function duplicateOf(db: D1Database, ws: string, projectId: string, note: string, body: string, workDate: string | null): Promise<NoteDuplicate | null> {
  const r = await db.prepare(
    `SELECT j.id, j.project_id, p.name, j.work_date, j.created_at FROM journal_entries j
     JOIN projects p ON p.workspace_id = j.workspace_id AND p.id = j.project_id AND p.deleted_at IS NULL
     WHERE j.workspace_id = ? AND j.deleted_at IS NULL AND (
       (j.full_note IS NOT NULL AND ${STORED('j.full_note')} = ?)
       OR (j.project_id = ? AND j.full_note IS NULL AND j.kind = 'entry' AND ${STORED('j.body')} = ?)
       OR (j.project_id = ? AND j.kind = 'session' AND ? <> '' AND ${STORED('j.body')} = ? AND j.work_date = ?))
     ORDER BY j.created_at DESC LIMIT 1`,
  ).bind(ws, sameNote(note), projectId, sameNote(note), projectId, sameNote(body), sameNote(body), workDate).first<Row>();
  return r && {
    entryId: String(r.id), projectId: String(r.project_id), projectName: String(r.name), workDate: r.work_date === null ? null : String(r.work_date), createdAt: String(r.created_at),
  };
}

on('POST', '/projects/:id/notes/check', async (c) => {
  const db = c.env.DB;
  const row = await db.prepare(`SELECT ${VERSION} AS version`).bind(c.ws, c.params[0]!).first<{ version: string | null }>();
  if (!row?.version) throw notFound();
  const note = noteField({ fullNote: c.body.note });
  if (!note) throw badRequest('The note is empty.');
  const out: NoteCheck = {
    version: row.version,
    duplicate: await duplicateOf(db, c.ws, c.params[0]!, note, str(c.body, 'body', { max: 10_000, allowEmpty: true }) ?? '', pastDate(c.body, 'workDate', 'work date') ?? null),
  };
  return json(out);
}, { readOnly: true, ...JOURNAL_BODY });

function rows(body: Row, key: string): Row[] {
  const v = body[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw badRequest(`${key} is not valid.`);
  if (v.length > MAX_ENTRIES) throw badRequest(`A note can add at most ${MAX_ENTRIES} of each kind.`);
  return v as Row[];
}

/**
 * Saves a reviewed note. The review's version must still be the project's:
 * otherwise nothing is saved and the page shows the review again. A session
 * older than the latest one never changes the project itself. The timer is
 * left alone, except for a note a connected AI sent at the end of its session:
 * that ends the timed session too, unless another AI is still at work.
 * kind 'entry' keeps a note without a summary as a plain entry.
 */
on('POST', '/projects/:id/notes', (c) => write(c, 'note.add', async () => {
  const db = c.env.DB;
  const project = await projectOrThrow(db, c.ws, c.params[0]!);
  const session = c.body.kind !== 'entry';
  const version = str(c.body, 'version', { max: 500, required: true })!;
  const note = noteField({ fullNote: c.body.note });
  if (!note) throw badRequest('The note is empty.');
  const body = str(c.body, 'body', { max: 10_000, allowEmpty: true }) ?? '';
  const workDate = session ? pastDate(c.body, 'workDate', 'work date') ?? null : null;
  if (session && !workDate) throw badRequest('Add the work date.');
  const aiName = (session && str(c.body, 'aiName', { max: MAX_NAME_LENGTH, allowEmpty: true })) || null;
  const commit = (session && str(c.body, 'commit', { max: MAX_COMMIT_LENGTH, allowEmpty: true })) || null;
  const journalNext = (session && str(c.body, 'journalNext', { max: MAX_NEXT_ACTION_LENGTH, allowEmpty: true })) || null;

  const given = minutesField(c.body);
  if (!session && given) throw badRequest('Only a session has a length.');
  const again = await duplicateOf(db, c.ws, project.id, note, body, workDate);
  if (again) throw new HttpError(409, 'duplicate_note', 'This note was already added.', again);

  const aiSessionId = id(c.body, 'aiSessionId', false) ?? null;
  const from = aiSessionId ? await waitingSession(db, c.ws, aiSessionId, project.id) : null;

  const t = now();
  const entryId = id(c.body, 'id')!;
  // A plain entry that fits in the journal needs no second copy of its text.
  const fullNote = !session && sameNote(note) === sameNote(body) ? null : note;
  const statements = [db.prepare(
    `INSERT INTO journal_entries (workspace_id, id, project_id, author_id, kind, body, next_action, duration_min, work_date, ai_name, commit_ref, full_note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(c.ws, entryId, project.id, c.userId, session ? 'session' : 'entry', body, journalNext, given !== undefined ? given : session && from ? from.minutes : null, workDate, aiName, commit, fullNote, t, t)];
  const saved: NoteSaved = { entryId, projectRevision: null, tasks: [], questions: [], items: [], finished: [] };
  if (aiSessionId) {
    saved.aiSessionId = aiSessionId;
    statements.push(db.prepare("UPDATE ai_sessions SET status = 'added', entry_id = ?, updated_at = ? WHERE workspace_id = ? AND id = ?").bind(entryId, t, c.ws, aiSessionId));
  }

  if (session) {
    const zone = dayZone(c.request.headers.get('x-time-zone'));
    const latest = await lastSessionOf(db, c.ws, project.id, zone);
    const older = !!latest && workDate! < workDay(latest, zone);
    if (from && !older && !from.othersRunning && project.sessionStartedAt) {
      saved.timer = project.sessionStartedAt;
      statements.push(db.prepare('UPDATE projects SET session_started_at = NULL WHERE workspace_id = ? AND id = ?').bind(c.ws, project.id));
    }
    const lastAction = str(c.body, 'lastAction', { max: MAX_LAST_ACTION_LENGTH, allowEmpty: true }) || null;
    const planned = nextActionFields(c.body);
    const standing = standingField(c.body);
    if ((lastAction || planned?.nextAction || standing) && !older) {
      saved.projectRevision = project.revision + 1;
      const next = planned?.nextAction ? planned : project;
      const stands = standing ?? project.standing;
      statements.push(
        db.prepare(
          `UPDATE projects SET last_action = ?, next_action = ?, next_steps = ?, standing_works = ?, standing_half_done = ?, standing_broken = ?,
             standing_date = ?, standing_by = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?`,
        ).bind(lastAction ?? project.lastAction, next.nextAction, next.nextSteps, stands?.works ?? null, stands?.halfDone ?? null, stands?.broken ?? null,
          stands?.date ?? null, stands?.by ?? null, t, c.ws, project.id),
        // What was there before, for Undo.
        db.prepare(
          `INSERT INTO revisions (workspace_id, id, entity_type, entity_id, entity_revision, snapshot, author_id, created_at) VALUES (?, ?, 'project', ?, ?, ?, ?, ?)`,
        ).bind(c.ws, newId(), project.id, project.revision, JSON.stringify({
          name: project.name, lastAction: project.lastAction, nextAction: project.nextAction, nextSteps: project.nextSteps, standing: project.standing, state: project.state,
        }), c.userId, t),
      );
    }

    // Times a moment apart keep the note's order in lists sorted by time.
    const start = Date.parse(t);
    let n = 0;
    const at = () => new Date(start + n++).toISOString();
    for (const r of rows(c.body, 'tasks')) {
      const created = at();
      const task: Task = {
        id: id(r, 'id')!, projectId: project.id, title: str(r, 'title', { max: 500, required: true })!, dueDate: null, priority: 'normal',
        completedAt: null, createdAt: created, updatedAt: created, revision: 1, sourceItemId: null, type: oneOf(r, 'type', TASK_TYPES) ?? 'todo',
        details: str(r, 'details', { max: MAX_DETAILS_LENGTH, allowEmpty: true }) ?? '', recurrence: null, nextDue: null,
      };
      statements.push(...createTaskStatements(db, c.ws, task));
      saved.tasks.push(task.id);
    }
    for (const r of rows(c.body, 'questions')) {
      const created = at();
      const qid = id(r, 'id')!;
      statements.push(db.prepare(
        `INSERT INTO questions (workspace_id, id, project_id, author_id, question, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, qid, project.id, c.userId, str(r, 'question', { max: MAX_QUESTION_LENGTH, required: true }),
        str(r, 'askedBy', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null, created, created));
      saved.questions.push(qid);
    }
    for (const kind of ['decision', 'idea'] as const) {
      for (const r of rows(c.body, `${kind}s`)) {
        const created = at();
        const itemId = id(r, 'id')!;
        const decision = kind === 'decision';
        statements.push(db.prepare(
          `INSERT INTO items (workspace_id, id, project_id, kind, title, body, approval_state, decided_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(c.ws, itemId, project.id, kind, str(r, 'title', { max: 500, required: true }), str(r, 'body', { max: 10_000, allowEmpty: true }) ?? '',
          decision ? oneOf(r, 'approval', DECISION_STATES) ?? 'proposed' : null,
          (decision && str(r, 'decidedBy', { max: MAX_NAME_LENGTH, allowEmpty: true })) || null, created, created));
        saved.items.push(itemId);
      }
    }
    const finished = [...new Set(rows(c.body, 'finished').map((r) => id(r, 'id')!))];
    for (const tid of finished) {
      const r = await db.prepare(
        `SELECT t.revision FROM tasks t JOIN items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id
         WHERE t.workspace_id = ? AND t.item_id = ? AND i.project_id = ? AND t.completed_at IS NULL AND t.recurrence IS NULL AND i.deleted_at IS NULL`,
      ).bind(c.ws, tid, project.id).first<{ revision: number }>();
      if (!r) throw new HttpError(409, 'conflict', 'A task in this note changed elsewhere.');
      statements.push(db.prepare('UPDATE tasks SET completed_at = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND item_id = ?').bind(t, t, c.ws, tid));
      saved.finished.push({ id: tid, revision: r.revision + 1 });
    }
  }
  return {
    statements, status: 201, body: saved,
    expect: {
      statement: onlyIf(db, `${VERSION} = ?`, [c.ws, project.id, version]),
      onStale: async () => new HttpError(409, 'conflict', 'This project changed while the review was open. Nothing was saved.'),
    },
  };
}), JOURNAL_BODY);

/**
 * Takes a note back: removes what it added, reopens the tasks it finished and
 * puts back the last action, next action and where things stand. Only while all
 * of that is still as the note left it; otherwise nothing changes.
 */
on('POST', '/projects/:id/notes/undo', (c) => write(c, 'note.undo', async () => {
  const db = c.env.DB;
  const project = await projectOrThrow(db, c.ws, c.params[0]!);
  const ids = (key: string): string[] => {
    const v = c.body[key];
    if (!Array.isArray(v) || v.length > 3 * MAX_ENTRIES || v.some((x) => typeof x !== 'string' || !ID_RE.test(x))) throw badRequest(`${key} is not valid.`);
    return [...new Set(v as string[])];
  };
  const entryId = id(c.body, 'entryId')!;
  const [tasks, questions, items] = [ids('tasks'), ids('questions'), ids('items')];
  const finished = rows(c.body, 'finished').map((r) => ({ id: id(r, 'id')!, revision: Number(r.revision) }));
  const after = c.body.projectRevision;
  if (after !== null && (typeof after !== 'number' || !Number.isInteger(after))) throw badRequest('projectRevision is not valid.');

  const aiSessionId = id(c.body, 'aiSessionId', false) ?? null;
  const timer = typeof c.body.timer === 'string' && Date.parse(c.body.timer) <= Date.now() ? new Date(c.body.timer).toISOString() : null;

  const conditions: string[] = [];
  const binds: unknown[] = [];
  const need = (sql: string, ...b: unknown[]) => { conditions.push(sql); binds.push(...b); };
  const IN = 'IN (SELECT value FROM json_each(?))';
  const both = [...tasks, ...items];
  need('(SELECT COUNT(*) FROM journal_entries WHERE workspace_id = ? AND id = ? AND project_id = ? AND revision = 1 AND deleted_at IS NULL) = 1', c.ws, entryId, project.id);
  need(`(SELECT COUNT(*) FROM items WHERE workspace_id = ? AND id ${IN} AND project_id = ? AND revision = 1 AND deleted_at IS NULL) = ?`, c.ws, JSON.stringify(both), project.id, both.length);
  need(`(SELECT COUNT(*) FROM tasks WHERE workspace_id = ? AND item_id ${IN} AND revision = 1) = ?`, c.ws, JSON.stringify(tasks), tasks.length);
  need(`(SELECT COUNT(*) FROM questions WHERE workspace_id = ? AND id ${IN} AND project_id = ? AND revision = 1 AND deleted_at IS NULL) = ?`, c.ws, JSON.stringify(questions), project.id, questions.length);
  // Pinned, put on the calendar or turned into something else since: in use, so not taken away.
  need(`NOT EXISTS (SELECT 1 FROM pins WHERE workspace_id = ? AND item_id ${IN})`, c.ws, JSON.stringify(both));
  need(`NOT EXISTS (SELECT 1 FROM events WHERE workspace_id = ? AND task_id ${IN})`, c.ws, JSON.stringify(tasks));
  need(`NOT EXISTS (SELECT 1 FROM items WHERE workspace_id = ? AND source_item_id ${IN})`, c.ws, JSON.stringify(both));
  need(`(SELECT COUNT(*) FROM json_each(?) f JOIN tasks t ON t.workspace_id = ? AND t.item_id = json_extract(f.value, '$.id')
     AND t.revision = json_extract(f.value, '$.revision') AND t.completed_at IS NOT NULL AND t.deleted_at IS NULL) = ?`, JSON.stringify(finished), c.ws, finished.length);

  const t = now();
  const statements = [
    db.prepare(`DELETE FROM tasks WHERE workspace_id = ? AND item_id ${IN}`).bind(c.ws, JSON.stringify(tasks)),
    db.prepare(`DELETE FROM items WHERE workspace_id = ? AND id ${IN}`).bind(c.ws, JSON.stringify(both)),
    db.prepare(`DELETE FROM questions WHERE workspace_id = ? AND id ${IN}`).bind(c.ws, JSON.stringify(questions)),
    db.prepare('DELETE FROM journal_entries WHERE workspace_id = ? AND id = ?').bind(c.ws, entryId),
    db.prepare(`UPDATE tasks SET completed_at = NULL, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND item_id ${IN}`)
      .bind(t, c.ws, JSON.stringify(finished.map((f) => f.id))),
  ];
  if (aiSessionId) {
    need("(SELECT COUNT(*) FROM ai_sessions WHERE workspace_id = ? AND id = ? AND status = 'added' AND entry_id = ?) = 1", c.ws, aiSessionId, entryId);
    // Back to waiting for review. A timer started since is newer and stays.
    statements.push(db.prepare("UPDATE ai_sessions SET status = 'waiting', entry_id = NULL, updated_at = ? WHERE workspace_id = ? AND id = ?").bind(t, c.ws, aiSessionId));
    if (timer) statements.push(db.prepare('UPDATE projects SET session_started_at = ? WHERE workspace_id = ? AND id = ? AND session_started_at IS NULL').bind(timer, c.ws, project.id));
  }
  if (after !== null) {
    need('(SELECT revision FROM projects WHERE workspace_id = ? AND id = ?) = ?', c.ws, project.id, after);
    const row = await db.prepare(
      "SELECT snapshot FROM revisions WHERE workspace_id = ? AND entity_type = 'project' AND entity_id = ? AND entity_revision = ? ORDER BY created_at DESC LIMIT 1",
    ).bind(c.ws, project.id, after - 1).first<{ snapshot: string }>();
    if (!row) throw notFound();
    const was = JSON.parse(row.snapshot) as Pick<typeof project, 'lastAction' | 'nextAction' | 'nextSteps' | 'standing'>;
    statements.push(db.prepare(
      `UPDATE projects SET last_action = ?, next_action = ?, next_steps = ?, standing_works = ?, standing_half_done = ?, standing_broken = ?,
         standing_date = ?, standing_by = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?`,
    ).bind(was.lastAction, was.nextAction, was.nextSteps ?? null, was.standing?.works ?? null, was.standing?.halfDone ?? null, was.standing?.broken ?? null,
      was.standing?.date ?? null, was.standing?.by ?? null, t, c.ws, project.id));
  }
  return {
    statements, status: 200, body: { undone: true },
    expect: {
      statement: onlyIf(db, conditions.join(' AND '), binds),
      onStale: async () => new HttpError(409, 'changed_since', 'Something this note added or changed has been edited since, so nothing was undone.'),
    },
  };
}));
