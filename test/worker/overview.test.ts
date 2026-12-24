// Steps, where things stand, AI sessions, task types, questions and who decided.
import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';
import { MAX_FULL_NOTE_LENGTH, type Project, type ProjectDetail, type Question, type SearchResult } from '../../shared/types';

async function setup(nextAction?: string) {
  const a = await client('tester-a');
  const p = (await a.send('POST', '/projects', { id: uid(), name: `Overview ${uid().slice(0, 6)}`, type: 'General', nextAction })).body as Project;
  const detail = async () => (await a.get(`/projects/${p.id}`)).body as ProjectDetail;
  const patch = async (body: Record<string, unknown>) => a.send('PATCH', `/projects/${p.id}`, { revision: (await detail()).project.revision, ...body });
  const end = (body: Record<string, unknown>) => a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', ...body });
  const ask = async (question: string, askedBy?: string) => (await a.send('POST', `/projects/${p.id}/questions`, { id: uid(), question, askedBy })).body as Question;
  const search = async (q: string) => (await a.get(`/search?q=${encodeURIComponent(q)}`)).body as SearchResult[];
  return { a, p, detail, patch, end, ask, search };
}

describe('next action and steps', () => {
  it('saves one line with steps, and leaves older text alone until it is edited', async () => {
    const { detail, patch } = await setup('Old action\nold step');
    await patch({ lastAction: 'Something else' });
    expect((await detail()).project).toMatchObject({ nextAction: 'Old action\nold step', nextSteps: null });
    expect((await patch({ nextAction: 'New\naction', nextSteps: 'One\nTwo' })).body).toMatchObject({ nextAction: 'New action', nextSteps: 'One\nTwo' });
    // A device that has not updated sends only the action.
    expect((await patch({ nextAction: 'New action', lastAction: 'x' })).body.nextSteps).toBe('One\nTwo');
    expect((await patch({ nextAction: 'Another' })).body).toMatchObject({ nextAction: 'Another', nextSteps: null });
    expect((await patch({ nextAction: '', nextSteps: 'alone' })).status).toBe(400);
    expect((await patch({ nextAction: '', nextSteps: '' })).body).toMatchObject({ nextAction: null, nextSteps: null });
  });

  it('takes both from a session, keeps them as one text in the journal, and clears both when finished', async () => {
    const { detail, end } = await setup('Start');
    const r = await end({ body: 'Did it', nextAction: 'Ship', nextSteps: 'Build\nTag' });
    expect(r.body.nextAction).toBe('Ship\nBuild\nTag');
    expect((await detail()).project).toMatchObject({ nextAction: 'Ship', nextSteps: 'Build\nTag' });
    await end({ body: 'From an older app', nextAction: 'Ship' });
    expect((await detail()).project.nextSteps).toBe('Build\nTag');
    await end({ body: 'No plan sent' });
    expect((await detail()).project).toMatchObject({ nextAction: 'Ship', nextSteps: 'Build\nTag' });
    await end({ body: 'Done', nextAction: '', nextSteps: '', finishedNextAction: 'Ship' });
    expect((await detail()).project).toMatchObject({ nextAction: null, nextSteps: null });
    // Older text sent back as it was saved is not split.
    await end({ body: 'Legacy', nextAction: 'A\nB', nextSteps: null });
    expect((await detail()).project).toMatchObject({ nextAction: 'A\nB', nextSteps: null });
  });
});

describe('where things stand', () => {
  it('replaces all three parts together, needs a date, and clears when empty', async () => {
    const { detail, patch, search } = await setup();
    const date = '2026-12-20';
    await patch({ standing: { works: 'Zeppelin import', halfDone: 'Search', broken: '', date, by: 'Claude Code' } });
    expect((await detail()).project.standing).toEqual({ works: 'Zeppelin import', halfDone: 'Search', broken: null, date, by: 'Claude Code' });
    expect((await search('Zeppelin')).find((r) => r.type === 'project')?.snippet).toContain('Works: Zeppelin');
    await patch({ standing: { broken: 'Printing', date } });
    expect((await detail()).project.standing).toEqual({ works: null, halfDone: null, broken: 'Printing', date, by: null });
    expect((await patch({ standing: { works: 'x' } })).status).toBe(400);
    expect((await patch({ standing: { works: 'x', date: '2999-01-01' } })).status).toBe(400);
    expect((await patch({ name: 'Renamed' })).body.standing.broken).toBe('Printing');
    expect((await patch({ standing: { date } })).body.standing).toBeNull();
  });
});

