import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { bytesCall, client, fakePng, sha256Hex, uid } from './helpers';

type C = Awaited<ReturnType<typeof client>>;

async function artwork(c: C, projectId: string, opts: { cover?: boolean; pin?: boolean } = {}) {
  const original = fakePng(200, 3);
  const thumb = fakePng(40, 103);
  const itemId = uid();
  const assetId = uid();
  const r = await c.send('POST', '/artwork', {
    id: itemId, assetId, projectId, title: 'Key art', caption: '', label: 'concept',
    contentType: 'image/png', bytes: original.byteLength, digest: await sha256Hex(original), width: 10, height: 10,
    thumbType: 'image/png', thumbBytes: thumb.byteLength, thumbDigest: await sha256Hex(thumb),
    cover: opts.cover === true, pinId: opts.pin ? uid() : undefined,
  });
  expect(r.status).toBe(201);
  const base = `/api/w/${c.ws}`;
  expect((await bytesCall('tester-a', 'PUT', base + r.body.upload.original, original)).status).toBe(200);
  expect((await bytesCall('tester-a', 'PUT', base + r.body.upload.thumb, thumb)).status).toBe(200);
  return { itemId, assetId };
}

/** A project with one of everything that belongs to it. */
async function stockedProject(c: C) {
  const p = (await c.send('POST', '/projects', { id: uid(), name: 'Trash test', type: 'Novel' })).body;
  const idea = (await c.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Lantern idea', projectId: p.id })).body;
  const task = (await c.send('POST', '/tasks', { id: uid(), title: 'Outline', projectId: p.id, dueDate: '2027-03-01' })).body;
  const art = await artwork(c, p.id, { cover: true, pin: true });
  const journal = (await c.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: 'Day one' })).body;
  const event = (await c.send('POST', '/events', {
    id: uid(), title: 'Launch', kind: 'release', zone: 'UTC', projectId: p.id, allDay: true, startDate: '2027-03-02', endDate: '2027-03-03',
  })).body;
  const block = (await c.send('POST', '/events', {
    id: uid(), title: 'Write', kind: 'work_session', zone: 'UTC', taskId: task.id,
    startAt: '2027-03-01T09:00:00.000Z', endAt: '2027-03-01T10:00:00.000Z',
  })).body;
  return { p, idea, task, art, journal, event, block };
}

async function trashList(c: C) {
  const r = await c.get('/trash');
  expect(r.status).toBe(200);
  return r.body as { id: string; entity: string; entityId: string; contents: number; purgeAfter: string; deletedAt: string }[];
}

