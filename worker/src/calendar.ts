// Calendar (milestone 3): range expansion, events and series, edited and
// cancelled occurrences, repeating task completion, reminders, work session
// timing and calendar file import support. Task due dates are read from tasks;
// the calendar never stores a second copy.

import { HttpError, badRequest, json, notFound } from './http';
import {
  TASK_SELECT, createTaskStatements, dateField, id, int, isoInstant, now, on, oneOf, projectOrThrow, recurrenceField,
  revision, str, taskOrThrow, toTask, write, zone,
} from './api';
import { trashEntry } from './trash';
import { addDays, isValidLocalDate, localDateOf } from '../../shared/dates';
import { REMINDER_KEY_RE, expandEvents, reminderFireAt, reminderKey, ruleOf, seriesShape } from '../../shared/calendar';
import { isOccurrence, nextOccurrenceAfter, occurrencesBetween, parseRule } from '../../shared/recurrence';
import { ID_RE } from '../../shared/ids';
import {
  EVENT_KINDS, PRIORITIES, type CalendarEvent, type DueReminder, type Task,
} from '../../shared/types';

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
const jsonList = <T>(v: unknown, fallback: T[] = []): T[] => {
  try {
    const x = JSON.parse(String(v ?? '[]'));
    return Array.isArray(x) ? x : fallback;
  } catch {
    return fallback;
  }
};

export const toEvent = (r: Row): CalendarEvent => ({
  id: String(r.id), projectId: s(r.project_id), taskId: s(r.task_id), kind: r.kind as CalendarEvent['kind'],
  title: String(r.title), allDay: r.all_day === 1, startAt: s(r.start_at), endAt: s(r.end_at),
  startDate: s(r.start_date), endDate: s(r.end_date), zone: String(r.zone), notes: String(r.notes ?? ''),
  revision: Number(r.revision), recurrence: s(r.recurrence), exdates: jsonList<string>(r.exdates),
  seriesId: s(r.series_id), originalDate: s(r.original_date), reminders: jsonList<number>(r.reminders), icsUid: s(r.ics_uid),
});

const EVENT_SELECT = 'SELECT * FROM events WHERE workspace_id = ? AND deleted_at IS NULL';

async function eventOrThrow(db: D1Database, ws: string, eventId: string): Promise<CalendarEvent> {
  const r = await db.prepare(EVENT_SELECT + ' AND id = ?').bind(ws, eventId).first<Row>();
  if (!r) throw notFound();
  return toEvent(r);
}

const conflict = async (db: D1Database, ws: string, eventId: string) =>
  new HttpError(409, 'conflict', 'This event changed elsewhere.', await eventOrThrow(db, ws, eventId).catch(() => undefined));

const MAX_REMINDER_MINUTES = 40_320; // four weeks
function remindersField(body: Row): number[] | undefined {
  const v = body.reminders;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 5) throw badRequest('reminders must be a list of up to 5 offsets.');
  const out = new Set<number>();
  for (const m of v) {
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > MAX_REMINDER_MINUTES) throw badRequest('A reminder offset is out of range.');
    out.add(m);
  }
  return [...out].sort((a, b) => a - b);
}

interface Times { allDay: boolean; startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null }

/** Reads start and end. All-day ranges use an exclusive end date. */
function timesField(body: Row, current?: Times): Times | undefined {
  const touched = ['allDay', 'startAt', 'endAt', 'startDate', 'endDate'].some((k) => body[k] !== undefined);
  if (!touched) return undefined;
  const allDay = body.allDay === undefined ? current?.allDay ?? false : body.allDay === true;
  if (allDay) {
    const startDate = dateField(body, 'startDate') ?? null;
    const endDate = dateField(body, 'endDate') ?? null;
    if (!startDate || !endDate || endDate <= startDate) throw badRequest('All-day events need a start date and a later, exclusive end date.');
    return { allDay, startAt: null, endAt: null, startDate, endDate };
  }
  const startAt = isoInstant(body, 'startAt');
  const endAt = isoInstant(body, 'endAt');
  if (endAt < startAt) throw badRequest('An event cannot end before it starts.');
  if (Date.parse(endAt) - Date.parse(startAt) > 31 * 86_400_000) throw badRequest('A timed event can last at most 31 days.');
  return { allDay, startAt, endAt, startDate: null, endDate: null };
}

