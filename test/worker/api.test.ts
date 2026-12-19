import { describe, expect, it } from 'vitest';
import { client, key, rawCall, uid } from './helpers';

async function makeProject(c: Awaited<ReturnType<typeof client>>, name = 'Lantern Run') {
  const r = await c.send('POST', '/projects', { id: uid(), name, type: 'Tabletop', color: '#C59BFF' });
  expect(r.status).toBe(201);
  return r.body;
}

describe('identity and workspaces', () => {
  it('gives each test user a separate workspace', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    expect(a.ws).not.toBe(b.ws);
    const p = await makeProject(a, 'Only in A');
    expect((await b.get('/projects')).body.map((x: any) => x.id)).not.toContain(p.id);
  });

  it('refuses the local test identity on a non-loopback host', async () => {
    const r = await rawCall('tester-a', 'GET', '/api/session', undefined, undefined, 'https://studio.example.com');
    expect(r.status).toBe(401);
  });

  it('rejects unknown test users', async () => {
    const r = await rawCall('mallory', 'GET', '/api/session');
    expect(r.status).toBe(401);
  });
});

describe('cross-workspace access is denied', () => {
  it('cannot read or write another workspace, even with a guessed ID', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const project = await makeProject(a);

    // B addresses A's workspace directly.
    const read = await rawCall('tester-b', 'GET', `/api/w/${a.ws}/projects`);
    expect(read.status).toBe(404);
    const write = await rawCall('tester-b', 'POST', `/api/w/${a.ws}/items`, { id: uid(), title: 'intrusion' });
    expect(write.status).toBe(404);

    // B uses A's project ID inside B's own workspace.
    expect((await b.get(`/projects/${project.id}`)).status).toBe(404);
    const file = await b.send('POST', '/items', { id: uid(), title: 'x', projectId: project.id });
    expect(file.status).toBe(404);
    const task = await b.send('POST', '/tasks', { id: uid(), title: 'x', projectId: project.id });
    expect(task.status).toBe(404);

    // A's data is untouched.
    expect((await a.get(`/projects/${project.id}`)).body.items).toEqual([]);
  });

  it('cannot file B\'s idea into A\'s project by ID', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const project = await makeProject(a);
    const idea = await b.send('POST', '/items', { id: uid(), title: 'B idea' });
    const r = await a.send('POST', `/items/${idea.body.id}/file`, { projectId: project.id, revision: 1 });
    expect(r.status).toBe(404);
  });
});

describe('idempotent writes', () => {
  it('a retried capture with the same key saves exactly once', async () => {
    const a = await client('tester-a');
    const k = key();
    const body = { id: uid(), title: 'What if the guard takes a shortcut?' };
    const first = await a.send('POST', '/items', body, k);
    const second = await a.send('POST', '/items', body, k);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.replay).toBe(true);
    expect(second.body).toEqual(first.body);
    expect((await a.get('/inbox')).body.filter((i: any) => i.id === body.id)).toHaveLength(1);
  });

  it('rejects a reused key with a different body', async () => {
    const a = await client('tester-a');
    const k = key();
    await a.send('POST', '/items', { id: uid(), title: 'one' }, k);
    const r = await a.send('POST', '/items', { id: uid(), title: 'two' }, k);
    expect(r.status).toBe(422);
  });

  it('a new key with an existing ID does not create a duplicate', async () => {
    const a = await client('tester-a');
    const body = { id: uid(), title: 'dup' };
    await a.send('POST', '/items', body);
    const r = await a.send('POST', '/items', body);
    expect(r.status).toBe(409);
    expect((await a.get('/inbox')).body.filter((i: any) => i.id === body.id)).toHaveLength(1);
  });

  it('requires an idempotency key', async () => {
    const a = await client('tester-a');
    const r = await rawCall('tester-a', 'POST', `/api/w/${a.ws}/items`, { id: uid(), title: 'x' }, '');
    expect(r.status).toBe(400);
  });
});

