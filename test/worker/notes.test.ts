// Adding an AI note: all or nothing, never over newer work, never twice, and Undo.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';
import { addDays } from '../../shared/dates';
import type { NoteCheck, NoteSaved, Project, ProjectDetail } from '../../shared/types';

const today = new Date().toISOString().slice(0, 10);
const day = (n: number) => addDays(today, n);
type Body = Record<string, unknown>;

async function setup() {
  const a = await client('tester-a');
  const p = (await a.send('POST', '/projects', { id: uid(), name: `Noted ${uid().slice(0, 6)}`, type: 'General', nextAction: 'Old action\nold step' })).body as Project;
  const detail = async () => (await a.get(`/projects/${p.id}`)).body as ProjectDetail;
  const standing = { works: 'Old works', halfDone: null, broken: 'Old bug', date: day(-9), by: 'Robin' };
  await a.send('PATCH', `/projects/${p.id}`, { standing, lastAction: 'Old last', revision: p.revision });
  const check = async (note: string, more: Body = {}) => (await a.send('POST', `/projects/${p.id}/notes/check`, { note, ...more })).body as NoteCheck;
  const add = async (note: string, more: Body = {}) =>
    a.send('POST', `/projects/${p.id}/notes`, { id: uid(), kind: 'session', note, body: '', workDate: day(-1), version: (await check(note)).version, ...more });
  const undo = (s: NoteSaved) => a.send('POST', `/projects/${p.id}/notes/undo`, { ...s });
  return { a, p, detail, check, add, undo, standing };
}
/** What Undo must bring back: everything but revisions and times. */
const shape = (d: ProjectDetail) => ({
  project: [d.project.lastAction, d.project.nextAction, d.project.nextSteps, d.project.standing, d.project.sessionStartedAt, d.project.openQuestions],
  tasks: d.tasks.map((t) => [t.id, t.title, t.completedAt]), items: d.items.map((i) => i.id), questions: d.questions.map((q) => q.id), journal: d.journal.map((j) => j.id),
});

