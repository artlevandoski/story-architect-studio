import { describe, expect, it } from 'vitest';
import { describeRule, formatRule, isOccurrence, nextOccurrenceAfter, occurrencesBetween, parseRule, type Rule } from '../../shared/recurrence';
import { instantFor, resolveWallTime, wallClock } from '../../shared/zoned';
import { expandEvents, reminderFireAt, reminderKey, REMINDER_KEY_RE } from '../../shared/calendar';
import { buildIcs, parseIcs, uidFor, type IcsEvent } from '../../shared/ics';
import type { CalendarEvent, Task } from '../../shared/types';

const NY = 'America/New_York';
const rule = (text: string, zone?: string): Rule => {
  const r = parseRule(text, zone);
  if (!r.ok) throw new Error(r.reason);
  return r.rule;
};
const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: '11111111-1111-4111-8111-111111111111', projectId: null, taskId: null, kind: 'work_session', title: 'Session',
  allDay: false, startAt: null, endAt: null, startDate: null, endDate: null, zone: NY, notes: '', revision: 1,
  recurrence: null, exdates: [], seriesId: null, originalDate: null, reminders: [], icsUid: null, ...over,
});

describe('wall-clock time in a zone', () => {
  it('resolves ordinary, skipped and repeated local times', () => {
    expect(resolveWallTime('2026-10-22', '19:00', NY)).toEqual({ status: 'ok', instant: '2026-10-22T23:00:00.000Z' });
    expect(resolveWallTime('2026-11-05', '19:00', NY)).toEqual({ status: 'ok', instant: '2026-11-06T00:00:00.000Z' });
    // 2:30 AM on 14 March 2027 does not exist in New York; it moves forward by the gap.
    expect(resolveWallTime('2027-03-14', '02:30', NY)).toEqual({ status: 'skipped', instant: '2027-03-14T07:30:00.000Z', shiftedTo: '03:30' });
    // 1:30 AM on 1 November 2026 happens twice.
    expect(resolveWallTime('2026-11-01', '01:30', NY)).toEqual({ status: 'ambiguous', earlier: '2026-11-01T05:30:00.000Z', later: '2026-11-01T06:30:00.000Z' });
    expect(instantFor('2026-11-01', '01:30', NY, 'later')).toBe('2026-11-01T06:30:00.000Z');
  });

  it('handles zones east of UTC and midnight', () => {
    expect(instantFor('2026-12-16', '00:00', 'Asia/Tokyo')).toBe('2026-12-15T15:00:00.000Z');
    expect(wallClock('2026-12-15T15:00:00.000Z', 'Asia/Tokyo')).toEqual({ date: '2026-12-16', time: '00:00', seconds: 0 });
    expect(instantFor('2026-03-29', '01:30', 'Europe/London')).toBe('2026-03-29T01:30:00.000Z'); // skipped, shifted to 02:30 BST
  });
});

