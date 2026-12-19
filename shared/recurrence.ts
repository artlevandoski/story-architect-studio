// Recurrence rules: the RFC 5545 RRULE subset the studio can show faithfully.
// Rules work on local calendar dates; the time of day comes from the event.
// Rules are stored as RRULE text so they round-trip through ICS unchanged.

import { addDays, addMonths, daysInMonth, isValidLocalDate, weekdayMondayFirst } from './dates';
import { wallClock } from './zoned';

export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface Rule {
  freq: Frequency;
  interval: number;
  /** Weekly only: Monday-first weekday numbers (0 = Monday). Empty means the start's weekday. */
  byDay: number[];
  count: number | null;
  /** Last allowed local date, inclusive. */
  until: string | null;
}

export const MAX_COUNT = 1000;
export const MAX_INTERVAL = 99;

export type RuleResult = { ok: true; rule: Rule } | { ok: false; reason: string };

const compact = (d: string) => d.replaceAll('-', '');
const expand = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

/**
 * Parses an RRULE value (with or without the "RRULE:" prefix). A UTC UNTIL
 * (from other calendar apps) is converted to a local date in `zone`.
 */
export function parseRule(text: string, zone?: string): RuleResult {
  if (typeof text !== 'string' || text.length > 300) return { ok: false, reason: 'The repeat rule is too long.' };
  const rule: Rule = { freq: 'DAILY', interval: 1, byDay: [], count: null, until: null };
  let freq: string | null = null;
  for (const part of text.replace(/^RRULE:/i, '').split(';').filter(Boolean)) {
    const [rawKey, value = ''] = part.split('=');
    const key = rawKey!.toUpperCase();
    const v = value.toUpperCase();
    if (key === 'FREQ') {
      if (!FREQUENCIES.includes(v as Frequency)) return { ok: false, reason: `Repeating ${v.toLowerCase() || 'with no frequency'} is not supported.` };
      freq = v;
    } else if (key === 'INTERVAL') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL) return { ok: false, reason: 'The repeat interval is out of range.' };
      rule.interval = n;
    } else if (key === 'COUNT') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) return { ok: false, reason: `A series can have at most ${MAX_COUNT} occurrences.` };
      rule.count = n;
    } else if (key === 'UNTIL') {
      const m = /^(\d{8})(T(\d{6})(Z)?)?$/.exec(v);
      if (!m) return { ok: false, reason: 'The repeat end date is not valid.' };
      let date = expand(m[1]!);
      if (m[4] && zone) {
        const t = Date.UTC(Number(m[1]!.slice(0, 4)), Number(m[1]!.slice(4, 6)) - 1, Number(m[1]!.slice(6, 8)),
          Number(m[3]!.slice(0, 2)), Number(m[3]!.slice(2, 4)), Number(m[3]!.slice(4, 6)));
        date = wallClock(t, zone).date;
      }
      if (!isValidLocalDate(date)) return { ok: false, reason: 'The repeat end date is not valid.' };
      rule.until = date;
    } else if (key === 'BYDAY') {
      const days: number[] = [];
      for (const code of v.split(',')) {
        const i = DAY_CODES.indexOf(code as (typeof DAY_CODES)[number]);
        if (i < 0) return { ok: false, reason: 'Repeating on a numbered weekday (such as "the second Tuesday") is not supported yet.' };
        if (!days.includes(i)) days.push(i);
      }
      rule.byDay = days.sort((a, b) => a - b);
    } else if (key === 'WKST') {
      if (v !== 'MO' && v !== 'SU') return { ok: false, reason: 'The week start is not valid.' };
      // Only matters for multi-week intervals with several days; Monday is used.
    } else {
      return { ok: false, reason: `Repeat rules using ${key} are not supported yet.` };
    }
  }
  if (!freq) return { ok: false, reason: 'The repeat rule has no frequency.' };
  rule.freq = freq as Frequency;
  if (rule.byDay.length && rule.freq !== 'WEEKLY') return { ok: false, reason: 'Choosing weekdays is only supported for weekly repeats.' };
  if (rule.count && rule.until) return { ok: false, reason: 'A repeat can end after a number of times or on a date, not both.' };
  return { ok: true, rule };
}

