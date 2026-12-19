// Expands stored events into the occurrences visible in a range. Only the
// requested range is expanded; a series is never materialized in full.

import { addDays } from './dates';
import { occurrencesBetween, parseRule, type Rule } from './recurrence';
import type { CalendarEvent, CalendarOccurrence } from './types';
import { instantFor, wallClock } from './zoned';

export interface SeriesShape {
  /** Local start date and time of the first occurrence, in the event's zone. */
  firstDate: string; time: string;
  /** Timed: length in milliseconds. All-day: length in days. */
  length: number;
}

export function seriesShape(ev: CalendarEvent): SeriesShape {
  if (ev.allDay) {
    const days = Math.round((Date.parse(ev.endDate! + 'T00:00:00Z') - Date.parse(ev.startDate! + 'T00:00:00Z')) / 86_400_000);
    return { firstDate: ev.startDate!, time: '00:00', length: Math.max(1, days) };
  }
  const w = wallClock(ev.startAt!, ev.zone);
  return { firstDate: w.date, time: w.time, length: Date.parse(ev.endAt!) - Date.parse(ev.startAt!) };
}

/** Start and end of one occurrence of a series on a local date (wall clock kept across DST). */
export function occurrenceTimes(ev: CalendarEvent, date: string, shape = seriesShape(ev)) {
  if (ev.allDay) return { startAt: null, endAt: null, startDate: date, endDate: addDays(date, shape.length) };
  const startAt = instantFor(date, shape.time, ev.zone);
  return { startAt, endAt: new Date(Date.parse(startAt) + shape.length).toISOString(), startDate: null, endDate: null };
}

export function ruleOf(ev: { recurrence: string | null; zone: string }): Rule | null {
  if (!ev.recurrence) return null;
  const r = parseRule(ev.recurrence, ev.zone);
  return r.ok ? r.rule : null;
}

/**
 * Occurrences touching the local dates [from, to]. Timed events are kept with a
 * one-day margin because the viewer may be in a different zone; the client
 * places each on its own local date.
 */
export function expandEvents(events: CalendarEvent[], from: string, to: string): CalendarOccurrence[] {
  const out: CalendarOccurrence[] = [];
  const overridden = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.seriesId && e.originalDate) {
      if (!overridden.has(e.seriesId)) overridden.set(e.seriesId, new Set());
      overridden.get(e.seriesId)!.add(e.originalDate);
    }
  }
  const lo = addDays(from, -1), hi = addDays(to, 1);
  const touches = (o: { allDay: boolean; startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null }) =>
    o.allDay ? o.startDate! <= to && o.endDate! > from
      : o.startAt!.slice(0, 10) <= hi && o.endAt!.slice(0, 10) >= lo;

  for (const e of events) {
    const rule = ruleOf(e);
    if (e.recurrence && !rule) continue; // an unreadable rule is never guessed at
    if (!rule) {
      if (touches(e)) out.push({ ...e, occurrenceDate: e.seriesId ? e.originalDate : null, key: e.id + '|' + (e.originalDate ?? 'single') });
      continue;
    }
    const shape = seriesShape(e);
    const skip = new Set([...e.exdates, ...(overridden.get(e.id) ?? [])]);
    const scanFrom = e.allDay ? addDays(from, -(shape.length - 1)) : lo;
    for (const d of occurrencesBetween(shape.firstDate, rule, scanFrom, hi)) {
      if (skip.has(d)) continue;
      const times = occurrenceTimes(e, d, shape);
      const occ: CalendarOccurrence = { ...e, ...times, occurrenceDate: d, key: e.id + '|' + d };
      if (touches(occ)) out.push(occ);
    }
  }
  return out.sort((a, b) => (a.startDate ?? a.startAt!).localeCompare(b.startDate ?? b.startAt!));
}

/** The instant a reminder fires: minutes before the start; all-day events count from 9:00 local time. */
export function reminderFireAt(occ: { allDay: boolean; startAt: string | null; startDate: string | null; zone: string }, minutes: number): number {
  const start = occ.allDay ? Date.parse(instantFor(occ.startDate!, '09:00', occ.zone)) : Date.parse(occ.startAt!);
  return start - minutes * 60_000;
}

export const reminderKey = (eventId: string, occurrenceDate: string | null, minutes: number) =>
  `${eventId}|${occurrenceDate ?? 'single'}|${minutes}`;
export const REMINDER_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\|(\d{4}-\d{2}-\d{2}|single)\|\d{1,5}$/;
