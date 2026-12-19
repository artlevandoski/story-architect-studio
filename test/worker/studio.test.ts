import { describe, expect, it } from 'vitest';
import { bytesCall, client, fakePng, rawCall, sha256Hex, uid } from './helpers';
import { planPrototypeImport } from '../../shared/prototype';

type C = Awaited<ReturnType<typeof client>>;

async function project(c: C, extra: Record<string, unknown> = {}) {
  const r = await c.send('POST', '/projects', { id: uid(), name: 'Night Shift', type: 'Novel', ...extra });
  expect(r.status).toBe(201);
  return r.body;
}

async function uploadArtwork(c: C, user: 'tester-a' | 'tester-b', projectId: string | null, opts: { cover?: boolean; pin?: boolean; seed?: number } = {}) {
  const original = fakePng(200, opts.seed ?? 1);
  const thumb = fakePng(40, (opts.seed ?? 1) + 100);
  const itemId = uid();
  const assetId = uid();
  const created = await c.send('POST', '/artwork', {
    id: itemId, assetId, projectId, title: 'Cover concept', caption: 'Moonlit diner', label: 'concept',
    contentType: 'image/png', bytes: original.byteLength, digest: await sha256Hex(original), width: 800, height: 450,
    thumbType: 'image/png', thumbBytes: thumb.byteLength, thumbDigest: await sha256Hex(thumb),
    cover: opts.cover === true, pinId: opts.pin ? uid() : undefined,
  });
  expect(created.status).toBe(201);
  expect(created.body.asset.status).toBe('pending');
  const base = `/api/w/${c.ws}`;
  const o = await bytesCall(user, 'PUT', base + created.body.upload.original, original);
  expect(o.status).toBe(200);
  expect(o.json().status).toBe('pending');
  const t = await bytesCall(user, 'PUT', base + created.body.upload.thumb, thumb);
  expect(t.status).toBe(200);
  expect(t.json().status).toBe('ready');
  return { itemId, assetId, original, thumb };
}

describe('templates', () => {
  it('copies template defaults once into a new project', async () => {
    const a = await client('tester-a');
    const p = await project(a, { template: 'novel' });
    expect(p.templateKey).toBe('novel');
    expect(p.nextAction).toBe('Write the premise in two sentences');
    const d = (await a.get(`/projects/${p.id}`)).body;
    expect(d.items.filter((i: any) => i.kind === 'note').map((i: any) => i.title)).toEqual(['Story brief', 'Chapter outline']);
    expect(d.tasks.map((t: any) => t.title)).toEqual(['Outline act one', 'Write character sketches', 'Draft chapter one']);
    expect(d.pins.map((x: any) => x.item.title)).toEqual(['Story brief']);
    expect((await a.send('POST', '/projects', { id: uid(), name: 'x', template: 'nope' })).status).toBe(400);
  });
});