describe('repeat rules', () => {
  it('parses, describes and formats the supported subset', () => {
    const r = rule('RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=10');
    expect(r).toEqual({ freq: 'WEEKLY', interval: 1, byDay: [1, 3], count: 10, until: null });
    expect(formatRule(r)).toBe('FREQ=WEEKLY;BYDAY=TU,TH;COUNT=10');
    expect(describeRule(r, '2026-12-15')).toBe('Every week on Tuesday and Thursday, 10 times');
    expect(describeRule(rule('FREQ=MONTHLY;INTERVAL=2'), '2026-01-31')).toBe('Every 2 months on day 31');
  });

  it('refuses rules it cannot show faithfully', () => {
    expect(parseRule('FREQ=MONTHLY;BYDAY=2TU').ok).toBe(false);
    expect(parseRule('FREQ=HOURLY').ok).toBe(false);
    expect(parseRule('FREQ=DAILY;BYSETPOS=1').ok).toBe(false);
    expect(parseRule('FREQ=DAILY;COUNT=2;UNTIL=20270101').ok).toBe(false);
    expect(parseRule('FREQ=DAILY;COUNT=5000').ok).toBe(false);
  });

  it('converts a UTC UNTIL to the local date in the event zone', () => {
    // 03:59 UTC on 10 December is still 9 December in New York.
    expect(rule('FREQ=DAILY;UNTIL=20261210T035900Z', NY).until).toBe('2026-12-09');
  });

  it('expands daily, weekly, monthly and yearly series within a range only', () => {
    expect(occurrencesBetween('2026-12-30', rule('FREQ=DAILY;INTERVAL=2'), '2027-01-01', '2027-01-06')).toEqual(['2027-01-01', '2027-01-03', '2027-01-05']);
    expect(occurrencesBetween('2026-12-15', rule('FREQ=WEEKLY;BYDAY=MO,WE'), '2026-12-14', '2026-12-28')).toEqual(['2026-12-16', '2026-12-21', '2026-12-23', '2026-12-28']);
    // The 31st is skipped in shorter months, as in RFC 5545.
    expect(occurrencesBetween('2027-01-31', rule('FREQ=MONTHLY'), '2027-01-01', '2027-06-30')).toEqual(['2027-01-31', '2027-03-31', '2027-05-31']);
    // Leap day repeats only in leap years.
    expect(occurrencesBetween('2028-02-29', rule('FREQ=YEARLY'), '2028-01-01', '2036-12-31')).toEqual(['2028-02-29', '2032-02-29', '2036-02-29']);
    expect(occurrencesBetween('2026-12-15', rule('FREQ=DAILY;COUNT=3'), '2026-12-01', '2027-12-31')).toEqual(['2026-12-15', '2026-12-16', '2026-12-17']);
    expect(occurrencesBetween('2026-12-15', rule('FREQ=WEEKLY;UNTIL=20261229'), '2026-12-01', '2027-12-31')).toEqual(['2026-12-15', '2026-12-22', '2026-12-29']);
  });

  it('finds the next occurrence and checks membership', () => {
    const r = rule('FREQ=WEEKLY;COUNT=3');
    expect(nextOccurrenceAfter('2026-12-15', r, null)).toBe('2026-12-15');
    expect(nextOccurrenceAfter('2026-12-15', r, '2026-12-15')).toBe('2026-12-22');
    expect(nextOccurrenceAfter('2026-12-15', r, '2026-12-29')).toBeNull();
    expect(isOccurrence('2026-12-15', r, '2026-12-22')).toBe(true);
    expect(isOccurrence('2026-12-15', r, '2026-12-23')).toBe(false);
  });
});