function seriesLimits(ev: CalendarEvent) {
  if (!ev.recurrence) return;
  const rule = ruleOf(ev);
  if (!rule) throw badRequest('The repeat rule is not valid.');
  const shape = seriesShape(ev);
  if (ev.allDay && rule.freq === 'DAILY' && shape.length > rule.interval) throw badRequest('Occurrences of a repeating event cannot overlap.');
}

// ---------- calendar range ----------

on('GET', '/calendar', async (c) => {
  const from = c.url.searchParams.get('from');
  const to = c.url.searchParams.get('to');
  if (!isValidLocalDate(from) || !isValidLocalDate(to) || to < from) throw badRequest('from and to must be calendar dates.');
  if (Date.parse(to) - Date.parse(from) > 120 * 86_400_000) throw badRequest('A calendar range can span at most 120 days.');
  const projectId = c.url.searchParams.get('project');
  if (projectId && !ID_RE.test(projectId)) throw badRequest('project must be an opaque ID.');
  const db = c.env.DB;
  const pf = projectId ? ' AND project_id = ?' : '';
  const tpf = projectId ? ' AND i.project_id = ?' : '';
  const p = projectId ? [projectId] : [];
  // A margin of two days covers viewers in other zones; the client places each occurrence.
  const fromInstant = addDays(from, -2) + 'T00:00:00.000Z';
  const toInstant = addDays(to, 2) + 'T00:00:00.000Z';
  const [events, tasks, series, done] = await db.batch([
    db.prepare(EVENT_SELECT + pf + `
      AND ((recurrence IS NULL AND ((all_day = 1 AND start_date <= ? AND end_date > ?) OR (all_day = 0 AND start_at < ? AND end_at >= ?)))
        OR (recurrence IS NOT NULL AND COALESCE(start_date, substr(start_at, 1, 10)) <= ?)
        OR (series_id IS NOT NULL AND original_date BETWEEN ? AND ?))`)
      .bind(c.ws, ...p, to, from, toInstant, fromInstant, addDays(to, 2), addDays(from, -2), addDays(to, 2)),
    db.prepare(TASK_SELECT + tpf + ' AND t.recurrence IS NULL AND t.due_date BETWEEN ? AND ? ORDER BY t.due_date, t.created_at')
      .bind(c.ws, ...p, from, to),
    db.prepare(TASK_SELECT + tpf + ' AND t.recurrence IS NOT NULL AND t.due_date <= ?').bind(c.ws, ...p, to),
    db.prepare('SELECT task_id, occurrence_date, completed_at FROM task_occurrences WHERE workspace_id = ? AND occurrence_date BETWEEN ? AND ?')
      .bind(c.ws, from, to),
  ]);
  const completions = new Map((done!.results as Row[]).map((r) => [`${r.task_id}|${r.occurrence_date}`, String(r.completed_at)]));
  const taskList: Task[] = (tasks!.results as Row[]).map(toTask);
  for (const t of (series!.results as Row[]).map(toTask)) {
    const rule = parseRule(t.recurrence!);
    if (!rule.ok || !t.dueDate) continue;
    // A finished or stopped series shows only the occurrences up to when it stopped.
    const stoppedOn = t.completedAt ? localDateOf(new Date(t.completedAt)) : null;
    for (const d of occurrencesBetween(t.dueDate, rule.rule, from, to)) {
      const completedAt = completions.get(`${t.id}|${d}`) ?? null;
      if (stoppedOn && d > stoppedOn && !completedAt) continue;
      taskList.push({ ...t, occurrenceDate: d, completedAt });
    }
  }
  return json({ from, to, tasks: taskList, events: expandEvents((events!.results as Row[]).map(toEvent), from, to) });
});

// ---------- events ----------

on('GET', '/events/:id', async (c) => json(await eventOrThrow(c.env.DB, c.ws, c.params[0]!)));