describe('notes, tags and revisions', () => {
  it('edits keep history and can be restored', async () => {
    const a = await client('tester-a');
    const p = await project(a);
    const note = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Diner scene', body: 'First draft', projectId: p.id, tags: ['Act One'] })).body;
    expect(note.tags).toEqual(['Act One']);
    const e1 = await a.send('PATCH', `/items/${note.id}`, { body: 'Second draft', tags: ['act one', '#Night'], revision: 1 });
    expect(e1.status).toBe(200);
    expect(e1.body.tags).toEqual(['act one', 'Night']);
    const stale = await a.send('PATCH', `/items/${note.id}`, { body: 'Lost edit', revision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.current.body).toBe('Second draft');

    const revs = (await a.get(`/items/${note.id}/revisions`)).body;
    expect(revs).toHaveLength(1);
    expect(revs[0].snapshot.body).toBe('First draft');
    const restored = await a.send('POST', `/items/${note.id}/restore`, { revisionId: revs[0].id, revision: 2 });
    expect(restored.status).toBe(200);
    const now = (await a.get(`/items/${note.id}`)).body;
    expect(now.body).toBe('First draft');
    expect(now.tags).toEqual(['Act One']);
    expect((await a.get(`/items/${note.id}/revisions`)).body).toHaveLength(2); // the restore is recorded too
  });

  it('validates decision states and artwork labels', async () => {
    const a = await client('tester-a');
    const p = await project(a);
    const d = (await a.send('POST', '/items', { id: uid(), kind: 'decision', title: 'Use first person', projectId: p.id })).body;
    expect(d.approval).toBe('proposed');
    expect((await a.send('PATCH', `/items/${d.id}`, { approval: 'concept', revision: 1 })).status).toBe(400);
    expect((await a.send('PATCH', `/items/${d.id}`, { approval: 'approved', revision: 1 })).body.approval).toBe('approved');
  });
});

describe('links', () => {
  it('accepts http(s) links, keeps the query string and detects the provider', async () => {
    const a = await client('tester-a');
    const url = 'https://www.dropbox.com/scl/fi/abc/board.pdf?rlkey=xyz&dl=0';
    const r = await a.send('POST', '/items', { id: uid(), kind: 'link', url, title: 'Board PDF' });
    expect(r.status).toBe(201);
    expect(r.body.link).toEqual({ url, host: 'www.dropbox.com', provider: 'Dropbox', private: false });
    const conv = await a.send('POST', '/items', { id: uid(), kind: 'link', url: 'https://claude.ai/chat/123', private: true });
    expect(conv.body.link.provider).toBe('Claude');
    expect(conv.body.title).toBe('Claude · claude.ai');
  });

  it('rejects unsafe schemes and embedded credentials', async () => {
    const a = await client('tester-a');
    for (const url of ['javascript:alert(1)', 'file:///C:/secret.txt', 'https://user:pw@example.com/x', 'ftp://example.com', 'not a url']) {
      expect((await a.send('POST', '/items', { id: uid(), kind: 'link', url })).status).toBe(400);
    }
  });
});

describe('tasks from ideas and editing', () => {
  it('converts an idea into a task with a backlink and moves tasks between projects', async () => {
    const a = await client('tester-a');
    const p1 = await project(a);
    const p2 = await project(a);
    const idea = (await a.send('POST', '/items', { id: uid(), title: 'Add a rain scene', projectId: p1.id })).body;
    const task = await a.send('POST', `/items/${idea.id}/task`, { id: uid(), dueDate: '2026-12-20' });
    expect(task.status).toBe(201);
    expect(task.body.sourceItemId).toBe(idea.id);
    expect(task.body.projectId).toBe(p1.id);
    expect((await a.get(`/items/${idea.id}`)).status).toBe(200); // the idea stays
    const moved = await a.send('PATCH', `/tasks/${task.body.id}`, { projectId: p2.id, title: 'Write the rain scene', revision: 1 });
    expect(moved.body.projectId).toBe(p2.id);
    const d2 = (await a.get(`/projects/${p2.id}`)).body;
    expect(d2.tasks.map((t: any) => t.title)).toEqual(['Write the rain scene']);
  });
});

describe('journal', () => {
  it('ends a session and updates the project next action atomically', async () => {
    const a = await client('tester-a');
    const p = await project(a);
    const r = await a.send('POST', `/projects/${p.id}/journal`, {
      id: uid(), kind: 'session', body: 'Drafted the diner scene', nextAction: 'Revise the ending', blockers: 'Unsure of the twist', refs: 'Outline v2',
    });
    expect(r.status).toBe(201);
    expect(r.body.authorName).toBe('Test Creator A');
    const d = (await a.get(`/projects/${p.id}`)).body;
    expect(d.project.nextAction).toBe('Revise the ending');
    expect(d.journal[0].blockers).toBe('Unsure of the twist');
    const latest = (await a.get('/journal/latest')).body;
    expect(latest.find((j: any) => j.projectId === p.id).nextAction).toBe('Revise the ending');
    expect((await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: '' })).status).toBe(400);
  });
});