describe('AI sessions', () => {
  it('keeps the full note word for word, outside lists, and finds text in it', async () => {
    const { a, detail, end, search } = await setup();
    const fullNote = `  # Note\r\n\r\n${'filler '.repeat(3000)}\r\nThe quokka clause.\r\n`;
    const r = await end({ body: 'Summary', aiName: 'Claude Code', commit: 'abc1234', fullNote });
    expect(r.body).toMatchObject({ aiName: 'Claude Code', commit: 'abc1234', hasFullNote: true });
    const d = await detail();
    expect(d.lastSession).toMatchObject({ aiName: 'Claude Code', hasFullNote: true });
    expect(JSON.stringify(d)).not.toContain('quokka');
    expect((await a.get(`/journal/${r.body.id}/note`)).body.note).toBe(fullNote);
    const hit = (await search('QUOKKA')).find((x) => x.id === r.body.id)!;
    expect(hit.snippet).toContain('quokka clause');
    expect(hit.title).toBe('Session summary, Claude Code');
    // Editing the entry leaves the note as it is.
    const e = await a.send('PATCH', `/journal/${r.body.id}`, { body: 'Edited', aiName: 'Codex', revision: 1 });
    expect(e.body).toMatchObject({ body: 'Edited', aiName: 'Codex', commit: 'abc1234', hasFullNote: true });
    expect((await (await client('tester-b')).get(`/journal/${r.body.id}/note`)).status).toBe(404);
  });

  it('refuses a note that is too long instead of cutting it, and takes the longest one', async () => {
    const { a, end, detail } = await setup();
    const long = await end({ body: 'x', fullNote: 'a'.repeat(MAX_FULL_NOTE_LENGTH + 1) });
    expect(long.status).toBe(400);
    expect(long.body.error.message).toContain('200,001');
    expect((await detail()).journal).toEqual([]);
    const full = '漢'.repeat(MAX_FULL_NOTE_LENGTH);
    const ok = await end({ body: 'x', fullNote: full });
    expect(ok.status).toBe(201);
    expect((await a.get(`/journal/${ok.body.id}/note`)).body.note).toBe(full);
    expect((await a.get('/export')).body.journal.find((j: { id: string }) => j.id === ok.body.id).fullNote).toBe(full);
  });
});

describe('tasks and decisions', () => {
  it('gives a task a type and details', async () => {
    const { a, p, detail, search } = await setup();
    const t = (await a.send('POST', '/tasks', { id: uid(), title: 'Try it', type: 'test', details: 'On the axolotl', projectId: p.id })).body;
    expect(t).toMatchObject({ type: 'test', details: 'On the axolotl' });
    expect((await a.send('POST', '/tasks', { id: uid(), title: 'Plain', projectId: p.id })).body).toMatchObject({ type: 'todo', details: '' });
    expect((await search('axolotl'))[0]).toMatchObject({ type: 'task', id: t.id });
    const done = await a.send('PATCH', `/tasks/${t.id}`, { completed: true, revision: t.revision });
    expect(done.body).toMatchObject({ type: 'test', details: 'On the axolotl' });
    await a.send('PATCH', `/tasks/${t.id}`, { type: 'todo', details: '', revision: done.body.revision });
    expect((await detail()).tasks.find((x) => x.id === t.id)).toMatchObject({ type: 'todo', details: '' });
    expect((await a.send('POST', '/tasks', { id: uid(), title: 'Bad', type: 'chore' })).status).toBe(400);
  });

  it('records who made a decision, and keeps it when the decision is approved', async () => {
    const { a, p } = await setup();
    const d = (await a.send('POST', '/items', { id: uid(), kind: 'decision', title: 'Use tabs', projectId: p.id, decidedBy: 'Claude Code' })).body;
    expect(d).toMatchObject({ approval: 'proposed', decidedBy: 'Claude Code' });
    const ok = await a.send('PATCH', `/items/${d.id}`, { approval: 'approved', revision: d.revision });
    expect(ok.body).toMatchObject({ approval: 'approved', decidedBy: 'Claude Code' });
  });
});