on('POST', '/events', (c) => write(c, 'event.create', async () => {
  const db = c.env.DB;
  const eid = id(c.body, 'id')!;
  const tz = zone(c.body);
  const ev: CalendarEvent = {
    id: eid,
    projectId: id(c.body, 'projectId', false) ?? null,
    taskId: id(c.body, 'taskId', false) ?? null,
    kind: oneOf(c.body, 'kind', EVENT_KINDS) ?? 'appointment',
    title: str(c.body, 'title', { max: 300, required: true })!,
    ...(timesField(c.body) ?? (() => { throw badRequest('Add when the event happens.'); })()),
    zone: tz,
    notes: str(c.body, 'notes', { max: 5000, allowEmpty: true }) ?? '',
    revision: 1,
    recurrence: recurrenceField(c.body, tz) ?? null,
    exdates: [], seriesId: null, originalDate: null,
    reminders: remindersField(c.body) ?? [],
    icsUid: null,
  };
  seriesLimits(ev);
  if (ev.projectId) await projectOrThrow(db, c.ws, ev.projectId);
  if (ev.taskId) await taskOrThrow(db, c.ws, ev.taskId);
  return { statements: [insertEvent(db, c.ws, ev, now())], status: 201, body: ev };
}));

function insertEvent(db: D1Database, ws: string, ev: CalendarEvent, t: string): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO events (workspace_id, id, project_id, task_id, kind, title, all_day, start_at, end_at, start_date, end_date, zone, notes,
       recurrence, exdates, series_id, original_date, reminders, ics_uid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(ws, ev.id, ev.projectId, ev.taskId, ev.kind, ev.title, ev.allDay ? 1 : 0, ev.startAt, ev.endAt, ev.startDate, ev.endDate,
    ev.zone, ev.notes, ev.recurrence, JSON.stringify(ev.exdates), ev.seriesId, ev.originalDate, JSON.stringify(ev.reminders), ev.icsUid, t, t);
}

/** Edits a single event, a whole series, or one edited occurrence. */
on('PATCH', '/events/:id', (c) => write(c, 'event.update', async () => {
  const db = c.env.DB;
  const current = await eventOrThrow(db, c.ws, c.params[0]!);
  const rev = revision(c.body);
  if (rev !== current.revision) throw await conflict(db, c.ws, current.id);
  const tz = c.body.zone === undefined ? current.zone : zone(c.body);
  const projectId = c.body.projectId === undefined ? current.projectId : id(c.body, 'projectId', false) ?? null;
  if (current.seriesId && projectId !== current.projectId) throw badRequest('Move the whole series to change its project.');
  const recurrence = current.seriesId ? null : recurrenceField(c.body, tz);
  const t = now();
  const next: CalendarEvent = {
    ...current,
    title: str(c.body, 'title', { max: 300 }) ?? current.title,
    kind: oneOf(c.body, 'kind', EVENT_KINDS) ?? current.kind,
    notes: str(c.body, 'notes', { max: 5000, allowEmpty: true }) ?? current.notes,
    ...(timesField(c.body, current) ?? {}),
    zone: tz, projectId,
    recurrence: recurrence === undefined ? current.recurrence : recurrence,
    reminders: remindersField(c.body) ?? current.reminders,
    revision: rev + 1,
  };
  seriesLimits(next);
  if (projectId && projectId !== current.projectId) await projectOrThrow(db, c.ws, projectId);
  const statements = [db.prepare(
    `UPDATE events SET title = ?, kind = ?, notes = ?, all_day = ?, start_at = ?, end_at = ?, start_date = ?, end_date = ?, zone = ?,
       project_id = ?, recurrence = ?, reminders = ?, updated_at = ?, revision = ?
     WHERE workspace_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL`,
  ).bind(next.title, next.kind, next.notes, next.allDay ? 1 : 0, next.startAt, next.endAt, next.startDate, next.endDate, next.zone,
    next.projectId, next.recurrence, JSON.stringify(next.reminders), t, next.revision, c.ws, current.id, rev)];
  const guarded = `EXISTS (SELECT 1 FROM events WHERE workspace_id = ? AND id = ? AND revision = ? AND updated_at = ?)`;
  if (current.recurrence && !next.recurrence) {
    // No longer repeating: its edited occurrences go too.
    statements.push(db.prepare(`UPDATE events SET deleted_at = ?, updated_at = ?, revision = revision + 1
      WHERE workspace_id = ? AND series_id = ? AND deleted_at IS NULL AND ${guarded}`)
      .bind(t, t, c.ws, current.id, c.ws, current.id, next.revision, t));
  } else if (current.recurrence && next.projectId !== current.projectId) {
    statements.push(db.prepare(`UPDATE events SET project_id = ?, updated_at = ?, revision = revision + 1
      WHERE workspace_id = ? AND series_id = ? AND deleted_at IS NULL AND ${guarded}`)
      .bind(next.projectId, t, c.ws, current.id, c.ws, current.id, next.revision, t));
  }
  return { statements, status: 200, body: next, guard: { index: 0, onStale: () => conflict(db, c.ws, current.id) } };
}));

