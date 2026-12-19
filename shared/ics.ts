// Calendar files (ICS, RFC 5545) through ical.js. Import produces a preview
// plan of normalized records; nothing is written until the user confirms.
// UIDs, time zones, repeat rules and cancelled or edited occurrences are kept,
// so exporting and importing again never creates duplicates.

import ICAL from 'ical.js';
import { addDays, isValidLocalDate } from './dates';
import { formatRule, parseRule } from './recurrence';
import { stableId } from './prototype';
import { EVENT_KINDS, PRIORITIES, type CalendarEvent, type EventKind, type Priority, type Task } from './types';
import { instantFor, isValidZone, resolveWallTime, wallClock } from './zoned';

export const ICS_UID_DOMAIN = 'story-architect-studio';
export const MAX_ICS_BYTES = 5 * 1024 * 1024;
const MAX_COMPONENTS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface IcsEvent {
  id: string; icsUid: string; title: string; kind: EventKind; projectId: string | null; notes: string;
  allDay: boolean; startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null;
  zone: string; recurrence: string | null; exdates: string[]; reminders: number[];
  seriesId: string | null; originalDate: string | null;
}
export interface IcsTask {
  id: string; title: string; dueDate: string; recurrence: string | null; priority: Priority; completed: boolean; projectId: string | null;
}
export interface IcsPlan {
  events: IcsEvent[]; tasks: IcsTask[];
  /** Rows that cannot be imported, with a plain reason. */
  skipped: { title: string; reason: string }[];
  /** Fields that were left out, such as attendees and attachments. */
  ignored: { field: string; count: number; reason: string }[];
  warnings: string[];
}

// ---------- import ----------

/** Common Windows zone names that calendar apps write instead of IANA names. */
const WINDOWS_ZONES: Record<string, string> = {
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles',
  'US Mountain Standard Time': 'America/Phoenix', 'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest', 'E. Europe Standard Time': 'Europe/Chisinau',
  'India Standard Time': 'Asia/Kolkata', 'China Standard Time': 'Asia/Shanghai', 'Tokyo Standard Time': 'Asia/Tokyo',
  'AUS Eastern Standard Time': 'Australia/Sydney', 'New Zealand Standard Time': 'Pacific/Auckland', UTC: 'UTC',
};

const HANDLED = new Set([
  'uid', 'dtstamp', 'created', 'last-modified', 'sequence', 'summary', 'description', 'location', 'dtstart', 'dtend',
  'duration', 'rrule', 'exdate', 'recurrence-id', 'status', 'transp', 'class', 'x-sas-kind', 'x-sas-project-id',
  'x-sas-id', 'due', 'priority', 'completed', 'percent-complete', 'categories',
]);
const IGNORED_REASONS: Record<string, string> = {
  attach: 'Attachments are never imported or opened.',
  attendee: 'Guest lists are not imported.', organizer: 'Organizers are not imported.',
  rdate: 'Extra one-off dates in a series are not supported yet; the regular occurrences were kept.',
  exrule: 'Exclusion rules are not supported; the regular occurrences were kept.',
  url: 'Web addresses on events are not imported.', conference: 'Meeting links are not imported.',
};

interface Ctx { deviceZone: string; warnings: Set<string>; ignored: Map<string, number> }

function zoneOf(prop: ICAL.Property | null, time: ICAL.Time, ctx: Ctx): string {
  if (time.zone === ICAL.Timezone.utcTimezone || time.toString().endsWith('Z')) return 'UTC';
  const tzid = prop?.getParameter('tzid');
  const name = typeof tzid === 'string' ? tzid : Array.isArray(tzid) ? String(tzid[0]) : null;
  if (!name) {
    ctx.warnings.add('Some times had no time zone; they were read in your time zone.');
    return ctx.deviceZone;
  }
  if (isValidZone(name as unknown)) return name;
  if (WINDOWS_ZONES[name]) return WINDOWS_ZONES[name]!;
  const tail = /([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)$/.exec(name)?.[1];
  if (tail && isValidZone(tail)) return tail;
  ctx.warnings.add(`The time zone "${name.slice(0, 60)}" is not recognized; those times were read in your time zone.`);
  return ctx.deviceZone;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const dateOf = (t: ICAL.Time) => `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}`;
const timeOf = (t: ICAL.Time) => `${pad(t.hour)}:${pad(t.minute)}`;

/** A property's time as an instant, plus the local date in `zone`. */
function instantOf(t: ICAL.Time, zone: string, ctx: Ctx): string {
  if (zone === 'UTC') return new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second)).toISOString();
  const r = resolveWallTime(dateOf(t), timeOf(t), zone);
  if (r.status === 'skipped') ctx.warnings.add('A time fell in a daylight saving gap and was moved forward by the gap.');
  if (r.status === 'ambiguous') ctx.warnings.add('A time happened twice when clocks went back; the first one was used.');
  return r.status === 'ambiguous' ? r.earlier : r.instant;
}