describe('search', () => {
  it('finds titles, notes and tags only inside the caller\'s workspace', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const p = await project(a, { name: 'Zephyr Lighthouse' });
    await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Keeper', body: 'The lamp burns 100% whale oil', projectId: p.id, tags: ['lore'] });
    const titles = async (c: C, q: string) => (await c.get(`/search?q=${encodeURIComponent(q)}`)).body.map((x: any) => x.title);
    expect(await titles(a, 'zephyr')).toContain('Zephyr Lighthouse');
    expect(await titles(a, 'whale')).toContain('Keeper');
    expect(await titles(a, '#lore')).toContain('Keeper');
    expect(await titles(a, '100%')).toContain('Keeper');
    expect(await titles(a, '%')).toEqual([]); // too short
    expect(await titles(b, 'whale')).toEqual([]);
    expect(await titles(b, 'zephyr')).toEqual([]);
  });
});

describe('pins', () => {
  it('reorders pins without dragging', async () => {
    const a = await client('tester-a');
    const p = await project(a);
    const ids: string[] = [];
    for (const title of ['one', 'two', 'three']) {
      const it = (await a.send('POST', '/items', { id: uid(), title, projectId: p.id })).body;
      ids.push((await a.send('POST', `/projects/${p.id}/pins`, { id: uid(), itemId: it.id })).body.id);
    }
    await a.send('POST', `/projects/${p.id}/pins/${ids[2]}/move`, { direction: 'earlier' });
    const order = (await a.get(`/projects/${p.id}`)).body.pins.map((x: any) => x.item.title);
    expect(order).toEqual(['one', 'three', 'two']);
  });
});