/** Moves an event to the trash. Deleting a series removes all its occurrences; deleting an edited occurrence cancels that date. */
on('POST', '/events/:id/delete', (c) => write(c, 'event.delete', async () => {
  const db = c.env.DB;
  const current = await eventOrThrow(db, c.ws, c.params[0]!);
  const rev = revision(c.body);
  if (rev !== current.revision) throw await conflict(db, c.ws, current.id);
  const t = now();
  const guarded = `EXISTS (SELECT 1 FROM events WHERE workspace_id = ? AND id = ? AND deleted_at = ?)`;
  const statements = [db.prepare(
    'UPDATE events SET deleted_at = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL',
  ).bind(t, t, c.ws, current.id, rev)];
  if (current.recurrence) {
    statements.push(db.prepare(`UPDATE events SET deleted_at = ?, updated_at = ?, revision = revision + 1
      WHERE workspace_id = ? AND series_id = ? AND deleted_at IS NULL AND ${guarded}`).bind(t, t, c.ws, current.id, c.ws, current.id, t));
  } else if (current.seriesId && current.originalDate) {
    statements.push(db.prepare(`UPDATE events SET exdates = json_insert(exdates, '$[#]', ?), updated_at = ?, revision = revision + 1
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM json_each(exdates) WHERE value = ?) AND ${guarded}`)
      .bind(current.originalDate, t, c.ws, current.seriesId, current.originalDate, c.ws, current.id, t));
  }
  // A single event or a whole series can be restored from the trash; deleting
  // an edited occurrence only cancels that date (it can be edited again).
  if (!current.seriesId) {
    statements.push(trashEntry(db, c.ws, c.userId, { entity: 'event', entityId: current.id, kind: current.kind, title: current.title, projectId: current.projectId }, t));
  }
  return { statements, status: 200, body: { id: current.id, deletedAt: t }, guard: { index: 0, onStale: () => conflict(db, c.ws, current.id) } };
}));

/** Cancels one occurrence of a series. */
on('POST', '/events/:id/cancel', (c) => write(c, 'event.cancel_occurrence', async () => {
  const db = c.env.DB;
  const current = await eventOrThrow(db, c.ws, c.params[0]!);
  const date = dateField(c.body, 'date');
  const rev = revision(c.body);
  const rule = ruleOf(current);
  if (!rule) throw badRequest('Only repeating events have occurrences to cancel.');
  if (!date || !isOccurrence(seriesShape(current).firstDate, rule, date)) throw badRequest('That date is not an occurrence of this event.');
  if (rev !== current.revision) throw await conflict(db, c.ws, current.id);
  const t = now();
  const next = { ...current, exdates: [...new Set([...current.exdates, date])].sort(), revision: rev + 1 };
  return {
    statements: [
      db.prepare('UPDATE events SET exdates = ?, updated_at = ?, revision = ? WHERE workspace_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL')
        .bind(JSON.stringify(next.exdates), t, next.revision, c.ws, current.id, rev),
      // An edited version of that date goes too.
      db.prepare(`UPDATE events SET deleted_at = ?, updated_at = ?, revision = revision + 1
        WHERE workspace_id = ? AND series_id = ? AND original_date = ? AND deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM events WHERE workspace_id = ? AND id = ? AND revision = ? AND updated_at = ?)`)
        .bind(t, t, c.ws, current.id, date, c.ws, current.id, next.revision, t),
    ],
    status: 200, body: next, guard: { index: 0, onStale: () => conflict(db, c.ws, current.id) },
  };
}));