/** Local date of a date or date-time value, in the event's zone. */
function localDateIn(prop: ICAL.Property, value: ICAL.Time, zone: string, ctx: Ctx): string {
  if (value.isDate) return dateOf(value);
  const z = zoneOf(prop, value, ctx);
  if (z === zone) return dateOf(value);
  return wallClock(instantOf(value, z, ctx), zone).date;
}

const text = (c: ICAL.Component, name: string) => {
  const v = c.getFirstPropertyValue(name);
  return typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
};

async function idFor(uid: string, comp: ICAL.Component, suffix = ''): Promise<string> {
  const own = text(comp, 'x-sas-id');
  if (UUID.test(own)) return own;
  const m = new RegExp(`^([0-9a-f-]{36})@${ICS_UID_DOMAIN}$`).exec(uid);
  if (m && UUID.test(m[1]!) && !suffix) return m[1]!;
  return stableId(`ics|${uid}${suffix}`);
}

function tally(comp: ICAL.Component, ctx: Ctx) {
  for (const p of comp.getAllProperties()) {
    if (HANDLED.has(p.name) || (p.name.startsWith('x-') && !p.name.startsWith('x-sas'))) continue;
    ctx.ignored.set(p.name, (ctx.ignored.get(p.name) ?? 0) + 1);
  }
}