describe('artwork', () => {
  it('uploads, verifies, serves and keeps immutable versions', async () => {
    const a = await client('tester-a');
    const p = await project(a);
    const art = await uploadArtwork(a, 'tester-a', p.id, { cover: true, pin: true });
    const d = (await a.get(`/projects/${p.id}`)).body;
    expect(d.project.coverItemId).toBe(art.itemId);
    expect(d.project.coverAssetId).toBe(art.assetId);
    const item = d.items.find((i: any) => i.id === art.itemId);
    expect(item.asset.status).toBe('ready');
    expect(item.approval).toBe('concept');
    expect(d.pins.map((x: any) => x.itemId)).toContain(art.itemId);

    const got = await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${art.assetId}/original`);
    expect(got.status).toBe(200);
    expect(got.bytes).toEqual(art.original);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');

    // Replace with a new version; the cover follows the artwork item.
    const v2 = fakePng(300, 9), t2 = fakePng(50, 9);
    const ver = await a.send('POST', `/items/${art.itemId}/versions`, {
      assetId: uid(), contentType: 'image/png', bytes: v2.byteLength, digest: await sha256Hex(v2),
      thumbType: 'image/png', thumbBytes: t2.byteLength, thumbDigest: await sha256Hex(t2),
    });
    expect(ver.body.asset.version).toBe(2);
    await bytesCall('tester-a', 'PUT', `/api/w/${a.ws}${ver.body.upload.original}`, v2);
    await bytesCall('tester-a', 'PUT', `/api/w/${a.ws}${ver.body.upload.thumb}`, t2);
    let now = (await a.get(`/items/${art.itemId}`)).body;
    expect(now.asset.version).toBe(2);
    expect((await a.get(`/projects/${p.id}`)).body.project.coverAssetId).toBe(ver.body.asset.id);

    // Version 1 is still there and can be shown again.
    const versions = (await a.get(`/items/${art.itemId}/versions`)).body;
    expect(versions.map((v: any) => v.version)).toEqual([2, 1]);
    const back = await a.send('POST', `/items/${art.itemId}/show-version`, { assetId: art.assetId, revision: now.revision });
    expect(back.status).toBe(200);
    now = (await a.get(`/items/${art.itemId}`)).body;
    expect(now.asset.id).toBe(art.assetId);
    expect((await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${ver.body.asset.id}/original`)).bytes).toEqual(v2);
  });

  it('rejects damaged, mistyped or oversized uploads', async () => {
    const a = await client('tester-a');
    const original = fakePng(100), thumb = fakePng(20, 2);
    const c = await a.send('POST', '/artwork', {
      id: uid(), assetId: uid(), projectId: null, title: 'x', contentType: 'image/png', bytes: 100, digest: await sha256Hex(original),
      thumbType: 'image/png', thumbBytes: 20, thumbDigest: await sha256Hex(thumb),
    });
    const path = `/api/w/${a.ws}${c.body.upload.original}`;
    const damaged = original.slice(); damaged[50] = damaged[50]! ^ 0xff;
    expect((await bytesCall('tester-a', 'PUT', path, damaged)).status).toBe(400);
    const notPng = original.slice(); notPng[0] = 0x00;
    expect((await bytesCall('tester-a', 'PUT', path, notPng)).status).toBe(400);
    expect((await bytesCall('tester-a', 'PUT', path, fakePng(101))).status).toBe(400);
    // Pending assets are never served.
    expect((await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${c.body.asset.id}/original`)).status).toBe(404);
    expect((await a.send('POST', '/artwork', {
      id: uid(), assetId: uid(), title: 'x', contentType: 'image/svg+xml', bytes: 10, digest: 'a'.repeat(64),
      thumbType: 'image/png', thumbBytes: 10, thumbDigest: 'a'.repeat(64),
    })).status).toBe(400);
    expect((await a.send('POST', '/artwork', {
      id: uid(), assetId: uid(), title: 'x', contentType: 'image/png', bytes: 21 * 1024 * 1024, digest: 'a'.repeat(64),
      thumbType: 'image/png', thumbBytes: 10, thumbDigest: 'a'.repeat(64),
    })).status).toBe(400);
  });

  it('never serves or accepts media across workspaces', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const art = await uploadArtwork(a, 'tester-a', null, { seed: 4 });
    expect((await bytesCall('tester-b', 'GET', `/api/w/${a.ws}/assets/${art.assetId}/original`)).status).toBe(404);
    expect((await bytesCall('tester-b', 'GET', `/api/w/${b.ws}/assets/${art.assetId}/original`)).status).toBe(404);
    expect((await bytesCall('tester-b', 'PUT', `/api/w/${b.ws}/assets/${art.assetId}/original`, art.original)).status).toBe(404);
    expect((await rawCall('tester-b', 'GET', `/api/w/${b.ws}/items/${art.itemId}/versions`)).status).toBe(404);
  });
});

describe('prototype import', () => {
  const exportFile = {
    inbox: ['A lighthouse that walks'],
    projects: [{
      name: 'Table Talk', type: 'Board game', cover: 1,
      items: [
        { kind: 'Artwork', title: 'Cover concept', img: 1, pin: true },
        { kind: 'Notes', title: 'Where I left off', body: 'Prototype board 18 x 9 inches.', pin: true },
        { kind: 'Tasks', title: 'Print prototype board', done: true },
        { kind: 'Links', title: 'Rules doc', url: 'https://github.com/example/rules' },
      ],
    }],
  };

  it('imports once and reports duplicates on re-import', async () => {
    const a = await client('tester-a');
    const plan = await planPrototypeImport(exportFile);
    expect(plan.skippedSampleArt).toBe(1);
    const body = { projects: plan.projects, items: plan.items };
    const check1 = (await a.send('POST', '/import/check', { projectIds: plan.projects.map((p) => p.id), itemIds: plan.items.map((i) => i.id) })).body;
    expect(check1).toEqual({ projects: [], items: [] });
    const first = await a.send('POST', '/import/commit', body);
    expect(first.body).toEqual({ created: { projects: 1, items: 4 }, skipped: { projects: 0, items: 0 } });
    const second = await a.send('POST', '/import/commit', body);
    expect(second.body).toEqual({ created: { projects: 0, items: 0 }, skipped: { projects: 1, items: 4 } });

    const d = (await a.get(`/projects/${plan.projects[0]!.id}`)).body;
    expect(d.project.type).toBe('Tabletop');
    expect(d.tasks[0].completedAt).not.toBeNull();
    expect(d.pins.map((x: any) => x.item.title)).toEqual(['Where I left off']);
    expect(d.items.find((i: any) => i.kind === 'link').link.provider).toBe('GitHub');
    expect((await a.get('/inbox')).body.map((i: any) => i.title)).toContain('A lighthouse that walks');
  });
});