/** Edits one occurrence of a series: stores it as its own event that replaces that date. */
on('POST', '/events/:id/override', (c) => write(c, 'event.override', async () => {
  const db = c.env.DB;
  const series = await eventOrThrow(db, c.ws, c.params[0]!);
  const rule = ruleOf(series);
  if (!rule) throw badRequest('Only repeating events have occurrences to edit.');
  const date = dateField(c.body, 'date');
  if (!date || !isOccurrence(seriesShape(series).firstDate, rule, date) || series.exdates.includes(date)) {
    throw badRequest('That date is not an occurrence of this event.');
  }
  const tz = c.body.zone === undefined ? series.zone : zone(c.body);
  const ev: CalendarEvent = {
    ...series,
    id: id(c.body, 'id')!,
    title: str(c.body, 'title', { max: 300 }) ?? series.title,
    kind: oneOf(c.body, 'kind', EVENT_KINDS) ?? series.kind,
    notes: str(c.body, 'notes', { max: 5000, allowEmpty: true }) ?? series.notes,
    ...(timesField(c.body) ?? (() => { throw badRequest('Add when this occurrence happens.'); })()),
    zone: tz, recurrence: null, exdates: [], seriesId: series.id, originalDate: date,
    reminders: remindersField(c.body) ?? series.reminders, revision: 1, icsUid: null,
  };
  return { statements: [insertEvent(db, c.ws, ev, now())], status: 201, body: ev };
}));

// ---------- repeating tasks ----------

/** Completes or reopens one occurrence of a repeating task. The task record stays the single source. */
on('POST', '/tasks/:id/occurrences', (c) => write(c, 'task.occurrence', async () => {
  const db = c.env.DB;
  const task = await taskOrThrow(db, c.ws, c.params[0]!);
  const date = dateField(c.body, 'date');
  if (typeof c.body.done !== 'boolean') throw badRequest('done must be true or false.');
  const rule = task.recurrence ? parseRule(task.recurrence) : null;
  if (!rule?.ok || !task.dueDate) throw badRequest('This task does not repeat.');
  if (!date || !isOccurrence(task.dueDate, rule.rule, date)) throw badRequest('That date is not an occurrence of this task.');
  const t = now();
  const statements = c.body.done
    ? [db.prepare(`INSERT INTO task_occurrences (workspace_id, task_id, occurrence_date, completed_at, author_id) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (workspace_id, task_id, occurrence_date) DO NOTHING`).bind(c.ws, task.id, date, t, c.userId)]
    : [db.prepare('DELETE FROM task_occurrences WHERE workspace_id = ? AND task_id = ? AND occurrence_date = ?').bind(c.ws, task.id, date)];
  // Completing the last occurrence completes the task; reopening one reopens it.
  const last = c.body.done && nextOccurrenceAfter(task.dueDate, rule.rule, date) === null;
  if (last) {
    statements.push(db.prepare('UPDATE tasks SET completed_at = COALESCE(completed_at, ?), updated_at = ? WHERE workspace_id = ? AND item_id = ?')
      .bind(t, t, c.ws, task.id));
  } else if (!c.body.done) {
    statements.push(db.prepare('UPDATE tasks SET completed_at = NULL, updated_at = ? WHERE workspace_id = ? AND item_id = ? AND completed_at IS NOT NULL')
      .bind(t, c.ws, task.id));
  }
  return { statements, status: 200, body: { taskId: task.id, date, done: c.body.done } };
}));

// ---------- work sessions ----------

/** Starts or cancels a timer on a project. Only pages from before 0.1.9 use it, until they are reloaded. */
on('POST', '/projects/:id/session', (c) => write(c, 'project.session', async () => {
  const project = await projectOrThrow(c.env.DB, c.ws, c.params[0]!);
  const action = oneOf(c.body, 'action', ['start', 'cancel'] as const);
  if (!action) throw badRequest('action must be start or cancel.');
  const t = now();
  const startedAt = action === 'start' ? project.sessionStartedAt ?? t : null;
  return {
    statements: [c.env.DB.prepare('UPDATE projects SET session_started_at = ? WHERE workspace_id = ? AND id = ?').bind(startedAt, c.ws, project.id)],
    status: 200, body: { projectId: project.id, sessionStartedAt: startedAt },
  };
}));

// ---------- reminders ----------

/**
 * Reminders that fire within [from, to]. Dismissed ones are left out and
 * snoozed ones fire at their snooze time. Keys are stable, so a client that
 * retries or polls never shows the same alert twice.
 */
