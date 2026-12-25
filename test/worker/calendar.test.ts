import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';
import { wallClock } from '../../shared/zoned';

type C = Awaited<ReturnType<typeof client>>;
const NY = 'America/New_York';

async function project(c: C, name = 'Lantern Run') {
  const r = await c.send('POST', '/projects', { id: uid(), name, type: 'Video game' });
  expect(r.status).toBe(201);
  return r.body;
}

async function weeklySession(c: C, extra: Record<string, unknown> = {}) {
  const r = await c.send('POST', '/events', {
    id: uid(), title: 'Writing session', kind: 'work_session', zone: NY,
    startAt: '2026-10-22T23:00:00.000Z', endAt: '2026-10-23T01:00:00.000Z', recurrence: 'FREQ=WEEKLY;COUNT=6', ...extra,
  });
  expect(r.status).toBe(201);
  return r.body;
}

describe('one task record across views (release test 1)', () => {
  it('schedules, moves and completes a task with every view agreeing', async () => {
    const a = await client('tester-a');
    const p = await project(a);
    const t = await a.send('POST', '/tasks', { id: uid(), title: 'Print prototype board', projectId: p.id, dueDate: '2026-12-15' });
    expect(t.status).toBe(201);
    const moved = await a.send('PATCH', `/tasks/${t.body.id}`, { dueDate: '2026-12-18', revision: 1 });
    expect(moved.body.dueDate).toBe('2026-12-18');
    let cal = await a.get(`/calendar?from=2026-12-14&to=2026-12-20`);
    expect(cal.body.tasks.filter((x: any) => x.id === t.body.id).map((x: any) => x.dueDate)).toEqual(['2026-12-18']);
    await a.send('PATCH', `/tasks/${t.body.id}`, { completed: true, revision: moved.body.revision });
    cal = await a.get(`/calendar?from=2026-12-14&to=2026-12-20&project=${p.id}`);
    expect(cal.body.tasks.find((x: any) => x.id === t.body.id).completedAt).not.toBeNull();
    const detail = await a.get(`/projects/${p.id}`);
    expect(detail.body.tasks.filter((x: any) => x.id === t.body.id)).toHaveLength(1);
    const open = await a.get('/tasks?status=open');
    expect(open.body.some((x: any) => x.id === t.body.id)).toBe(false);
  });
});

