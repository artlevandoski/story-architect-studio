import { describe, expect, it } from 'vitest';
import { exports } from 'cloudflare:workers';
import { BASE, client, uid } from './helpers';
import { addDays } from '../../shared/dates';
import type { JournalEntry, Project, ProjectDetail, TrashEntry } from '../../shared/types';

const today = new Date().toISOString().slice(0, 10);
const day = (n: number) => addDays(today, n);

async function setup() {
  const a = await client('tester-a');
  const p = (await a.send('POST', '/projects', { id: uid(), name: `Dated ${uid().slice(0, 6)}`, type: 'General', nextAction: 'Start' })).body as Project;
  const end = async (body: Record<string, unknown>) => await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', ...body });
  const detail = async () => (await a.get(`/projects/${p.id}`)).body as ProjectDetail;
  const timer = (action: string) => a.send('POST', `/projects/${p.id}/session`, { action });
  return { a, p, end, detail, timer };
}

describe('work dates', () => {
  it('adds an older session to the journal only, and leaves a running timer alone', async () => {
    const { a, p, end, detail, timer } = await setup();
    await end({ body: 'Recent work', nextAction: 'Recent next', workDate: day(-1) });
    await timer('start');
    const before = (await detail()).project;
    const r = await end({ body: 'Old work', nextAction: 'Old next', workDate: day(-9), finishedNextAction: 'Recent next' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ workDate: day(-9), durationMin: null });
    const d = await detail();
    expect(d.project).toMatchObject({ lastAction: 'Recent work', nextAction: 'Recent next', revision: before.revision, sessionStartedAt: before.sessionStartedAt });
    expect(d.project.sessionStartedAt).not.toBeNull();
    expect(d.journal.map((j) => j.body)).toEqual(['Recent work', 'Old work']);
    expect(d.lastSession?.body).toBe('Recent work');
    const latest = ((await a.get('/journal/latest')).body as JournalEntry[]).filter((j) => j.projectId === p.id);
    expect(latest.map((j) => j.body)).toEqual(['Recent work']);

    // Work from before the timer started, but still the latest: updates the project, keeps the timer.
    await end({ body: 'Same day, later', workDate: day(-1), zone: 'UTC' });
    const e = await detail();
    expect(e.project).toMatchObject({ lastAction: 'Same day, later', nextAction: 'Recent next' });
    expect(e.project.sessionStartedAt).not.toBeNull();

    // Today's session ends it and takes its time.
    const now = await end({ body: 'Today', workDate: today, zone: 'UTC' });
    expect(now.body.durationMin).toBe(0);
    expect((await detail()).project).toMatchObject({ lastAction: 'Today', sessionStartedAt: null });
  });

  it('counts an undated session, such as one queued by an older app, as the day it was saved', async () => {
    const { end, detail } = await setup();
    const queued = await end({ body: 'Undated' });
    expect(queued.body.workDate).toBeNull();
    await end({ body: 'Yesterday', workDate: day(-1), zone: 'UTC' });
    const d = await detail();
    expect(d.lastSession?.body).toBe('Undated');
    expect(d.project.lastAction).toBe('Undated');
  });

  it("counts an undated session by the device's day, sent with each request", async () => {
    const { a, p, end } = await setup();
    await end({ body: 'Undated' });
    await end({ body: 'Dated today in UTC', workDate: today, zone: 'UTC' });
    // Somewhere on Earth it is always a different day than in UTC: +14 from 10:00 UTC, -12 before noon.
    const ahead = new Date().getUTCHours() >= 10;
    const read = async (path: string, zone: string) => (await (exports as any).default.fetch(new Request(`${BASE}/api/w/${a.ws}${path}`, {
      headers: { 'x-test-user': 'tester-a', 'x-time-zone': zone } }))).json();
    const zone = ahead ? 'Etc/GMT-14' : 'Etc/GMT+12';
    const expected = ahead ? 'Undated' : 'Dated today in UTC';
    expect((await read(`/projects/${p.id}`, zone)).lastSession.body).toBe(expected);
    expect((await read('/journal/latest', zone)).find((j: JournalEntry) => j.projectId === p.id).body).toBe(expected);
    expect((await read(`/projects/${p.id}`, 'UTC')).lastSession.body).toBe('Dated today in UTC');
  });

  it('keeps the last session in sight behind more than 50 later entries', async () => {
    const { a, p, end, detail } = await setup();
    await end({ body: 'The session', workDate: day(-3) });
    for (let i = 0; i < 51; i++) await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: `Thought ${i}` });
    const d = await detail();
    expect(d.journal).toHaveLength(50);
    expect(d.journal.some((j) => j.kind === 'session')).toBe(false);
    expect(d.lastSession?.body).toBe('The session');
  });

  it('clears a finished next action only when asked, and only if it is still that one', async () => {
    const { a, p, end, detail } = await setup();
    await end({ body: 'Blank keeps it', nextAction: '' });
    expect((await detail()).project.nextAction).toBe('Start');
    await end({ body: 'Done', nextAction: '', finishedNextAction: 'Start' });
    expect((await detail()).project.nextAction).toBeNull();
    const cur = (await detail()).project;
    await a.send('PATCH', `/projects/${p.id}`, { nextAction: 'Set on another device', revision: cur.revision });
    await end({ body: 'Sent late', nextAction: '', finishedNextAction: 'Start' });
    expect((await detail()).project.nextAction).toBe('Set on another device');
    await end({ body: 'Replaced', nextAction: 'New one', finishedNextAction: 'Set on another device' });
    expect((await detail()).project.nextAction).toBe('New one');
  });

  it('edits the work date and refuses bad ones', async () => {
    const { a, p, end, detail } = await setup();
    const one = (await end({ body: 'One', workDate: day(-2) })).body as JournalEntry;
    await end({ body: 'Two', workDate: day(-1) });
    const r = await a.send('PATCH', `/journal/${one.id}`, { workDate: today, revision: one.revision });
    expect(r.body.workDate).toBe(today);
    const d = await detail();
    expect(d.lastSession?.body).toBe('One');
    expect(d.project.lastAction).toBe('Two');
    // Other edits keep it.
    expect((await a.send('PATCH', `/journal/${one.id}`, { body: 'One again', revision: r.body.revision })).body.workDate).toBe(today);
    expect((await end({ body: 'x', workDate: day(5) })).status).toBe(400);
    expect((await end({ body: 'x', workDate: '2027-02-30' })).status).toBe(400);
    expect((await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: 'x', workDate: today })).status).toBe(400);
    expect((await end({ body: 'Odd zone', workDate: today, zone: 'Not/AZone' })).status).toBe(201);
  });

  it('survives the trash, export and import, and reads exports without it', async () => {
    const { a, end, detail } = await setup();
    const j = (await end({ body: 'Dated', workDate: day(-4) })).body as JournalEntry;
    await a.send('POST', `/journal/${j.id}/trash`, {});
    expect((await detail()).lastSession).toBeNull();
    const entry = ((await a.get('/trash')).body as TrashEntry[]).find((t) => t.entityId === j.id)!;
    await a.send('POST', `/trash/${entry.id}/restore`, {});
    expect((await detail()).lastSession?.workDate).toBe(day(-4));

    const data = (await a.get('/export')).body;
    const out = data.journal.find((x: JournalEntry) => x.id === j.id);
    expect(out.workDate).toBe(day(-4));
    const b = await client('tester-b');
    const project = (await b.send('POST', '/projects', { id: uid(), name: 'Import target', type: 'General' })).body as Project;
    const { workDate: _w, ...old } = out;
    const r = await b.send('POST', '/restore/commit', { kind: 'journal', records: [
      { ...out, id: uid(), projectId: project.id }, { ...old, id: uid(), projectId: project.id, body: 'From an old export' },
    ] });
    expect(r.status).toBe(200);
    const got = ((await b.get(`/projects/${project.id}`)).body as ProjectDetail).journal;
    expect(got.map((x) => [x.body, x.workDate])).toEqual([['From an old export', null], ['Dated', day(-4)]]);
  });
});