describe('adding an AI note', () => {
  it('saves everything in one step, leaves the timer running, and undoes all of it', async () => {
    const { a, p, detail, add, undo } = await setup();
    const task = (await a.send('POST', '/tasks', { id: uid(), title: 'Fix the bug', projectId: p.id })).body;
    await a.send('POST', `/projects/${p.id}/session`, { action: 'start' });
    const before = await detail();
    const note = `# Full\r\n\r\nnote ${uid()}`;
    const r = await add(note, {
      body: 'Did things', aiName: 'Claude Code', commit: 'abc1234', lastAction: 'It stands well', nextAction: 'New action', nextSteps: 'One\nTwo', journalNext: 'New action\nOne\nTwo', durationMin: 30,
      standing: { works: 'New works', date: day(-1), by: 'Claude Code' },
      tasks: [{ id: uid(), title: 'Test it', type: 'test', details: 'On A4' }, { id: uid(), title: 'Write it' }],
      questions: [{ id: uid(), question: 'Which one?', askedBy: 'Claude Code' }],
      decisions: [{ id: uid(), title: 'Mine', approval: 'approved', decidedBy: 'Robin' }, { id: uid(), title: 'Its', decidedBy: 'Claude Code' }],
      ideas: [{ id: uid(), title: 'An idea', body: 'More' }], finished: [{ id: task.id }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const d = await detail();
    expect(d.project).toMatchObject({ lastAction: 'It stands well', nextAction: 'New action', nextSteps: 'One\nTwo', openQuestions: 1, sessionStartedAt: before.project.sessionStartedAt,
      standing: { works: 'New works', halfDone: null, broken: null, date: day(-1), by: 'Claude Code' } });
    expect(d.project.sessionStartedAt).not.toBeNull();
    expect(d.lastSession).toMatchObject({ body: 'Did things', aiName: 'Claude Code', commit: 'abc1234', hasFullNote: true, durationMin: 30, workDate: day(-1) });
    expect((await a.get(`/journal/${d.lastSession!.id}/note`)).body.note).toBe(note);
    expect(d.tasks.find((t) => t.id === task.id)!.completedAt).not.toBeNull();
    expect(d.tasks.find((t) => t.title === 'Test it')).toMatchObject({ type: 'test', details: 'On A4' });
    expect(d.items.filter((i) => i.kind === 'decision').map((i) => [i.title, i.approval, i.decidedBy]).sort()).toEqual([['Its', 'proposed', 'Claude Code'], ['Mine', 'approved', 'Robin']]);

    expect((await undo(r.body)).status).toBe(200);
    expect(shape(await detail())).toEqual(shape(before));
    // Undone once; a second Undo changes nothing, and the note can be added again.
    expect((await undo(r.body)).status).toBe(409);
    expect((await add(note)).status).toBe(201);
  });

  it('adds an older note to the journal without touching the project', async () => {
    const { a, p, detail, add, undo, standing } = await setup();
    await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Newer', workDate: day(-1) });
    const before = await detail();
    const r = await add(`older ${uid()}`, { workDate: day(-5), body: 'Older', nextAction: 'Stale', lastAction: 'Stale', standing: { works: 'Stale', date: day(-5) } });
    expect(r.body.projectRevision).toBeNull();
    const d = await detail();
    expect(d.project).toMatchObject({ nextAction: 'Old action\nold step', lastAction: 'Newer', standing, revision: before.project.revision });
    expect(d.journal.map((j) => j.body)).toEqual(['Newer', 'Older']);
    expect((await undo(r.body)).status).toBe(200);
    expect(shape(await detail())).toEqual(shape(before));
  });

  it('recognizes a note it already has, whatever the line endings, in any project', async () => {
    const { a, p, check, add } = await setup();
    const note = `line one ${uid()}\nline two`;
    const first = await add(note, { body: 'Summary text' });
    const windows = `\n${note.replace(/\n/g, '\r\n')}\r\n`;
    expect((await check(windows)).duplicate).toMatchObject({ entryId: first.body.entryId, projectId: p.id, projectName: p.name });
    const again = await add(windows);
    expect([again.status, again.body.error.code]).toEqual([409, 'duplicate_note']);
    const other = (await a.send('POST', '/projects', { id: uid(), name: 'Other', type: 'General' })).body;
    expect((await a.send('POST', `/projects/${other.id}/notes/check`, { note })).body.duplicate.projectId).toBe(p.id);
    // Only the summary block copied the second time: same day, same summary.
    expect((await check('shorter copy', { body: 'Summary text', workDate: day(-1) })).duplicate).not.toBeNull();
    expect((await check('shorter copy', { body: 'Summary text', workDate: day(-2) })).duplicate).toBeNull();
    // In the trash it no longer counts.
    await a.send('POST', `/journal/${first.body.entryId}/trash`, {});
    expect((await check(note)).duplicate).toBeNull();
  });

  it('saves nothing when anything in the project changed after the review opened', async () => {
    const { a, p, detail, check, add } = await setup();
    const changes: (() => Promise<unknown>)[] = [
      () => a.send('POST', '/tasks', { id: uid(), title: 'From elsewhere', projectId: p.id }),
      async () => { const t = (await detail()).tasks[0]!; return a.send('PATCH', `/tasks/${t.id}`, { completed: true, revision: t.revision }); },
      async () => { const t = (await detail()).tasks[0]!; return a.send('POST', `/items/${t.id}/trash`, {}); },
      () => a.send('POST', `/projects/${p.id}/questions`, { id: uid(), question: 'New?' }),
      () => a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: 'x' }),
      async () => a.send('PATCH', `/projects/${p.id}`, { nextAction: 'Newer', revision: (await detail()).project.revision }),
    ];
    for (const [n, change] of changes.entries()) {
      const note = `stale ${n} ${uid()}`;
      const { version } = await check(note);
      await change();
      const before = await detail();
      const r = await add(note, { version, nextAction: 'Overwrites', tasks: [{ id: uid(), title: 'No' }] });
      expect([n, r.status, r.body.error?.code]).toEqual([n, 409, 'conflict']);
      expect(shape(await detail())).toEqual(shape(before));
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM mutations WHERE operation = 'note.add' AND workspace_id = ? AND response_status <> 201").bind(a.ws).first('n')).toBe(0);
  });

  it('saves nothing at all when one part is refused', async () => {
    const { detail, add } = await setup();
    const before = shape(await detail());
    const taken = uid();
    expect((await add(`a ${uid()}`, { nextAction: 'X', ideas: [{ id: taken, title: 'One' }, { id: taken, title: 'Same ID' }] })).status).toBe(409);
    expect((await add(`b ${uid()}`, { tasks: [{ id: uid(), title: 'Fine' }, { id: uid(), title: 'x'.repeat(501) }] })).status).toBe(400);
    expect((await add(`c ${uid()}`, { finished: [{ id: uid() }] })).status).toBe(409);
    const long = await add('n'.repeat(200_001), { version: 'x' });
    expect(long.body.error.message).toContain('200,001');
    expect(shape(await detail())).toEqual(before);
  });

  it('refuses to undo once something it added has been used', async () => {
    const { a, p, detail, add, undo } = await setup();
    const used: ((s: NoteSaved) => Promise<unknown>)[] = [
      (s) => a.send('PATCH', `/tasks/${s.tasks[0]}`, { completed: true, revision: 1 }),
      (s) => a.send('POST', `/projects/${p.id}/pins`, { id: uid(), itemId: s.items[0] }),
      (s) => a.send('PATCH', `/questions/${s.questions[0]}`, { status: 'dismissed', revision: 1 }),
      async () => a.send('PATCH', `/projects/${p.id}`, { nextAction: 'Moved on', revision: (await detail()).project.revision }),
    ];
    for (const [n, use] of used.entries()) {
      const r = await add(`used ${n} ${uid()}`, { nextAction: `N${n}`, tasks: [{ id: uid(), title: `T${n}` }], ideas: [{ id: uid(), title: `I${n}` }], questions: [{ id: uid(), question: `Q${n}` }] });
      expect(r.status).toBe(201);
      await use(r.body);
      const before = shape(await detail());
      const u = await undo(r.body);
      expect([n, u.status, u.body.error.code]).toEqual([n, 409, 'changed_since']);
      expect(shape(await detail())).toEqual(before);
    }
  });

  it('keeps a note without a summary as a plain entry, long ones whole', async () => {
    const { a, detail, add } = await setup();
    const short = `Just text ${uid()}`;
    await add(short, { kind: 'entry', body: short });
    const long = `${uid()} ${'word '.repeat(5000)}`;
    const r = await add(long, { kind: 'entry', body: long.slice(0, 100) });
    const d = await detail();
    expect(d.journal.find((j) => j.body === short)).toMatchObject({ kind: 'entry', hasFullNote: false, workDate: null });
    expect(d.journal.find((j) => j.id === r.body.entryId)!.hasFullNote).toBe(true);
    expect((await a.get(`/journal/${r.body.entryId}/note`)).body.note).toBe(long);
    expect((await add(short, { kind: 'entry', body: short })).body.error.code).toBe('duplicate_note');
    expect(d.project.nextAction).toBe('Old action\nold step');
  });

  it('stays inside its workspace', async () => {
    const { p, check } = await setup();
    const { version } = await check('x');
    const b = await client('tester-b');
    expect((await b.send('POST', `/projects/${p.id}/notes/check`, { note: 'x' })).status).toBe(404);
    expect((await b.send('POST', `/projects/${p.id}/notes`, { id: uid(), note: 'x', workDate: today, version })).status).toBe(404);
  });
});