/** Serializes a rule. `untilValue` replaces the local UNTIL date (ICS needs UTC for timed events). */
export function formatRule(rule: Rule, untilValue?: string): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === 'WEEKLY' && rule.byDay.length) parts.push(`BYDAY=${rule.byDay.map((d) => DAY_CODES[d]).join(',')}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  if (rule.until) parts.push(`UNTIL=${untilValue ?? compact(rule.until)}`);
  return parts.join(';');
}

/** Normalizes a stored or submitted rule; returns null for "does not repeat". */
export function normalizeRule(text: string | null | undefined, zone?: string): RuleResult | null {
  if (text === null || text === undefined || text === '') return null;
  const r = parseRule(text, zone);
  return r.ok ? { ok: true, rule: r.rule } : r;
}

const UNIT: Record<Frequency, [string, string]> = {
  DAILY: ['day', 'days'], WEEKLY: ['week', 'weeks'], MONTHLY: ['month', 'months'], YEARLY: ['year', 'years'],
};

/** Plain-language description, for example "Every week on Thursday, 10 times". */
export function describeRule(rule: Rule, startDate: string): string {
  const [one, many] = UNIT[rule.freq];
  let s = rule.interval === 1 ? `Every ${one}` : `Every ${rule.interval} ${many}`;
  if (rule.freq === 'WEEKLY') {
    const days = rule.byDay.length ? rule.byDay : [weekdayMondayFirst(startDate)];
    s += ' on ' + listJoin(days.map((d) => DAY_NAMES[d]!));
  } else if (rule.freq === 'MONTHLY') {
    s += ` on day ${Number(startDate.slice(8))}`;
  }
  if (rule.count) s += rule.count === 1 ? ', once' : `, ${rule.count} times`;
  if (rule.until) s += `, until ${rule.until}`;
  return s;
}

function listJoin(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
}

/** Safety limit on generated dates while scanning a series (about 27 years of daily repeats). */
const MAX_SCAN = 10_000;

/**
 * Yields the local dates of a series in order, starting with `start`. COUNT
 * counts every generated date (exceptions do not extend a series), as in RFC 5545.
 */
export function* seriesDates(start: string, rule: Rule): Generator<string> {
  let emitted = 0;
  const done = (d: string) => (rule.until !== null && d > rule.until) || (rule.count !== null && emitted >= rule.count);
  const emit = (d: string) => { emitted++; return d; };
  if (rule.freq === 'DAILY') {
    for (let k = 0; k < MAX_SCAN; k++) {
      const d = addDays(start, k * rule.interval);
      if (done(d)) return;
      yield emit(d);
    }
  } else if (rule.freq === 'WEEKLY') {
    const days = rule.byDay.length ? rule.byDay : [weekdayMondayFirst(start)];
    const monday = addDays(start, -weekdayMondayFirst(start));
    for (let w = 0, scanned = 0; scanned < MAX_SCAN; w++) {
      const weekStart = addDays(monday, w * 7 * rule.interval);
      for (const day of days) {
        scanned++;
        const d = addDays(weekStart, day);
        if (d < start) continue;
        if (done(d)) return;
        yield emit(d);
      }
    }
  } else {
    const day = Number(start.slice(8));
    const month = Number(start.slice(5, 7));
    const step = rule.freq === 'MONTHLY' ? rule.interval : rule.interval * 12;
    for (let k = 0; k < MAX_SCAN; k++) {
      const shifted = addMonths(start.slice(0, 8) + '01', k * step);
      const y = Number(shifted.slice(0, 4)), m = Number(shifted.slice(5, 7));
      if (rule.freq === 'YEARLY' && m !== month) continue;
      if (rule.until !== null && shifted > rule.until) return;
      if (day > daysInMonth(y, m)) continue; // the 31st, or 29 February, is skipped in shorter months
      const d = shifted.slice(0, 8) + String(day).padStart(2, '0');
      if (done(d)) return;
      yield emit(d);
    }
  }
}

/** Series dates within [from, to] (inclusive local dates). Only the visible range is returned. */
export function occurrencesBetween(start: string, rule: Rule, from: string, to: string): string[] {
  const out: string[] = [];
  for (const d of seriesDates(start, rule)) {
    if (d > to) break;
    if (d >= from) out.push(d);
  }
  return out;
}

/** The first series date strictly after `after`, or null when the series has ended. */
export function nextOccurrenceAfter(start: string, rule: Rule, after: string | null): string | null {
  for (const d of seriesDates(start, rule)) if (after === null || d > after) return d;
  return null;
}

/** Whether `date` is one of the series dates. */
export function isOccurrence(start: string, rule: Rule, date: string): boolean {
  for (const d of seriesDates(start, rule)) {
    if (d === date) return true;
    if (d > date) return false;
  }
  return false;
}
