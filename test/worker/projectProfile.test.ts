import { typeColor } from '../../shared/projectTypes';
import { describe, expect, it } from 'vitest';
import { bytesCall, client, fakePng, sha256Hex, uid } from './helpers';
import type { Project, ProjectDetail } from '../../shared/types';

type C = Awaited<ReturnType<typeof client>>;

async function artwork(a: C, projectId: string, logo = false, artRole?: string) {
  const o = fakePng(200, 3), t = fakePng(40, 4);
  const made = (await a.send('POST', '/artwork', {
    id: uid(), assetId: uid(), projectId, title: 'Mark', label: 'approved', logo, artRole,
    contentType: 'image/png', bytes: o.byteLength, digest: await sha256Hex(o), width: 20, height: 20,
    thumbType: 'image/png', thumbBytes: t.byteLength, thumbDigest: await sha256Hex(t),
  })).body;
  expect((await bytesCall('tester-a', 'PUT', `/api/w/${a.ws}${made.upload.original}`, o)).status).toBe(200);
  expect((await bytesCall('tester-a', 'PUT', `/api/w/${a.ws}${made.upload.thumb}`, t)).status).toBe(200);
  return made;
}
const projectOf = async (a: C, id: string) => ((await a.get(`/projects/${id}`)).body as ProjectDetail).project;