describe('milestone 1 workflow', () => {
  it('captures to Inbox, files, pins and unpins without deleting', async () => {
    const a = await client('tester-a');
    const project = await makeProject(a);
    const idea = (await a.send('POST', '/items', { id: uid(), title: 'Neon claw machine level' })).body;
    expect(idea.projectId).toBeNull();

    // Cannot pin before filing.
    expect((await a.send('POST', `/projects/${project.id}/pins`, { id: uid(), itemId: idea.id })).status).toBe(400);

    const filed = await a.send('POST', `/items/${idea.id}/file`, { projectId: project.id, revision: idea.revision });
    expect(filed.status).toBe(200);
    expect((await a.get('/inbox')).body.map((i: any) => i.id)).not.toContain(idea.id);

    const pin = await a.send('POST', `/projects/${project.id}/pins`, { id: uid(), itemId: idea.id });
    expect(pin.status).toBe(201);
    let detail = (await a.get(`/projects/${project.id}`)).body;
    expect(detail.pins.map((p: any) => p.itemId)).toEqual([idea.id]);
    expect(detail.items.map((i: any) => i.id)).toContain(idea.id);

    expect((await a.send('DELETE', `/projects/${project.id}/pins/${pin.body.id}`)).status).toBe(200);
    detail = (await a.get(`/projects/${project.id}`)).body;
    expect(detail.pins).toEqual([]);
    expect(detail.items.map((i: any) => i.id)).toContain(idea.id); // the idea survives

    // Re-pin restores the same pin record.
    const again = await a.send('POST', `/projects/${project.id}/pins`, { id: uid(), itemId: idea.id });
    expect(again.body.id).toBe(pin.body.id);
  });

  it('stale revisions return a conflict with the current version', async () => {
    const a = await client('tester-a');
    const idea = (await a.send('POST', '/items', { id: uid(), title: 'stale' })).body;
    const p1 = await makeProject(a, 'One');
    const p2 = await makeProject(a, 'Two');
    expect((await a.send('POST', `/items/${idea.id}/file`, { projectId: p1.id, revision: 1 })).status).toBe(200);
    const stale = await a.send('POST', `/items/${idea.id}/file`, { projectId: p2.id, revision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.current.projectId).toBe(p1.id);
  });

  it('one task record drives Today, the project and the calendar', async () => {
    const a = await client('tester-a');
    const project = await makeProject(a);
    const task = (await a.send('POST', '/tasks', { id: uid(), title: 'Print prototype board', projectId: project.id, dueDate: '2026-12-15' })).body;

    const cal = (await a.get(`/calendar?from=2026-12-01&to=2026-12-31&project=${project.id}`)).body;
    expect(cal.tasks.map((t: any) => t.id)).toEqual([task.id]);

    // Complete from Agenda (calendar view) ...
    const done = await a.send('PATCH', `/tasks/${task.id}`, { completed: true, revision: task.revision });
    expect(done.status).toBe(200);
    expect(done.body.completedAt).not.toBeNull();

    // ... and every view reads the same completed record.
    const open = (await a.get('/tasks?status=open')).body;
    expect(open.map((t: any) => t.id)).not.toContain(task.id);
    const proj = (await a.get(`/projects/${project.id}`)).body;
    expect(proj.tasks[0].completedAt).toBe(done.body.completedAt);
    const cal2 = (await a.get(`/calendar?from=2026-12-15&to=2026-12-15&project=${project.id}`)).body;
    expect(cal2.tasks[0].completedAt).toBe(done.body.completedAt);
    expect(cal2.tasks).toHaveLength(1);

    // Rescheduling changes the task's due field; there is no separate event.
    const moved = await a.send('PATCH', `/tasks/${task.id}`, { dueDate: '2026-12-18', revision: done.body.revision });
    expect(moved.body.dueDate).toBe('2026-12-18');
    expect((await a.get(`/calendar?from=2026-12-15&to=2026-12-15&project=${project.id}`)).body.tasks).toEqual([]);
  });

  it('stores date-only due dates without time-zone shifts', async () => {
    const a = await client('tester-a');
    const t = (await a.send('POST', '/tasks', { id: uid(), title: 'Leap day check', dueDate: '2028-02-29' })).body;
    expect(t.dueDate).toBe('2028-02-29');
    expect((await a.send('POST', '/tasks', { id: uid(), title: 'bad', dueDate: '2027-02-29' })).status).toBe(400);
    const range = (await a.get('/calendar?from=2028-02-29&to=2028-02-29')).body;
    expect(range.tasks.map((x: any) => x.id)).toEqual([t.id]);
  });

  it('creates timed and all-day events with an exclusive end date', async () => {
    const a = await client('tester-a');
    const timed = await a.send('POST', '/events', {
      id: uid(), kind: 'work_session', title: 'Evening session', allDay: false,
      startAt: '2026-12-16T00:00:00.000Z', endAt: '2026-12-16T02:00:00.000Z', zone: 'America/New_York',
    });
    expect(timed.status).toBe(201);
    const allDay = await a.send('POST', '/events', {
      id: uid(), kind: 'appointment', title: 'Visit', allDay: true, startDate: '2026-12-20', endDate: '2026-12-22', zone: 'Europe/London',
    });
    expect(allDay.status).toBe(201);
    const bad = await a.send('POST', '/events', {
      id: uid(), title: 'Bad', allDay: true, startDate: '2026-12-20', endDate: '2026-12-20', zone: 'Europe/London',
    });
    expect(bad.status).toBe(400);
    const badZone = await a.send('POST', '/events', {
      id: uid(), title: 'Bad', allDay: true, startDate: '2026-12-20', endDate: '2026-12-21', zone: 'Mars/Base',
    });
    expect(badZone.status).toBe(400);

    expect((await a.get('/calendar?from=2026-12-21&to=2026-12-21')).body.events.map((e: any) => e.title)).toEqual(['Visit']);
    expect((await a.get('/calendar?from=2026-12-22&to=2026-12-22')).body.events).toEqual([]); // exclusive end
    expect((await a.get('/calendar?from=2026-12-15&to=2026-12-16')).body.events.map((e: any) => e.title)).toEqual(['Evening session']);
  });
});
