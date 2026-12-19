// Changes saved offline by a client from before the trash existed (the M4 app)
// still arrive with their original requests. They must never bring trashed
// records back or land somewhere unexpected, and must say why they were refused.
import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';

describe('old offline queue after the trash upgrade', () => {
  it('refuses a queued edit to an item trashed elsewhere, and offers it as a conflict after a restore', async () => {
    const a = await client('tester-a');
    const note = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Queued', body: 'v1' })).body;
    // Another device moves it to the trash while this one is offline.
    expect((await a.send('POST', `/items/${note.id}/trash`, {})).status).toBe(200);
    const queued = { body: 'edited offline', revision: note.revision };
    const r = await a.send('PATCH', `/items/${note.id}`, queued);
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('in_trash');
    expect((await a.get(`/items/${note.id}`)).status).toBe(404);
    // After a restore the item has moved on, so the retry is a conflict the Sync
    // panel shows side by side; keeping the offline text then applies it.
    const entry = (await a.get('/trash')).body.find((e: { entityId: string }) => e.entityId === note.id);
    expect((await a.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(200);
    const retry = await a.send('PATCH', `/items/${note.id}`, queued);
    expect(retry.status).toBe(409);
    const keep = await a.send('PATCH', `/items/${note.id}`, { body: queued.body, revision: retry.body.error.current.revision });
    expect(keep.status).toBe(200);
    expect(keep.body.body).toBe('edited offline');
  });

  it('refuses a queued capture into a trashed project instead of creating an orphan', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Gone soon', type: 'Music' })).body;
    await a.send('POST', `/projects/${p.id}/trash`, {});
    const id = uid();
    const r = await a.send('POST', '/items', { id, kind: 'idea', title: 'Captured offline', projectId: p.id });
    expect(r.status).toBe(404);
    expect(r.body.error.message).toMatch(/project is in the trash/);
    expect((await a.get(`/items/${id}`)).status).toBe(404);
  });

  it('refuses a queued completion of a trashed task', async () => {
    const a = await client('tester-a');
    const t = (await a.send('POST', '/tasks', { id: uid(), title: 'Weekly', dueDate: '2027-01-04', recurrence: 'FREQ=WEEKLY' })).body;
    await a.send('POST', `/items/${t.id}/trash`, {});
    const r = await a.send('POST', `/tasks/${t.id}/occurrences`, { date: '2027-01-04', done: true });
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('in_trash');
  });
});