on('GET', '/reminders', async (c) => {
  const from = Date.parse(c.url.searchParams.get('from') ?? '');
  const to = Date.parse(c.url.searchParams.get('to') ?? '');
  if (Number.isNaN(from) || Number.isNaN(to) || to < from || to - from > 8 * 86_400_000) throw badRequest('from and to must be instants at most 8 days apart.');
  const db = c.env.DB;
  const [rows, states] = await db.batch([
    db.prepare(EVENT_SELECT + " AND (reminders <> '[]' OR series_id IS NOT NULL) LIMIT 2000").bind(c.ws),
    db.prepare('SELECT key, state, snooze_until FROM reminder_states WHERE workspace_id = ?').bind(c.ws),
  ]);
  const stateByKey = new Map((states!.results as Row[]).map((r) => [String(r.key), r]));
  const events = (rows!.results as Row[]).map(toEvent);
  // Occurrences up to four weeks ahead can have a reminder due now.
  const ranges: [string, string][] = [[addDays(new Date(from).toISOString().slice(0, 10), -8), addDays(new Date(to).toISOString().slice(0, 10), 29)]];
  // A snooze ending in the window counts wherever its occurrence falls.
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const st of stateByKey.values()) {
    const until = Date.parse(String(st.snooze_until ?? ''));
    if (st.state !== 'snoozed' || until < from || until > to) continue;
    const [eventId, occ] = String(st.key).split('|');
    const day = occ !== 'single' ? occ! : byId.get(eventId!)?.startDate ?? byId.get(eventId!)?.startAt?.slice(0, 10);
    if (day && ranges.length < 50) ranges.push([addDays(day, -1), addDays(day, 1)]);
  }
  const seen = new Set<string>();
  const out: DueReminder[] = [];
  for (const occ of ranges.flatMap(([lo, hi]) => expandEvents(events, lo, hi))) {
    if (seen.has(occ.key)) continue;
    seen.add(occ.key);
    for (const minutes of occ.reminders) {
      const key = reminderKey(occ.id, occ.occurrenceDate, minutes);
      const st = stateByKey.get(key);
      if (st?.state === 'dismissed') continue;
      const fire = st?.state === 'snoozed' ? Date.parse(String(st.snooze_until)) : reminderFireAt(occ, minutes);
      if (fire < from || fire > to) continue;
      out.push({
        key, eventId: occ.id, occurrenceDate: occ.occurrenceDate, title: occ.title, projectId: occ.projectId,
        allDay: occ.allDay, startAt: occ.startAt, startDate: occ.startDate, fireAt: new Date(fire).toISOString(), snoozed: st?.state === 'snoozed',
      });
    }
  }
  return json(out.sort((a, b) => a.fireAt.localeCompare(b.fireAt)));
});

const SNOOZE_MINUTES = [5, 10, 60, 1440] as const;

on('POST', '/reminders/state', (c) => write(c, 'reminder.state', async () => {
  const key = str(c.body, 'key', { max: 100, required: true })!;
  if (!REMINDER_KEY_RE.test(key)) throw badRequest('key is not a reminder key.');
  const action = oneOf(c.body, 'action', ['dismiss', 'snooze'] as const);
  if (!action) throw badRequest('action must be dismiss or snooze.');
  const eventId = key.slice(0, 36);
  await eventOrThrow(c.env.DB, c.ws, eventId);
  const t = now();
  let until: string | null = null;
  if (action === 'snooze') {
    const minutes = int(c.body, 'minutes', 1, 1440)!;
    if (!SNOOZE_MINUTES.includes(minutes as (typeof SNOOZE_MINUTES)[number])) throw badRequest('Snooze for 5, 10 or 60 minutes, or a day.');
    until = new Date(Date.parse(t) + minutes * 60_000).toISOString();
  }
  const state = action === 'dismiss' ? 'dismissed' : 'snoozed';
  return {
    statements: [c.env.DB.prepare(
      `INSERT INTO reminder_states (workspace_id, key, event_id, state, snooze_until, updated_at, author_id) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, key) DO UPDATE SET state = excluded.state, snooze_until = excluded.snooze_until,
         updated_at = excluded.updated_at, author_id = excluded.author_id`,
    ).bind(c.ws, key, eventId, state, until, t, c.userId)],
    status: 200, body: { key, state, snoozeUntil: until },
  };
}));

// ---------- calendar files (ICS) ----------
// Parsing and building happen on the device (shared/ics.ts). The server
// validates each normalized record and never fetches attachments or URLs.