describe('questions', () => {
  it('answers, saves a decision in the same step, dismisses and reopens', async () => {
    const { a, p, detail, ask, search } = await setup();
    const q = await ask('Tabs or spaces?', 'Claude Code');
    const other = await ask('Dark mode?');
    expect(q).toMatchObject({ status: 'open', askedBy: 'Claude Code', revision: 1 });
    expect((await detail()).project.openQuestions).toBe(2);
    expect((await a.send('PATCH', `/questions/${q.id}`, { status: 'answered', revision: 1 })).status).toBe(400);

    const decision = { id: uid(), title: 'Tabs', decidedBy: 'Robin' };
    const r = await a.send('PATCH', `/questions/${q.id}`, { status: 'answered', answer: 'Tabs, always', decision, revision: 1 });
    expect(r.body).toMatchObject({ status: 'answered', answer: 'Tabs, always' });
    expect(r.body.answeredAt).toBeTruthy();
    let d = await detail();
    expect(d.items.find((i) => i.id === decision.id)).toMatchObject({ kind: 'decision', title: 'Tabs', body: 'Tabs, always', approval: 'approved', decidedBy: 'Robin' });
    expect(d.questions.map((x) => x.id)).toEqual([other.id, q.id]);
    expect(d.project.openQuestions).toBe(1);

    // A stale answer changes nothing, and saves no decision.
    const stale = { id: uid(), title: 'Spaces' };
    expect((await a.send('PATCH', `/questions/${q.id}`, { status: 'answered', answer: 'Spaces', decision: stale, revision: 1 })).status).toBe(409);
    d = await detail();
    expect(d.items.some((i) => i.id === stale.id)).toBe(false);

    await a.send('PATCH', `/questions/${other.id}`, { status: 'dismissed', revision: 1 });
    expect((await a.send('PATCH', `/questions/${q.id}`, { status: 'open', revision: 2 })).body).toMatchObject({ status: 'open', answer: 'Tabs, always', answeredAt: null });
    expect((await search('Tabs or'))[0]).toMatchObject({ type: 'question', id: q.id, projectId: p.id });
    expect((await (await client('tester-b')).send('PATCH', `/questions/${q.id}`, { status: 'dismissed', revision: 3 })).status).toBe(404);
  });

  it('goes to the trash and back, alone or with its project, and is reported to other devices', async () => {
    const { a, p, detail, ask } = await setup();
    const cursor = (await a.get('/sync')).body.cursor;
    const q = await ask('Trash me?');
    const kept = await ask('Keep me?');
    expect((await a.send('POST', `/questions/${q.id}/trash`, {})).status).toBe(200);
    expect((await detail()).questions.map((x) => x.id)).toEqual([kept.id]);
    const ops = (await a.get(`/sync?after=${cursor}`)).body.changes.filter((c: { id: string }) => c.id === q.id).map((c: { entity: string; op: string }) => `${c.entity}:${c.op}`);
    expect([ops[0], ops.at(-1)]).toEqual(['question:upsert', 'question:delete']);
    const list = async () => (await a.get('/trash')).body as { id: string; entity: string; entityId: string; title: string }[];
    const entry = (await list()).find((e) => e.entityId === q.id)!;
    expect(entry).toMatchObject({ entity: 'question', title: 'Trash me?' });
    expect((await a.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(200);
    expect((await detail()).questions).toHaveLength(2);

    await a.send('POST', `/projects/${p.id}/trash`, {});
    let whole = (await list()).find((e) => e.entityId === p.id)!;
    await a.send('POST', `/trash/${whole.id}/restore`, {});
    expect((await detail()).questions).toHaveLength(2);
    await a.send('POST', `/projects/${p.id}/trash`, {});
    whole = (await list()).find((e) => e.entityId === p.id)!;
    const purge = await a.send('POST', `/trash/${whole.id}/purge`, {});
    expect(purge.status, JSON.stringify(purge.body)).toBeLessThan(300);
    expect((await a.get('/export')).body.questions.some((x: Question) => x.projectId === p.id)).toBe(false);
  });
});