describe('trash', () => {
  it('moves a project and everything in it to the trash, and restores it together', async () => {
    const a = await client('tester-a');
    const s = await stockedProject(a);
    // An item trashed on its own beforehand stays in the trash after the project comes back.
    const loose = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Old note', projectId: s.p.id })).body;
    expect((await a.send('POST', `/items/${loose.id}/trash`, {})).status).toBe(200);

    const r = await a.send('POST', `/projects/${s.p.id}/trash`, {});
    expect(r.status).toBe(200);
    expect((await a.get(`/projects/${s.p.id}`)).status).toBe(404);
    expect((await a.get('/tasks')).body.some((t: { id: string }) => t.id === s.task.id)).toBe(false);
    expect((await a.get(`/events/${s.event.id}`)).status).toBe(404);
    expect((await a.get(`/events/${s.block.id}`)).status).toBe(404);
    expect((await a.get(`/items/${s.idea.id}`)).status).toBe(404);
    expect((await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${s.art.assetId}/original`)).status).toBe(404);
    // Trashing again is a not-found, not a second entry.
    expect((await a.send('POST', `/projects/${s.p.id}/trash`, {})).status).toBe(404);

    const entries = await trashList(a);
    const entry = entries.find((e) => e.entityId === s.p.id)!;
    expect(entry.entity).toBe('project');
    expect(entry.contents).toBe(3); // idea, task and artwork; the note was trashed separately
    expect(Date.parse(entry.purgeAfter) - Date.parse(entry.deletedAt)).toBe(30 * 86_400_000);

    // The separately trashed note cannot come back while its project is in the trash.
    const looseEntry = entries.find((e) => e.entityId === loose.id)!;
    const blocked = await a.send('POST', `/trash/${looseEntry.id}/restore`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('project_in_trash');

    expect((await a.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(200);
    const detail = (await a.get(`/projects/${s.p.id}`)).body;
    expect(detail.project.coverAssetId).toBe(s.art.assetId);
    expect(detail.items.map((i: { id: string }) => i.id).sort()).toEqual([s.idea.id, s.task.id, s.art.itemId].sort());
    expect(detail.pins.map((p: { itemId: string }) => p.itemId)).toEqual([s.art.itemId]);
    expect(detail.journal.map((j: { id: string }) => j.id)).toEqual([s.journal.id]);
    expect((await a.get(`/events/${s.event.id}`)).status).toBe(200);
    expect((await a.get(`/events/${s.block.id}`)).status).toBe(200);
    expect((await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${s.art.assetId}/original`)).status).toBe(200);
    expect((await a.get(`/items/${loose.id}`)).status).toBe(404);
    // Restoring twice finds nothing.
    expect((await a.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(404);
    // Now the note can come back.
    expect((await a.send('POST', `/trash/${looseEntry.id}/restore`, {})).status).toBe(200);
    expect((await a.get(`/items/${loose.id}`)).status).toBe(200);
  });

  it('trashes and restores a single task, item or repeating event', async () => {
    const a = await client('tester-a');
    const task = (await a.send('POST', '/tasks', { id: uid(), title: 'Solo task', dueDate: '2027-04-01' })).body;
    expect((await a.send('POST', `/items/${task.id}/trash`, {})).status).toBe(200);
    expect((await a.get('/tasks')).body.some((t: { id: string }) => t.id === task.id)).toBe(false);

    const series = (await a.send('POST', '/events', {
      id: uid(), title: 'Standup', kind: 'meeting', zone: 'UTC', recurrence: 'FREQ=DAILY;COUNT=5',
      startAt: '2027-04-01T09:00:00.000Z', endAt: '2027-04-01T09:15:00.000Z',
    })).body;
    const edited = (await a.send('POST', `/events/${series.id}/override`, {
      id: uid(), date: '2027-04-02', revision: series.revision, title: 'Long standup',
      startAt: '2027-04-02T09:00:00.000Z', endAt: '2027-04-02T10:00:00.000Z',
    }));
    expect(edited.status).toBe(201);
    const fresh = (await a.get(`/events/${series.id}`)).body;
    expect((await a.send('POST', `/events/${series.id}/delete`, { revision: fresh.revision })).status).toBe(200);
    expect((await a.get(`/events/${edited.body.id}`)).status).toBe(404);

    const entries = await trashList(a);
    for (const id of [task.id, series.id]) {
      const e = entries.find((x) => x.entityId === id)!;
      expect((await a.send('POST', `/trash/${e.id}/restore`, {})).status).toBe(200);
    }
    expect((await a.get('/tasks')).body.some((t: { id: string }) => t.id === task.id)).toBe(true);
    expect((await a.get(`/events/${series.id}`)).status).toBe(200);
    expect((await a.get(`/events/${edited.body.id}`)).status).toBe(200);
  });

  it('deletes forever: rows and private artwork objects go, other records keep working', async () => {
    const a = await client('tester-a');
    const s = await stockedProject(a);
    // A task elsewhere made from the idea keeps working without its source.
    const inboxIdea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Source idea', projectId: s.p.id })).body;
    const elsewhere = (await a.send('POST', '/projects', { id: uid(), name: 'Other', type: 'Novel' })).body;
    const derived = (await a.send('POST', `/items/${inboxIdea.id}/task`, { id: uid() })).body;
    const moved = await a.send('POST', `/items/${derived.id}/file`, { projectId: elsewhere.id, revision: (await a.get(`/items/${derived.id}`)).body.revision });
    expect(moved.status).toBe(200);
    const keys = await env.DB.prepare('SELECT original_key, thumb_key FROM assets WHERE workspace_id = ? AND id = ?')
      .bind(a.ws, s.art.assetId).first<{ original_key: string; thumb_key: string }>();
    expect(await env.MEDIA.head(keys!.original_key)).not.toBeNull();

    await a.send('POST', `/projects/${s.p.id}/trash`, {});
    const entry = (await trashList(a)).find((e) => e.entityId === s.p.id)!;
    expect((await a.send('POST', `/trash/${entry.id}/purge`, {})).status).toBe(200);

    expect((await trashList(a)).some((e) => e.entityId === s.p.id)).toBe(false);
    for (const [table, col, id] of [['projects', 'id', s.p.id], ['items', 'project_id', s.p.id], ['events', 'id', s.event.id],
      ['events', 'id', s.block.id], ['journal_entries', 'project_id', s.p.id], ['assets', 'id', s.art.assetId], ['tasks', 'item_id', s.task.id]] as const) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ? AND ${col} = ?`).bind(a.ws, id).first<{ n: number }>();
      expect(row!.n, `${table} ${col}`).toBe(0);
    }
    expect(await env.MEDIA.head(keys!.original_key)).toBeNull();
    expect(await env.MEDIA.head(keys!.thumb_key)).toBeNull();
    const still = (await a.get('/tasks')).body.find((t: { id: string }) => t.id === derived.id);
    expect(still.sourceItemId).toBeNull();
    const fk = await env.DB.prepare('PRAGMA foreign_key_check').all();
    expect(fk.results).toEqual([]);
  });

  it('removes entries for good after 30 days', async () => {
    const a = await client('tester-a');
    const idea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Expiring' })).body;
    await a.send('POST', `/items/${idea.id}/trash`, {});
    await env.DB.prepare("UPDATE trash SET purge_after = '2000-01-01T00:00:00.000Z' WHERE workspace_id = ? AND entity_id = ?")
      .bind(a.ws, idea.id).run();
    expect((await trashList(a)).some((e) => e.entityId === idea.id)).toBe(false);
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM items WHERE workspace_id = ? AND id = ?').bind(a.ws, idea.id).first<{ n: number }>();
    expect(row!.n).toBe(0);
  });

  it('keeps each workspace’s trash private', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const idea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Private' })).body;
    expect((await b.send('POST', `/items/${idea.id}/trash`, {})).status).toBe(404);
    await a.send('POST', `/items/${idea.id}/trash`, {});
    const entry = (await trashList(a)).find((e) => e.entityId === idea.id)!;
    expect((await trashList(b)).some((e) => e.entityId === idea.id)).toBe(false);
    expect((await b.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(404);
    expect((await b.send('POST', `/trash/${entry.id}/purge`, {})).status).toBe(404);
    // B cannot use A's workspace at all.
    const cross = await b.send('POST', `/trash/${entry.id}/restore`, {});
    expect(cross.status).toBe(404);
  });
});