describe('weekly 7 PM New York session across daylight saving (release test 2)', () => {
  const series = event({
    title: 'Writing session', startAt: '2026-10-22T23:00:00.000Z', endAt: '2026-10-23T01:00:00.000Z',
    recurrence: 'FREQ=WEEKLY;COUNT=6', reminders: [10],
  });

  it('keeps 7 PM local time on both sides of the change', () => {
    const occ = expandEvents([series], '2026-10-20', '2026-11-30');
    expect(occ.map((o) => o.startAt)).toEqual([
      '2026-10-22T23:00:00.000Z', '2026-10-29T23:00:00.000Z', // EDT (UTC-4)
      '2026-11-06T00:00:00.000Z', '2026-11-13T00:00:00.000Z', '2026-11-20T00:00:00.000Z', '2026-11-27T00:00:00.000Z', // EST (UTC-5)
    ]);
    expect(occ.every((o) => wallClock(o.startAt!, NY).time === '19:00')).toBe(true);
    expect(occ.every((o) => Date.parse(o.endAt!) - Date.parse(o.startAt!) === 2 * 3_600_000)).toBe(true);
    expect(occ[2]!.occurrenceDate).toBe('2026-11-05');
  });

  it('cancels and edits single occurrences without touching the rest', () => {
    const cancelled = { ...series, exdates: ['2026-11-05'] };
    const edited = event({
      id: '22222222-2222-4222-8222-222222222222', title: 'Writing session (late)', seriesId: series.id, originalDate: '2026-11-12',
      startAt: '2026-11-13T01:00:00.000Z', endAt: '2026-11-13T02:00:00.000Z',
    });
    const occ = expandEvents([cancelled, edited], '2026-10-20', '2026-11-30');
    expect(occ.map((o) => o.occurrenceDate)).toEqual(['2026-10-22', '2026-10-29', '2026-11-12', '2026-11-19', '2026-11-26']);
    expect(occ.find((o) => o.occurrenceDate === '2026-11-12')!.title).toBe('Writing session (late)');
    // Only the visible range is expanded.
    expect(expandEvents([cancelled], '2026-11-18', '2026-11-20').map((o) => o.occurrenceDate)).toEqual(['2026-11-19']);
  });

  it('computes stable reminder keys and fire times', () => {
    const [first] = expandEvents([series], '2026-10-22', '2026-10-22');
    expect(new Date(reminderFireAt(first!, 10)).toISOString()).toBe('2026-10-22T22:50:00.000Z');
    const key = reminderKey(series.id, '2026-10-22', 10);
    expect(REMINDER_KEY_RE.test(key)).toBe(true);
    // All-day reminders count from 9:00 local time on the day.
    expect(new Date(reminderFireAt({ allDay: true, startAt: null, startDate: '2026-12-15', zone: NY }, 60)).toISOString()).toBe('2026-12-15T13:00:00.000Z');
  });

  it('round-trips through ICS twice with the same records', async () => {
    const cancelled = { ...series, exdates: ['2026-11-05'], projectId: '33333333-3333-4333-8333-333333333333' };
    const edited = event({
      id: '22222222-2222-4222-8222-222222222222', title: 'Writing session (late)', seriesId: series.id, originalDate: '2026-11-12',
      startAt: '2026-11-13T01:00:00.000Z', endAt: '2026-11-13T02:00:00.000Z', projectId: cancelled.projectId,
    });
    const visit = event({
      id: '44444444-4444-4444-8444-444444444444', kind: 'appointment', title: 'Visit in Tokyo', allDay: true,
      startDate: '2026-12-20', endDate: '2026-12-23', zone: 'Asia/Tokyo', reminders: [1440],
    });
    const task: Task = {
      id: '55555555-5555-4555-8555-555555555555', projectId: null, title: 'Back up files', dueDate: '2026-02-28', priority: 'high',
      completedAt: null, createdAt: '', updatedAt: '', revision: 1, sourceItemId: null, recurrence: 'FREQ=MONTHLY', nextDue: '2026-02-28', type: 'todo', details: '',
    };
    const stamp = new Date('2026-12-15T12:00:00Z');
    const first = buildIcs({ events: [cancelled, edited, visit], tasks: [task] }, stamp);
    expect(first).toContain('DTSTART;TZID=America/New_York:20261022T190000');
    expect(first).toContain('EXDATE;TZID=America/New_York:20261105T190000');
    expect(first).toContain('RECURRENCE-ID;TZID=America/New_York:20261112T190000');
    expect(first).toContain('DTSTART;VALUE=DATE:20261220');
    expect(first).toContain('DUE;VALUE=DATE:20260228');

    const plan = await parseIcs(first, 'Europe/London');
    expect(plan.skipped).toEqual([]);
    const toEvents = (evs: IcsEvent[]): CalendarEvent[] => evs.map((e) => ({ ...e, taskId: null, revision: 1, icsUid: e.icsUid.endsWith('@story-architect-studio') ? null : e.icsUid }));
    const byId = new Map(plan.events.map((e) => [e.id, e]));
    // Same IDs as the originals, so a re-import is recognized as existing records.
    expect([...byId.keys()].sort()).toEqual([series.id, edited.id, visit.id].sort());
    expect(plan.tasks.map((x) => x.id)).toEqual([task.id]);
    const s = byId.get(series.id)!;
    expect(s).toMatchObject({ startAt: series.startAt, endAt: series.endAt, zone: NY, recurrence: 'FREQ=WEEKLY;COUNT=6', exdates: ['2026-11-05'], reminders: [10], projectId: cancelled.projectId });
    expect(byId.get(edited.id)).toMatchObject({ seriesId: series.id, originalDate: '2026-11-12', startAt: edited.startAt });
    expect(byId.get(visit.id)).toMatchObject({ allDay: true, startDate: '2026-12-20', endDate: '2026-12-23', reminders: [1440] });

    const second = buildIcs({ events: toEvents(plan.events), tasks: plan.tasks.map((x) => ({ ...task, ...x, completedAt: null })) }, stamp);
    const plan2 = await parseIcs(second, 'Europe/London');
    expect(plan2.events.map((e) => ({ ...e, zone: e.allDay ? 'x' : e.zone }))).toEqual(plan.events.map((e) => ({ ...e, zone: e.allDay ? 'x' : e.zone })));
    expect(plan2.tasks).toEqual(plan.tasks);
  });
});