describe('project banner details', () => {
  it('saves a description, GitHub and website links, and clears them', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Banner Test', type: 'Software' })).body as Project;
    expect(p).toMatchObject({ description: null, githubUrl: null, websiteUrl: null, logoItemId: null });
    const r = await a.send('PATCH', `/projects/${p.id}`, {
      description: '  Two lines\nof text  ', githubUrl: 'https://github.com/someone/thing', websiteUrl: 'https://thing.example.com/', revision: p.revision,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ description: 'Two lines\nof text', githubUrl: 'https://github.com/someone/thing', websiteUrl: 'https://thing.example.com/' });
    // Changing only another field keeps them.
    const kept = await a.send('PATCH', `/projects/${p.id}`, { favorite: true, revision: r.body.revision });
    expect(kept.body.githubUrl).toBe('https://github.com/someone/thing');
    const cleared = await a.send('PATCH', `/projects/${p.id}`, { description: '', githubUrl: '', websiteUrl: null, revision: kept.body.revision });
    expect(cleared.body).toMatchObject({ description: null, githubUrl: null, websiteUrl: null });
  });

  it('refuses a GitHub link that is not on github.com, and unsafe links', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Banner Refusals', type: 'Software' })).body as Project;
    for (const body of [
      { githubUrl: 'https://gitlab.com/someone/thing' },
      { githubUrl: 'https://github.com.evil.example/x' },
      { websiteUrl: 'javascript:alert(1)' },
      { websiteUrl: 'https://user:pass@example.com/' },
      { description: 'x'.repeat(1001) },
    ]) {
      const r = await a.send('PATCH', `/projects/${p.id}`, { ...body, revision: p.revision });
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect((await projectOf(a, p.id)).revision).toBe(p.revision);
  });

  it('uses project artwork as the logo, and lets go of it when the artwork moves or is purged', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Logo Test', type: 'Software' })).body as Project;
    const other = (await a.send('POST', '/projects', { id: uid(), name: 'Logo Elsewhere', type: 'Software' })).body as Project;

    // Uploaded straight in as the logo.
    const art = await artwork(a, p.id, true);
    let now = await projectOf(a, p.id);
    expect(now.logoItemId).toBe(art.item.id);
    expect(now.logoAssetId).toBe(art.asset.id);

    // Another project's artwork, or a non-artwork item, cannot be the logo.
    const foreign = await artwork(a, other.id);
    expect((await a.send('PATCH', `/projects/${p.id}`, { logoItemId: foreign.item.id, revision: now.revision })).status).toBe(400);
    const note = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Not art', projectId: p.id })).body;
    expect((await a.send('PATCH', `/projects/${p.id}`, { logoItemId: note.id, revision: now.revision })).status).toBe(400);

    // Moving the artwork to another project removes it as this project's logo.
    const item = (await a.get(`/items/${art.item.id}`)).body;
    expect((await a.send('POST', `/items/${art.item.id}/file`, { projectId: other.id, revision: item.revision })).status).toBe(200);
    now = await projectOf(a, p.id);
    expect(now.logoItemId).toBeNull();

    // Purging logo artwork from the trash removes the reference too.
    const second = await artwork(a, p.id, true);
    expect((await projectOf(a, p.id)).logoItemId).toBe(second.item.id);
    await a.send('POST', `/items/${second.item.id}/trash`, {});
    expect((await projectOf(a, p.id)).logoAssetId).toBeNull();
    const entry = ((await a.get('/trash')).body as { id: string; entityId: string }[]).find((e) => e.entityId === second.item.id)!;
    expect((await a.send('POST', `/trash/${entry.id}/purge`, {})).status).toBe(200);
    expect((await projectOf(a, p.id)).logoItemId).toBeNull();
  });

  it('keeps a picture uploaded as the logo or cover apart from the artwork, until the owner lists it there', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Role Test', type: 'Software' })).body as Project;
    const other = (await a.send('POST', '/projects', { id: uid(), name: 'Role Elsewhere', type: 'Software' })).body as Project;
    const read = async (id: string) => (await a.get(`/items/${id}`)).body;
    const plain = await artwork(a, p.id, true);
    expect(plain.item.artRole).toBeNull();
    const art = await artwork(a, p.id, true, 'logo');
    expect(art.item.artRole).toBe('logo');
    expect((await projectOf(a, p.id)).logoItemId).toBe(art.item.id);
    const inProject = ((await a.get(`/projects/${p.id}`)).body as ProjectDetail).items;
    expect(inProject.map((i) => i.artRole).sort()).toEqual(['logo', null]);

    // Search says what it is, so it can open the right place.
    const found = (await a.get('/search?q=Mark')).body as { id: string; artRole?: string }[];
    expect(found.find((r) => r.id === art.item.id)?.artRole).toBe('logo');
    expect(found.find((r) => r.id === plain.item.id)).not.toHaveProperty('artRole');

    // Another edit and a restored version keep it; the owner changes it both ways.
    let item = await read(art.item.id);
    const cursor = (await a.get('/sync')).body.cursor;
    item = (await a.send('PATCH', `/items/${item.id}`, { title: 'Mark two', revision: item.revision })).body;
    expect(item.artRole).toBe('logo');
    item = (await a.send('PATCH', `/items/${item.id}`, { artRole: null, revision: item.revision })).body;
    expect((await read(item.id)).artRole).toBeNull();
    item = (await a.send('PATCH', `/items/${item.id}`, { artRole: 'cover', revision: item.revision })).body;
    expect((await read(item.id)).artRole).toBe('cover');
    const old = (await a.get(`/items/${item.id}/revisions`)).body.at(-1);
    item = (await a.send('POST', `/items/${item.id}/restore`, { revisionId: old.id, revision: item.revision })).body;
    expect(await read(item.id)).toMatchObject({ title: 'Mark', artRole: 'cover' });
    const changes = (await a.get(`/sync?after=${cursor}`)).body.changes as { entity: string; id: string }[];
    expect(changes.some((x) => x.entity === 'item' && x.id === item.id)).toBe(true);

    // The trash gives it back as it was.
    await a.send('POST', `/items/${item.id}/trash`, {});
    const entry = ((await a.get('/trash')).body as { id: string; entityId: string }[]).find((e) => e.entityId === item.id)!;
    expect((await a.send('POST', `/trash/${entry.id}/restore`, {})).status).toBe(200);
    item = await read(item.id);
    expect(item.artRole).toBe('cover');

    // Refused: an unknown use, and anything that is not artwork.
    expect((await a.send('PATCH', `/items/${item.id}`, { artRole: 'banner', revision: item.revision })).status).toBe(400);
    const note = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Not art', projectId: p.id })).body;
    expect((await a.send('PATCH', `/items/${note.id}`, { artRole: 'logo', revision: note.revision })).status).toBe(400);

    // In another project it is ordinary artwork.
    expect((await a.send('POST', `/items/${item.id}/file`, { projectId: other.id, revision: item.revision })).body.artRole).toBeNull();
    expect((await read(item.id)).artRole).toBeNull();
  });

  it('reports when a project was last used: its own changes, its items and its journal', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Last Used', type: 'General' })).body as Project;
    const first = (await projectOf(a, p.id)).lastUsedAt!;
    expect(first).toBe(p.updatedAt);
    await new Promise((r) => setTimeout(r, 5));
    await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Fresh note', projectId: p.id });
    const afterItem = (await projectOf(a, p.id)).lastUsedAt!;
    expect(afterItem > first).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Worked on it' });
    const list = (await a.get('/projects')).body as Project[];
    expect(list.find((x) => x.id === p.id)!.lastUsedAt! > afterItem).toBe(true);
  });

  it('accepts custom types and makes the color follow the type', async () => {
    const a = await client('tester-a');
    const web = await a.send('POST', '/projects', { id: uid(), name: 'Site', type: 'web', color: '#FFBD42' });
    expect(web.status).toBe(201);
    expect((web.body as Project).type).toBe('Web');
    expect((web.body as Project).color).toBe(typeColor('Web'));
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Show', type: '  Podcast ' })).body as Project;
    expect(p.type).toBe('Podcast');
    expect(p.color).toBe(typeColor('Podcast'));
    const moved = await a.send('PATCH', `/projects/${p.id}`, { type: 'Novel', revision: p.revision });
    expect((moved.body as Project).color).toBe(typeColor('Novel'));
    const tooLong = await a.send('PATCH', `/projects/${p.id}`, { type: 'x'.repeat(41), revision: (moved.body as Project).revision });
    expect(tooLong.status).toBe(400);
    expect((await projectOf(a, p.id)).type).toBe('Novel');
  });
});
