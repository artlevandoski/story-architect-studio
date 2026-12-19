import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';
import type { JournalEntry, Project, ProjectDetail, TrashEntry } from '../../shared/types';

async function setup() {
  const a = await client('tester-a');
  const p = (await a.send('POST', '/projects', { id: uid(), name: `Journal ${uid().slice(0, 6)}`, type: 'General', nextAction: 'Original next' })).body as Project;
  return { a, p };
}
const journalOf = async (a: Awaited<ReturnType<typeof client>>, projectId: string) =>
  ((await a.get(`/projects/${projectId}`)).body as ProjectDetail).journal;

describe('journal entries and sessions', () => {
  it('cancels a session started by mistake without writing to the journal', async () => {
    const { a, p } = await setup();
    await a.send('POST', `/projects/${p.id}/session`, { action: 'start' });
    expect(((await a.get(`/projects/${p.id}`)).body as ProjectDetail).project.sessionStartedAt).not.toBeNull();
    await a.send('POST', `/projects/${p.id}/session`, { action: 'cancel' });
    const d = (await a.get(`/projects/${p.id}`)).body as ProjectDetail;
    expect(d.project.sessionStartedAt).toBeNull();
    expect(d.journal).toHaveLength(0);
  });

  it('edits a session summary and its length, leaving the project next action alone', async () => {
    const { a, p } = await setup();
    const j = (await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'fake message', nextAction: 'Original next' })).body as JournalEntry;
    const r = await a.send('PATCH', `/journal/${j.id}`, { body: 'Real work', nextAction: 'Changed next', durationMin: 45, revision: j.revision });
    expect(r.status).toBe(200);
    const [saved] = await journalOf(a, p.id);
    expect(saved).toMatchObject({ body: 'Real work', nextAction: 'Changed next', durationMin: 45, revision: j.revision + 1 });
    expect(((await a.get(`/projects/${p.id}`)).body as ProjectDetail).project.nextAction).toBe('Original next');

    // A stale revision is refused, and nothing changes.
    expect((await a.send('PATCH', `/journal/${j.id}`, { body: 'Late', revision: j.revision })).status).toBe(409);
    // Bad lengths and an empty session are refused.
    expect((await a.send('PATCH', `/journal/${j.id}`, { durationMin: 2000, revision: saved!.revision })).status).toBe(400);
    expect((await a.send('PATCH', `/journal/${j.id}`, { body: '', nextAction: '', revision: saved!.revision })).status).toBe(400);
    // A free entry has no length.
    const e = (await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: 'Note' })).body as JournalEntry;
    expect((await a.send('PATCH', `/journal/${e.id}`, { durationMin: 5, revision: e.revision })).status).toBe(400);
    expect((await journalOf(a, p.id)).find((x) => x.id === j.id)!.body).toBe('Real work');
  });

  it('moves an entry to the trash, restores it, and deletes it forever', async () => {
    const { a, p } = await setup();
    const j = (await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Oops\nsecond line', nextAction: 'x' })).body as JournalEntry;
    expect((await a.send('POST', `/journal/${j.id}/trash`, {})).status).toBe(200);
    expect(await journalOf(a, p.id)).toHaveLength(0);
    const entry = ((await a.get('/trash')).body as TrashEntry[]).find((t) => t.entityId === j.id)!;
    expect(entry).toMatchObject({ entity: 'journal', kind: 'session', title: 'Session summary: Oops', projectId: p.id });

    // Another person cannot see or touch it.
    const b = await client('tester-b');
    expect((await b.send('POST', `/journal/${j.id}/trash`, {})).status).toBe(404);

    expect((await a.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(200);
    expect((await journalOf(a, p.id)).map((x) => x.id)).toEqual([j.id]);

    await a.send('POST', `/journal/${j.id}/trash`, {});
    const again = ((await a.get('/trash')).body as TrashEntry[]).find((t) => t.entityId === j.id)!;
    expect((await a.send('POST', `/trash/${again.id}/purge`, {})).status).toBe(200);
    expect(((await a.get('/trash')).body as TrashEntry[]).some((t) => t.entityId === j.id)).toBe(false);
    expect((await a.send('PATCH', `/journal/${j.id}`, { body: 'Back?', revision: 1 })).status).toBe(404);
  });
});

describe('implemented ideas', () => {
  it('writes a journal entry with the idea and moves the idea to the trash in one step', async () => {
    const { a, p } = await setup();
    const idea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Coin door sound', body: 'Clunky drop and a chime.', projectId: p.id })).body;
    const journalId = uid();
    const r = await a.send('POST', `/items/${idea.id}/implement`, { journalId, revision: idea.revision });
    expect(r.status).toBe(200);
    expect(r.body.journal).toMatchObject({ id: journalId, kind: 'entry', body: 'Implemented: Coin door sound\n\nClunky drop and a chime.' });

    const d = (await a.get(`/projects/${p.id}`)).body as ProjectDetail;
    expect(d.items.some((i) => i.id === idea.id)).toBe(false);
    expect(d.journal.map((j) => j.id)).toEqual([journalId]);
    const entry = ((await a.get('/trash')).body as TrashEntry[]).find((t) => t.entityId === idea.id)!;
    expect(entry).toMatchObject({ entity: 'item', kind: 'idea', title: 'Coin door sound' });

    // A retry with the same request changes nothing more.
    expect((await a.send('POST', `/items/${idea.id}/implement`, { journalId, revision: idea.revision })).status).toBe(404);
    expect((await journalOf(a, p.id))).toHaveLength(1);

    // Restoring the idea brings it back; implementing it again makes a second entry.
    await a.send('POST', `/trash/${entry.id}/restore`, {});
    const restored = ((await a.get(`/projects/${p.id}`)).body as ProjectDetail).items.find((i) => i.id === idea.id)!;
    expect((await a.send('POST', `/items/${idea.id}/implement`, { journalId: uid(), revision: restored.revision })).status).toBe(200);
    expect(await journalOf(a, p.id)).toHaveLength(2);
  });

  it('refuses stale revisions, non-ideas and ideas still in the Inbox', async () => {
    const { a, p } = await setup();
    const idea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Old', projectId: p.id })).body;
    await a.send('PATCH', `/items/${idea.id}`, { title: 'Newer', revision: idea.revision });
    expect((await a.send('POST', `/items/${idea.id}/implement`, { revision: idea.revision })).status).toBe(409);
    const note = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'A note', projectId: p.id })).body;
    expect((await a.send('POST', `/items/${note.id}/implement`, {})).status).toBe(400);
    const loose = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Loose' })).body;
    expect((await a.send('POST', `/items/${loose.id}/implement`, {})).status).toBe(400);
    expect(await journalOf(a, p.id)).toHaveLength(0);
  });
});