function remindersOf(comp: ICAL.Component, allDay: boolean, ctx: Ctx): number[] {
  const out = new Set<number>();
  for (const alarm of comp.getAllSubcomponents('valarm')) {
    const prop = alarm.getFirstProperty('trigger');
    const value = prop?.getFirstValue();
    const related = prop?.getParameter('related');
    if (!(value instanceof ICAL.Duration) || related === 'END') {
      ctx.ignored.set('valarm', (ctx.ignored.get('valarm') ?? 0) + 1);
      continue;
    }
    const seconds = value.toSeconds();
    // All-day reminders count from 9:00 on the day, which is how the studio shows them.
    const minutes = allDay ? 540 - Math.round(seconds / 60) : -Math.round(seconds / 60);
    if (minutes < 0 || minutes > 40_320) {
      ctx.ignored.set('valarm', (ctx.ignored.get('valarm') ?? 0) + 1);
      continue;
    }
    out.add(minutes);
  }
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

export async function parseIcs(source: string, deviceZone: string): Promise<IcsPlan> {
  const plan: IcsPlan = { events: [], tasks: [], skipped: [], ignored: [], warnings: [] };
  if (source.length > MAX_ICS_BYTES) throw new Error('This calendar file is larger than 5 MB.');
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(source) as unknown as unknown[]);
  } catch {
    throw new Error('This is not a readable calendar (.ics) file.');
  }
  const cal = root.name === 'vcalendar' ? root : root.getFirstSubcomponent('vcalendar');
  if (!cal) throw new Error('This file has no calendar in it.');
  const ctx: Ctx = { deviceZone, warnings: new Set(), ignored: new Map() };
  const subs = cal.getAllSubcomponents();
  if (subs.length > MAX_COMPONENTS) throw new Error(`A calendar file can have at most ${MAX_COMPONENTS} entries.`);

  const masters = new Map<string, IcsEvent>();
  const overrides: { uid: string; comp: ICAL.Component }[] = [];
  for (const comp of subs) {
    if (comp.name === 'vtimezone') continue;
    const title = (text(comp, 'summary') || '(No title)').slice(0, 300);
    try {
      if (comp.name === 'vevent') {
        const uid = text(comp, 'uid');
        if (!uid) { plan.skipped.push({ title, reason: 'It has no UID, so it could not be matched on a later import.' }); continue; }
        if (comp.getFirstProperty('recurrence-id')) { overrides.push({ uid, comp }); continue; }
        if (text(comp, 'status').toUpperCase() === 'CANCELLED') { plan.skipped.push({ title, reason: 'It is cancelled.' }); continue; }
        const ev = await readEvent(comp, uid, title, ctx);
        if (typeof ev === 'string') { plan.skipped.push({ title, reason: ev }); continue; }
        tally(comp, ctx);
        plan.events.push(ev);
        masters.set(uid, ev);
      } else if (comp.name === 'vtodo') {
        const task = await readTask(comp, title, ctx);
        if (typeof task === 'string') { plan.skipped.push({ title, reason: task }); continue; }
        tally(comp, ctx);
        plan.tasks.push(task);
      } else {
        plan.skipped.push({ title, reason: `${comp.name.toUpperCase()} entries are not supported.` });
      }
    } catch {
      plan.skipped.push({ title, reason: 'Its dates could not be read.' });
    }
  }

  for (const { uid, comp } of overrides) {
    const title = (text(comp, 'summary') || '(No title)').slice(0, 300);
    const master = masters.get(uid);
    if (!master || !master.recurrence) { plan.skipped.push({ title, reason: 'It changes one occurrence of a series that is not in this file.' }); continue; }
    const ridProp = comp.getFirstProperty('recurrence-id')!;
    const originalDate = localDateIn(ridProp, ridProp.getFirstValue() as ICAL.Time, master.zone, ctx);
    if (text(comp, 'status').toUpperCase() === 'CANCELLED') {
      if (!master.exdates.includes(originalDate)) master.exdates.push(originalDate);
      continue;
    }
    const ev = await readEvent(comp, uid, title, ctx, '|' + originalDate);
    if (typeof ev === 'string') { plan.skipped.push({ title, reason: ev }); continue; }
    tally(comp, ctx);
    plan.events.push({
      ...ev, recurrence: null, exdates: [], seriesId: master.id, originalDate,
      kind: text(comp, 'x-sas-kind') ? ev.kind : master.kind,
      projectId: master.projectId,
    });
  }
  for (const e of plan.events) e.exdates.sort();

  plan.ignored = [...ctx.ignored].map(([field, count]) => ({
    field: field === 'valarm' ? 'Reminder' : field.toUpperCase(), count,
    reason: field === 'valarm' ? 'Reminders after the start or at a fixed time are not supported.' : IGNORED_REASONS[field] ?? 'This field is not used by the studio.',
  }));
  plan.warnings = [...ctx.warnings];
  return plan;
}

async function readEvent(comp: ICAL.Component, uid: string, title: string, ctx: Ctx, suffix = ''): Promise<IcsEvent | string> {
  const startProp = comp.getFirstProperty('dtstart');
  const start = startProp?.getFirstValue();
  if (!startProp || !(start instanceof ICAL.Time)) return 'It has no start time.';
  const allDay = start.isDate;
  const zone = allDay ? ctx.deviceZone : zoneOf(startProp, start, ctx);
  const endProp = comp.getFirstProperty('dtend');
  const end = endProp?.getFirstValue();
  const duration = comp.getFirstPropertyValue('duration');
  let times: Pick<IcsEvent, 'startAt' | 'endAt' | 'startDate' | 'endDate'>;
  if (allDay) {
    const startDate = dateOf(start);
    let endDate = end instanceof ICAL.Time ? dateOf(end) : duration instanceof ICAL.Duration
      ? addDays(startDate, Math.max(1, Math.round(duration.toSeconds() / 86_400))) : addDays(startDate, 1);
    if (endDate <= startDate) endDate = addDays(startDate, 1);
    if (!isValidLocalDate(startDate)) return 'Its date is not valid.';
    times = { startAt: null, endAt: null, startDate, endDate };
  } else {
    const startAt = instantOf(start, zone, ctx);
    let endAt = startAt;
    if (end instanceof ICAL.Time) endAt = end.isDate ? startAt : instantOf(end, zoneOf(endProp, end, ctx), ctx);
    else if (duration instanceof ICAL.Duration) endAt = new Date(Date.parse(startAt) + duration.toSeconds() * 1000).toISOString();
    if (endAt < startAt) endAt = startAt;
    if (Date.parse(endAt) - Date.parse(startAt) > 31 * 86_400_000) return 'It lasts longer than 31 days.';
    times = { startAt, endAt, startDate: null, endDate: null };
  }

  let recurrence: string | null = null;
  const rrule = comp.getFirstPropertyValue('rrule');
  if (rrule) {
    const parsed = parseRule(String(rrule), zone);
    if (!parsed.ok) return parsed.reason;
    recurrence = formatRule(parsed.rule);
  }
  const exdates: string[] = [];
  for (const p of comp.getAllProperties('exdate')) {
    for (const v of p.getValues()) if (v instanceof ICAL.Time) exdates.push(localDateIn(p, v, zone, ctx));
  }
  const kindText = text(comp, 'x-sas-kind');
  const project = text(comp, 'x-sas-project-id');
  const location = text(comp, 'location');
  const notes = [text(comp, 'description'), location ? `Location: ${location}` : ''].filter(Boolean).join('\n\n').slice(0, 5000);
  return {
    id: await idFor(uid, comp, suffix), icsUid: uid, title, notes,
    kind: (EVENT_KINDS as readonly string[]).includes(kindText) ? kindText as EventKind : 'appointment',
    projectId: UUID.test(project) ? project : null,
    allDay, ...times, zone, recurrence, exdates: [...new Set(exdates)], reminders: remindersOf(comp, allDay, ctx),
    seriesId: null, originalDate: null,
  };
}