describe('importing other calendar files', () => {
  const wrap = (body: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n${body}END:VCALENDAR\r\n`;

  it('keeps foreign UIDs, maps Windows zones and reports what was left out', async () => {
    const ics = wrap([
      'BEGIN:VEVENT', 'UID:abc-123@example.com', 'DTSTAMP:20261201T000000Z', 'SUMMARY:Team sync',
      'DTSTART;TZID=Eastern Standard Time:20261216T090000', 'DTEND;TZID=Eastern Standard Time:20261216T093000',
      'RRULE:FREQ=WEEKLY;UNTIL=20270113T140000Z', 'EXDATE;TZID=Eastern Standard Time:20261230T090000',
      'ATTENDEE:mailto:someone@example.com', 'ATTACH:https://example.com/agenda.pdf', 'LOCATION:Studio',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT', 'UID:abc-123@example.com', 'DTSTAMP:20261201T000000Z', 'RECURRENCE-ID;TZID=Eastern Standard Time:20261223T090000',
      'STATUS:CANCELLED', 'DTSTART;TZID=Eastern Standard Time:20261223T090000', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:odd@example.com', 'DTSTAMP:20261201T000000Z', 'SUMMARY:Second Tuesday',
      'DTSTART:20261208T150000Z', 'RRULE:FREQ=MONTHLY;BYDAY=2TU', 'END:VEVENT',
      'BEGIN:VEVENT', 'DTSTAMP:20261201T000000Z', 'SUMMARY:No UID', 'DTSTART;VALUE=DATE:20261201', 'END:VEVENT',
      'BEGIN:VTODO', 'UID:todo-1@example.com', 'SUMMARY:Undated', 'END:VTODO',
    ].join('\r\n') + '\r\n');
    const plan = await parseIcs(ics, 'Europe/London');
    expect(plan.events).toHaveLength(1);
    const e = plan.events[0]!;
    expect(e).toMatchObject({
      icsUid: 'abc-123@example.com', zone: NY, startAt: '2026-12-16T14:00:00.000Z', endAt: '2026-12-16T14:30:00.000Z',
      recurrence: 'FREQ=WEEKLY;UNTIL=20270113', exdates: ['2026-12-23', '2026-12-30'], reminders: [15],
    });
    expect(e.notes).toContain('Location: Studio');
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await parseIcs(ics, 'Europe/London')).events[0]!.id).toBe(e.id); // stable across imports
    expect(plan.skipped.map((x) => x.title)).toEqual(['Second Tuesday', 'No UID', 'Undated']);
    expect(plan.ignored.map((x) => x.field).sort()).toEqual(['ATTACH', 'ATTENDEE']);
    expect(plan.ignored.find((x) => x.field === 'ATTACH')!.reason).toMatch(/never imported or opened/);
    expect(uidFor({ id: e.id, icsUid: e.icsUid })).toBe('abc-123@example.com');
  });

  it('rejects files that are not calendars', async () => {
    await expect(parseIcs('hello', 'UTC')).rejects.toThrow(/not a readable calendar/);
  });
});