describe('repeating events', () => {
  it('keeps 7 PM New York time across daylight saving, with one cancelled and one edited occurrence', async () => {
    const a = await client('tester-a');
    const s = await weeklySession(a, { reminders: [10] });
    const cancel = await a.send('POST', `/events/${s.id}/cancel`, { date: '2026-11-05', revision: 1 });
    expect(cancel.status).toBe(200);
    expect(cancel.body.exdates).toEqual(['2026-11-05']);
    const stale = await a.send('POST', `/events/${s.id}/cancel`, { date: '2026-11-19', revision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.current.revision).toBe(2);
    const edited = await a.send('POST', `/events/${s.id}/override`, {
      id: uid(), date: '2026-11-12', title: 'Writing session (late)', startAt: '2026-11-13T01:00:00.000Z', endAt: '2026-11-13T02:00:00.000Z',
    });
    expect(edited.status).toBe(201);
    const again = await a.send('POST', `/events/${s.id}/override`, {
      id: uid(), date: '2026-11-12', startAt: '2026-11-13T01:00:00.000Z', endAt: '2026-11-13T02:00:00.000Z',
    });
    expect(again.status).toBe(409); // one edited version per date

    const cal = await a.get('/calendar?from=2026-10-19&to=2026-11-30');
    const mine = cal.body.events.filter((e: any) => e.id === s.id || e.seriesId === s.id);
    expect(mine.map((e: any) => e.occurrenceDate)).toEqual(['2026-10-22', '2026-10-29', '2026-11-12', '2026-11-19', '2026-11-26']);
    const plain = mine.filter((e: any) => e.id === s.id);
    expect(plain.every((e: any) => wallClock(e.startAt, NY).time === '19:00')).toBe(true);
    expect(plain.map((e: any) => e.startAt.slice(11, 16))).toEqual(['23:00', '23:00', '00:00', '00:00']);
    expect(new Set(mine.map((e: any) => e.key)).size).toBe(mine.length);

    // Edit all: retitle the series; the edited occurrence keeps its own title.
    const all = await a.send('PATCH', `/events/${s.id}`, { title: 'Novel session', revision: 2 });
    expect(all.status).toBe(200);
    const after = await a.get('/calendar?from=2026-11-10&to=2026-11-20');
    expect(after.body.events.filter((e: any) => e.id === s.id || e.seriesId === s.id).map((e: any) => e.title))
      .toEqual(['Writing session (late)', 'Novel session']);

    // Deleting the series removes the edited occurrence as well.
    const del = await a.send('POST', `/events/${s.id}/delete`, { revision: 3 });
    expect(del.status).toBe(200);
    const gone = await a.get('/calendar?from=2026-10-19&to=2026-11-30');
    expect(gone.body.events.filter((e: any) => e.id === s.id || e.seriesId === s.id)).toEqual([]);
  });

  it('deleting an edited occurrence cancels that date', async () => {
    const a = await client('tester-a');
    const s = await weeklySession(a, { startAt: '2027-01-07T00:00:00.000Z', endAt: '2027-01-07T01:00:00.000Z', recurrence: 'FREQ=WEEKLY;COUNT=3' });
    const ov = await a.send('POST', `/events/${s.id}/override`, { id: uid(), date: '2027-01-13', startAt: '2027-01-14T02:00:00.000Z', endAt: '2027-01-14T03:00:00.000Z' });
    await a.send('POST', `/events/${ov.body.id}/delete`, { revision: 1 });
    const series = await a.get(`/events/${s.id}`);
    expect(series.body.exdates).toEqual(['2027-01-13']);
    const cal = await a.get('/calendar?from=2027-01-01&to=2027-01-31');
    expect(cal.body.events.filter((e: any) => e.id === s.id).map((e: any) => e.occurrenceDate)).toEqual(['2027-01-06', '2027-01-20']);
  });

  it('refuses rules and dates it cannot honor', async () => {
    const a = await client('tester-a');
    const bad = await a.send('POST', '/events', {
      id: uid(), title: 'Second Tuesday', zone: NY, startAt: '2026-12-08T15:00:00Z', endAt: '2026-12-08T16:00:00Z', recurrence: 'FREQ=MONTHLY;BYDAY=2TU',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/numbered weekday/);
    const s = await weeklySession(a);
    expect((await a.send('POST', `/events/${s.id}/cancel`, { date: '2026-10-23', revision: 1 })).status).toBe(400);
    expect((await a.send('POST', `/events/${s.id}/cancel`, { date: '2026-12-31', revision: 1 })).status).toBe(400); // after COUNT
  });

  it('shows all-day visits on their own dates whatever the zone', async () => {
    const a = await client('tester-a');
    const v = await a.send('POST', '/events', {
      id: uid(), title: 'Visit in Tokyo', kind: 'appointment', zone: 'Asia/Tokyo', allDay: true, startDate: '2027-02-27', endDate: '2027-03-02',
    });
    expect(v.status).toBe(201);
    const cal = await a.get('/calendar?from=2027-03-01&to=2027-03-01');
    expect(cal.body.events.find((e: any) => e.id === v.body.id)).toMatchObject({ startDate: '2027-02-27', endDate: '2027-03-02' });
    expect((await a.get('/calendar?from=2027-03-02&to=2027-03-05')).body.events.some((e: any) => e.id === v.body.id)).toBe(false);
  });
});

describe('repeating tasks', () => {
  it('tracks completion per occurrence on one task record', async () => {
    const a = await client('tester-a');
    const t = await a.send('POST', '/tasks', { id: uid(), title: 'Back up files', dueDate: '2028-02-28', recurrence: 'FREQ=DAILY;COUNT=3' });
    expect(t.status).toBe(201);
    expect(t.body.nextDue).toBe('2028-02-28');
    expect((await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2028-03-05', done: true })).status).toBe(400);
    const k = 'occ-' + uid();
    expect((await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2028-02-28', done: true }, k)).status).toBe(200);
    expect((await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2028-02-28', done: true }, k)).replay).toBe(true);
    let open = await a.get('/tasks?status=open');
    expect(open.body.find((x: any) => x.id === t.body.id).nextDue).toBe('2028-02-29'); // leap day
    const cal = await a.get('/calendar?from=2028-02-27&to=2028-03-03');
    const occ = cal.body.tasks.filter((x: any) => x.id === t.body.id);
    expect(occ.map((x: any) => [x.occurrenceDate, !!x.completedAt])).toEqual([['2028-02-28', true], ['2028-02-29', false], ['2028-03-01', false]]);
    expect(occ.every((x: any) => x.dueDate === '2028-02-28')).toBe(true); // the record's own date is unchanged
    await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2028-02-29', done: true });
    await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2028-03-01', done: true });
    open = await a.get('/tasks?status=open');
    expect(open.body.some((x: any) => x.id === t.body.id)).toBe(false); // last occurrence completes the task
    await a.send('POST', `/tasks/${t.body.id}/occurrences`, { date: '2028-03-01', done: false });
    open = await a.get('/tasks?status=open');
    expect(open.body.find((x: any) => x.id === t.body.id).nextDue).toBe('2028-03-01');
  });

  it('needs a first due date to repeat', async () => {
    const a = await client('tester-a');
    expect((await a.send('POST', '/tasks', { id: uid(), title: 'No date', recurrence: 'FREQ=WEEKLY' })).status).toBe(400);
  });
});

describe('reminders', () => {
  it('lists due reminders once, and dismiss and snooze are idempotent', async () => {
    const a = await client('tester-a');
    const ev = await a.send('POST', '/events', {
      id: uid(), title: 'Release build', kind: 'release', zone: 'UTC', startAt: '2027-05-04T15:00:00Z', endAt: '2027-05-04T16:00:00Z', reminders: [10, 1440],
    });
    const due = await a.get('/reminders?from=2027-05-04T14:45:00Z&to=2027-05-04T14:55:00Z');
    expect(due.body.filter((r: any) => r.eventId === ev.body.id).map((r: any) => r.fireAt)).toEqual(['2027-05-04T14:50:00.000Z']);
    const k = 'rem-' + uid();
    const key = due.body.find((r: any) => r.eventId === ev.body.id).key;
    expect((await a.send('POST', '/reminders/state', { key, action: 'dismiss' }, k)).status).toBe(200);
    expect((await a.send('POST', '/reminders/state', { key, action: 'dismiss' }, k)).replay).toBe(true);
    const after = await a.get('/reminders?from=2027-05-04T14:45:00Z&to=2027-05-04T14:55:00Z');
    expect(after.body.some((r: any) => r.eventId === ev.body.id)).toBe(false);

    const dayBefore = await a.get('/reminders?from=2027-05-03T14:59:00Z&to=2027-05-03T15:01:00Z');
    const dk = dayBefore.body.find((r: any) => r.eventId === ev.body.id).key;
    const snoozed = await a.send('POST', '/reminders/state', { key: dk, action: 'snooze', minutes: 10 });
    expect(snoozed.body.state).toBe('snoozed');
    const at = Date.parse(snoozed.body.snoozeUntil);
    const win = await a.get(`/reminders?from=${new Date(at - 60_000).toISOString()}&to=${new Date(at + 60_000).toISOString()}`);
    expect(win.body.find((r: any) => r.key === dk)).toMatchObject({ snoozed: true });
    expect((await a.send('POST', '/reminders/state', { key: dk, action: 'snooze', minutes: 7 })).status).toBe(400);
  });

  it('keeps reminders private to the workspace', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const ev = await a.send('POST', '/events', {
      id: uid(), title: 'Private', zone: 'UTC', startAt: '2027-06-01T10:00:00Z', endAt: '2027-06-01T11:00:00Z', reminders: [0],
    });
    const key = `${ev.body.id}|single|0`;
    expect((await b.send('POST', '/reminders/state', { key, action: 'dismiss' })).status).toBe(404);
    expect((await b.get('/reminders?from=2027-06-01T09:59:00Z&to=2027-06-01T10:01:00Z')).body).toEqual([]);
    expect((await b.get(`/events/${ev.body.id}`)).status).toBe(404);
    expect((await b.send('POST', `/events/${ev.body.id}/delete`, { revision: 1 })).status).toBe(404);
  });
});

describe('work sessions', () => {
  it('saves the time spent, and drops a timer an older page left running', async () => {
    const a = await client('tester-a');
    const p = await project(a, 'Day Shift');
    const log = (more: object) => a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Worked', ...more });
    await a.send('POST', `/projects/${p.id}/session`, { action: 'start' });
    expect((await log({ durationMin: 95 })).body.durationMin).toBe(95);
    expect((await a.get(`/projects/${p.id}`)).body.project.sessionStartedAt).toBeNull();
    await a.send('POST', `/projects/${p.id}/session`, { action: 'start' });
    expect((await log({ durationMin: null })).body.durationMin).toBeNull();
    for (const durationMin of [-1, 1441, 1.5, '20']) expect((await log({ durationMin })).status).toBe(400);
    expect((await log({ kind: 'entry', durationMin: 5 })).status).toBe(400);
  });

  it('still times a session for a page that has not updated yet', async () => {
    const a = await client('tester-a');
    const p = await project(a, 'Night Shift');
    const started = await a.send('POST', `/projects/${p.id}/session`, { action: 'start' });
    expect(started.body.sessionStartedAt).not.toBeNull();
    expect((await a.get(`/projects/${p.id}`)).body.project.sessionStartedAt).toBe(started.body.sessionStartedAt);
    const entry = await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Drafted chapter one', nextAction: 'Edit chapter one' });
    expect(entry.status).toBe(201);
    expect(entry.body.durationMin).toBe(0);
    const detail = await a.get(`/projects/${p.id}`);
    expect(detail.body.project).toMatchObject({ sessionStartedAt: null, nextAction: 'Edit chapter one' });
    // A session with no timer has no duration.
    const untimed = await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Notes only' });
    expect(untimed.body.durationMin).toBeNull();
  });
});

describe('calendar file import', () => {
  it('imports once, skips existing records and keeps unknown projects out', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const bProject = await project(b, 'Not yours');
    const seriesId = uid();
    const batch = {
      events: [
        { id: seriesId, icsUid: 'abc@example.com', title: 'Team sync', kind: 'meeting', zone: NY, startAt: '2027-01-05T14:00:00.000Z', endAt: '2027-01-05T14:30:00.000Z',
          recurrence: 'FREQ=WEEKLY;COUNT=4', exdates: ['2027-01-12'], reminders: [15], projectId: bProject.id },
        { id: uid(), icsUid: 'abc@example.com', title: 'Team sync (moved)', kind: 'meeting', zone: NY, startAt: '2027-01-20T15:00:00.000Z', endAt: '2027-01-20T15:30:00.000Z',
          seriesId, originalDate: '2027-01-19' },
        { id: uid(), icsUid: 'orphan@example.com', title: 'Orphan', zone: NY, startAt: '2027-01-20T15:00:00.000Z', endAt: '2027-01-20T15:30:00.000Z',
          seriesId: uid(), originalDate: '2027-01-19' },
      ],
      tasks: [{ id: uid(), title: 'File taxes', dueDate: '2027-04-15', priority: 'high' }],
    };
    const first = await a.send('POST', '/calendar/import/commit', batch);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ createdEvents: 2, createdTasks: 1, skipped: 1, projectsCleared: 1 });
    const check = await a.send('POST', '/calendar/import/check', { eventIds: batch.events.map((e) => e.id), taskIds: batch.tasks.map((t) => t.id) });
    expect(check.body.events.map((e: any) => e.id).sort()).toEqual([batch.events[0]!.id, batch.events[1]!.id].sort());
    expect(check.body.events.find((e: any) => e.id === seriesId)).toMatchObject({ icsUid: 'abc@example.com', projectId: null, exdates: ['2027-01-12'] });
    const second = await a.send('POST', '/calendar/import/commit', batch);
    expect(second.body).toMatchObject({ createdEvents: 0, createdTasks: 0, skipped: 4 });
    const cal = await a.get('/calendar?from=2027-01-01&to=2027-01-31');
    expect(cal.body.events.filter((e: any) => e.icsUid === 'abc@example.com').map((e: any) => e.occurrenceDate)).toEqual(['2027-01-05', '2027-01-19', '2027-01-26']);
    const exported = await a.get('/calendar/export');
    expect(exported.body.events.some((e: any) => e.id === seriesId)).toBe(true);
    expect(exported.body.tasks.some((t: any) => t.title === 'File taxes')).toBe(true);
    // Workspaces stay separate: B's export has none of A's calendar.
    expect((await b.get('/calendar/export')).body.events.some((e: any) => e.id === seriesId)).toBe(false);
  });

  it('rejects invalid records before writing anything', async () => {
    const a = await client('tester-a');
    const good = { id: uid(), title: 'Fine', zone: 'UTC', startAt: '2027-02-01T10:00:00Z', endAt: '2027-02-01T11:00:00Z' };
    const bad = await a.send('POST', '/calendar/import/commit', { events: [good, { ...good, id: uid(), zone: 'Mars/Olympus' }] });
    expect(bad.status).toBe(400);
    expect((await a.send('POST', '/calendar/import/check', { eventIds: [good.id], taskIds: [] })).body.events).toEqual([]);
  });
});