on('GET', '/calendar/export', async (c) => {
  const projectId = c.url.searchParams.get('project');
  if (projectId && !ID_RE.test(projectId)) throw badRequest('project must be an opaque ID.');
  const db = c.env.DB;
  const p = projectId ? [projectId] : [];
  const [events, tasks, done] = await db.batch([
    db.prepare(EVENT_SELECT + (projectId ? ' AND project_id = ?' : '') + ' ORDER BY series_id IS NOT NULL, created_at').bind(c.ws, ...p),
    db.prepare(TASK_SELECT + (projectId ? ' AND i.project_id = ?' : '') + ' AND t.due_date IS NOT NULL ORDER BY t.due_date').bind(c.ws, ...p),
    db.prepare('SELECT task_id, occurrence_date FROM task_occurrences WHERE workspace_id = ?').bind(c.ws),
  ]);
  const doneByTask: Record<string, string[]> = {};
  for (const r of done!.results as Row[]) (doneByTask[String(r.task_id)] ??= []).push(String(r.occurrence_date));
  return json({ events: (events!.results as Row[]).map(toEvent), tasks: (tasks!.results as Row[]).map(toTask), doneByTask });
});

/** Which of the given IDs already exist, with their current values for comparison. */
on('POST', '/calendar/import/check', async (c) => {
  const eventIds = idList(c.body.eventIds, 2000);
  const taskIds = idList(c.body.taskIds, 2000);
  const db = c.env.DB;
  const events: CalendarEvent[] = [];
  const tasks: Task[] = [];
  for (let i = 0; i < eventIds.length; i += 90) {
    const chunk = eventIds.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT * FROM events WHERE workspace_id = ? AND id IN (${chunk.map(() => '?').join(',')})`).bind(c.ws, ...chunk).all<Row>();
    events.push(...results.map(toEvent));
  }
  for (let i = 0; i < taskIds.length; i += 90) {
    const chunk = taskIds.slice(i, i + 90);
    const { results } = await db.prepare(TASK_SELECT + ` AND t.item_id IN (${chunk.map(() => '?').join(',')})`).bind(c.ws, ...chunk).all<Row>();
    tasks.push(...results.map(toTask));
  }
  // Deleted events still count as existing, so a re-import never brings back something removed.
  return json({ events, tasks });
}, { readOnly: true, maxBody: 200_000 });

function idList(v: unknown, max: number): string[] {
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !ID_RE.test(x))) throw badRequest('IDs must be a list of opaque IDs.');
  return [...new Set(v as string[])];
}

const MAX_IMPORT_EVENTS = 200;
const MAX_IMPORT_TASKS = 200;

/** Imports one batch of normalized calendar records. Records whose IDs already exist are skipped, never overwritten. */
on('POST', '/calendar/import/commit', (c) => write(c, 'calendar.import', async () => {
  const db = c.env.DB;
  const rawEvents = c.body.events ?? [];
  const rawTasks = c.body.tasks ?? [];
  if (!Array.isArray(rawEvents) || rawEvents.length > MAX_IMPORT_EVENTS) throw badRequest(`Send at most ${MAX_IMPORT_EVENTS} events per batch.`);
  if (!Array.isArray(rawTasks) || rawTasks.length > MAX_IMPORT_TASKS) throw badRequest(`Send at most ${MAX_IMPORT_TASKS} tasks per batch.`);
  const t = now();

  // Validate everything before writing anything.
  const events: CalendarEvent[] = [];
  for (const raw of rawEvents as Row[]) {
    if (!raw || typeof raw !== 'object') throw badRequest('An event is not valid.');
    const tz = zone(raw);
    const ev: CalendarEvent = {
      id: id(raw, 'id')!, projectId: id(raw, 'projectId', false) ?? null, taskId: null,
      kind: oneOf(raw, 'kind', EVENT_KINDS) ?? 'appointment',
      title: str(raw, 'title', { max: 300, required: true })!,
      ...(timesField(raw) ?? (() => { throw badRequest('An event has no time.'); })()),
      zone: tz, notes: str(raw, 'notes', { max: 5000, allowEmpty: true }) ?? '', revision: 1,
      recurrence: recurrenceField(raw, tz) ?? null, exdates: [], seriesId: null, originalDate: null,
      reminders: remindersField(raw) ?? [], icsUid: str(raw, 'icsUid', { max: 500 }) ?? null,
    };
    if (raw.seriesId !== undefined && raw.seriesId !== null) {
      ev.seriesId = id(raw, 'seriesId')!;
      ev.originalDate = dateField(raw, 'originalDate') ?? null;
      if (!ev.originalDate || ev.recurrence) throw badRequest('An edited occurrence needs its original date and no repeat rule.');
    }
    if (raw.exdates !== undefined) {
      if (!Array.isArray(raw.exdates) || raw.exdates.length > 1000 || raw.exdates.some((d) => !isValidLocalDate(d))) throw badRequest('exdates must be dates.');
      ev.exdates = [...new Set(raw.exdates as string[])].sort();
    }
    seriesLimits(ev);
    events.push(ev);
  }
  const tasks: Task[] = [];
  for (const raw of rawTasks as Row[]) {
    if (!raw || typeof raw !== 'object') throw badRequest('A task is not valid.');
    const dueDate = dateField(raw, 'dueDate') ?? null;
    if (!dueDate) throw badRequest('Imported tasks need a due date.');
    const recurrence = recurrenceField(raw) ?? null;
    tasks.push({
      id: id(raw, 'id')!, projectId: id(raw, 'projectId', false) ?? null, title: str(raw, 'title', { max: 500, required: true })!,
      dueDate, priority: oneOf(raw, 'priority', PRIORITIES) ?? 'normal', completedAt: raw.completed === true ? t : null,
      createdAt: t, updatedAt: t, revision: 1, sourceItemId: null, type: 'todo', details: '', recurrence, nextDue: dueDate,
    });
  }

  // Projects named in the file must exist here; otherwise the record is kept as personal.
  const projectIds = [...new Set([...events, ...tasks].map((x) => x.projectId).filter((x): x is string => !!x))];
  const knownProjects = new Set<string>();
  for (let i = 0; i < projectIds.length; i += 90) {
    const chunk = projectIds.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id FROM projects WHERE workspace_id = ? AND deleted_at IS NULL AND id IN (${chunk.map(() => '?').join(',')})`)
      .bind(c.ws, ...chunk).all<Row>();
    for (const r of results) knownProjects.add(String(r.id));
  }
  let projectsCleared = 0;
  for (const x of [...events, ...tasks]) if (x.projectId && !knownProjects.has(x.projectId)) { x.projectId = null; projectsCleared++; }

  const existing = new Set<string>();
  const allIds = [...events.map((e) => e.id), ...tasks.map((x) => x.id), ...events.map((e) => e.seriesId).filter((x): x is string => !!x)];
  for (let i = 0; i < allIds.length; i += 90) {
    const chunk = allIds.slice(i, i + 90);
    const marks = chunk.map(() => '?').join(',');
    const [ev, it] = await db.batch([
      db.prepare(`SELECT id FROM events WHERE workspace_id = ? AND id IN (${marks})`).bind(c.ws, ...chunk),
      db.prepare(`SELECT id FROM items WHERE workspace_id = ? AND id IN (${marks})`).bind(c.ws, ...chunk),
    ]);
    for (const r of [...(ev!.results as Row[]), ...(it!.results as Row[])]) existing.add(String(r.id));
  }
  const newSeries = new Set(events.filter((e) => e.recurrence && !existing.has(e.id)).map((e) => e.id));
  const statements: D1PreparedStatement[] = [];
  let createdEvents = 0, createdTasks = 0, skipped = 0;
  // Series first, then edited occurrences that belong to a series in this batch or already stored.
  for (const ev of [...events].sort((a, b) => Number(!!a.seriesId) - Number(!!b.seriesId))) {
    if (existing.has(ev.id)) { skipped++; continue; }
    if (ev.seriesId && !newSeries.has(ev.seriesId) && !existing.has(ev.seriesId)) { skipped++; continue; }
    statements.push(insertEvent(db, c.ws, ev, t));
    createdEvents++;
  }
  for (const task of tasks) {
    if (existing.has(task.id)) { skipped++; continue; }
    statements.push(...createTaskStatements(db, c.ws, task));
    createdTasks++;
  }
  return { statements, status: 200, body: { createdEvents, createdTasks, skipped, projectsCleared } };
}), { maxBody: 2_000_000 });