async function readTask(comp: ICAL.Component, title: string, ctx: Ctx): Promise<IcsTask | string> {
  const uid = text(comp, 'uid');
  if (!uid) return 'It has no UID, so it could not be matched on a later import.';
  const dueProp = comp.getFirstProperty('due');
  const due = dueProp?.getFirstValue();
  if (!dueProp || !(due instanceof ICAL.Time)) return 'Tasks without a due date are not imported.';
  const dueDate = due.isDate ? dateOf(due) : wallClock(instantOf(due, zoneOf(dueProp, due, ctx), ctx), ctx.deviceZone).date;
  let recurrence: string | null = null;
  const rrule = comp.getFirstPropertyValue('rrule');
  if (rrule) {
    const parsed = parseRule(String(rrule), ctx.deviceZone);
    if (!parsed.ok) return parsed.reason;
    recurrence = formatRule(parsed.rule);
  }
  const p = Number(comp.getFirstPropertyValue('priority') ?? 0);
  const priority: Priority = p >= 1 && p <= 4 ? 'high' : p >= 6 ? 'low' : 'normal';
  const project = text(comp, 'x-sas-project-id');
  return {
    id: await idFor(uid, comp), title: title.slice(0, 500), dueDate, recurrence, priority,
    completed: text(comp, 'status').toUpperCase() === 'COMPLETED' || !!comp.getFirstProperty('completed'),
    projectId: UUID.test(project) ? project : null,
  };
}

// ---------- export ----------

const toIcalDate = (d: string) => ICAL.Time.fromData({ year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)), day: Number(d.slice(8, 10)), isDate: true });
function toIcalLocal(date: string, time: string): ICAL.Time {
  return ICAL.Time.fromData({
    year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)),
    hour: Number(time.slice(0, 2)), minute: Number(time.slice(3, 5)), second: 0, isDate: false,
  });
}
function utcStamp(instant: string | number): string {
  return new Date(instant).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** A date-time property in the event's own zone (TZID), or UTC. */
function timeProp(name: string, instant: string, zone: string): ICAL.Property {
  const p = new ICAL.Property(name);
  if (zone === 'UTC') {
    p.setValue(ICAL.Time.fromDateTimeString(new Date(instant).toISOString().slice(0, 19) + 'Z'));
    return p;
  }
  const w = wallClock(instant, zone);
  p.setParameter('tzid', zone);
  p.setValue(toIcalLocal(w.date, w.time));
  return p;
}
function dateProp(name: string, date: string): ICAL.Property {
  const p = new ICAL.Property(name);
  p.resetType('date');
  p.setValue(toIcalDate(date));
  return p;
}

export const uidFor = (e: { id: string; icsUid: string | null }) => e.icsUid ?? `${e.id}@${ICS_UID_DOMAIN}`;

export function buildIcs(data: { events: CalendarEvent[]; tasks: Task[] }, stamp = new Date()): string {
  const cal = new ICAL.Component(['vcalendar', [], []]);
  cal.updatePropertyWithValue('prodid', '-//Story Architect Studio//Calendar 1//EN');
  cal.updatePropertyWithValue('version', '2.0');
  cal.updatePropertyWithValue('calscale', 'GREGORIAN');
  const dtstamp = ICAL.Time.fromDateTimeString(stamp.toISOString().slice(0, 19) + 'Z');
  const byId = new Map(data.events.map((e) => [e.id, e]));

  for (const e of data.events) {
    const series = e.seriesId ? byId.get(e.seriesId) : undefined;
    if (e.seriesId && !series) continue; // an edited occurrence is only meaningful with its series
    const v = new ICAL.Component('vevent');
    v.addPropertyWithValue('uid', uidFor(series ?? e));
    v.addPropertyWithValue('dtstamp', dtstamp);
    v.addPropertyWithValue('summary', e.title);
    if (e.notes) v.addPropertyWithValue('description', e.notes);
    v.addPropertyWithValue('x-sas-kind', e.kind);
    if (e.projectId) v.addPropertyWithValue('x-sas-project-id', e.projectId);
    if (series) v.addPropertyWithValue('x-sas-id', e.id);
    if (e.allDay) {
      v.addProperty(dateProp('dtstart', e.startDate!));
      v.addProperty(dateProp('dtend', e.endDate!));
    } else {
      v.addProperty(timeProp('dtstart', e.startAt!, e.zone));
      v.addProperty(timeProp('dtend', e.endAt!, e.zone));
    }
    if (series && e.originalDate) {
      // RECURRENCE-ID names the original occurrence in the series' own terms.
      if (series.allDay) v.addProperty(dateProp('recurrence-id', e.originalDate));
      else v.addProperty(timeProp('recurrence-id', instantFor(e.originalDate, wallClock(series.startAt!, series.zone).time, series.zone), series.zone));
    }
    if (e.recurrence) {
      const parsed = parseRule(e.recurrence, e.zone);
      if (parsed.ok) {
        let until: string | undefined;
        if (parsed.rule.until && !e.allDay) {
          // RFC 5545: with a zoned start, UNTIL is the UTC time of the last allowed start.
          until = utcStamp(instantFor(parsed.rule.until, wallClock(e.startAt!, e.zone).time, e.zone));
        }
        v.addPropertyWithValue('rrule', ICAL.Recur.fromString(formatRule(parsed.rule, until)));
      }
      const time = e.allDay ? null : wallClock(e.startAt!, e.zone).time;
      for (const d of e.exdates) {
        v.addProperty(time === null ? dateProp('exdate', d) : timeProp('exdate', instantFor(d, time, e.zone), e.zone));
      }
    }
    for (const minutes of e.reminders) {
      const alarm = new ICAL.Component('valarm');
      alarm.addPropertyWithValue('action', 'DISPLAY');
      alarm.addPropertyWithValue('description', e.title);
      const seconds = e.allDay ? (540 - minutes) * 60 : -minutes * 60;
      alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(seconds));
      v.addSubcomponent(alarm);
    }
    cal.addSubcomponent(v);
  }

  for (const t of data.tasks) {
    if (!t.dueDate) continue;
    const v = new ICAL.Component('vtodo');
    v.addPropertyWithValue('uid', `${t.id}@${ICS_UID_DOMAIN}`);
    v.addPropertyWithValue('dtstamp', dtstamp);
    v.addPropertyWithValue('summary', t.title);
    v.addProperty(dateProp('due', t.dueDate));
    if (t.recurrence) v.addPropertyWithValue('rrule', ICAL.Recur.fromString(t.recurrence));
    v.addPropertyWithValue('priority', t.priority === 'high' ? 1 : t.priority === 'low' ? 9 : 5);
    v.addPropertyWithValue('status', t.completedAt ? 'COMPLETED' : 'NEEDS-ACTION');
    if (t.projectId) v.addPropertyWithValue('x-sas-project-id', t.projectId);
    cal.addSubcomponent(v);
  }
  return cal.toString().replace(/\r?\n/g, '\r\n') + '\r\n';
}

