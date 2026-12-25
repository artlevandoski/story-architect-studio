import { describe, expect, it } from 'vitest';
import { bytesCall, client, fakePng, sha256Hex, uid } from './helpers';
import { parseExport, restoreIds, restoreSteps, type ExportData } from '../../shared/exportFormat';

type C = Awaited<ReturnType<typeof client>>;

async function upload(c: C, user: 'tester-a' | 'tester-b', paths: { original: string; thumb: string }, original: Uint8Array, thumb: Uint8Array) {
  const base = `/api/w/${c.ws}`;
  expect((await bytesCall(user, 'PUT', base + paths.original, original)).status).toBe(200);
  expect((await bytesCall(user, 'PUT', base + paths.thumb, thumb)).status).toBe(200);
}

/** A workspace with one of everything the export covers. */
async function stock(a: C) {
  const p = (await a.send('POST', '/projects', { id: uid(), name: 'Export Test', type: 'Novel', template: 'novel' })).body;
  await a.send('PATCH', `/projects/${p.id}`, { favorite: true, nextAction: 'Write the ending', state: 'active', revision: p.revision });
  const idea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Lighthouse', body: 'A *keeper* who forgets', projectId: p.id, tags: ['lore', 'Act One'] })).body;
  await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Style', body: '# Voice\nShort lines.', projectId: p.id });
  await a.send('POST', '/items', { id: uid(), kind: 'decision', title: 'Past tense', body: 'Reads warmer', projectId: p.id, approval: 'approved' });
  await a.send('POST', '/items', { id: uid(), kind: 'link', title: 'Reference', url: 'https://example.com/ref', projectId: p.id });
  await a.send('POST', '/items', { id: uid(), kind: 'link', title: 'Private draft', url: 'https://example.com/secret', private: true, projectId: p.id });
  await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Loose inbox idea' });
  const derived = (await a.send('POST', `/items/${idea.id}/task`, { id: uid(), dueDate: '2027-05-01' })).body;
  const weekly = (await a.send('POST', '/tasks', { id: uid(), title: 'Weekly backup', dueDate: '2027-05-03', recurrence: 'FREQ=WEEKLY', projectId: p.id })).body;
  await a.send('POST', `/tasks/${weekly.id}/occurrences`, { date: '2027-05-03', done: true });

  // Artwork with two versions, pinned and used as the cover.
  const v1 = { o: fakePng(300, 11), t: fakePng(40, 12) };
  const v2 = { o: fakePng(320, 13), t: fakePng(40, 14) };
  const artId = uid();
  const art = (await a.send('POST', '/artwork', {
    id: artId, assetId: uid(), projectId: p.id, title: 'Cover art', caption: 'First pass', label: 'concept', cover: true, pinId: uid(),
    contentType: 'image/png', bytes: v1.o.byteLength, digest: await sha256Hex(v1.o), width: 30, height: 20,
    thumbType: 'image/png', thumbBytes: v1.t.byteLength, thumbDigest: await sha256Hex(v1.t),
  })).body;
  await upload(a, 'tester-a', art.upload, v1.o, v1.t);
  const second = (await a.send('POST', `/items/${artId}/versions`, {
    assetId: uid(), contentType: 'image/png', bytes: v2.o.byteLength, digest: await sha256Hex(v2.o), width: 32, height: 20,
    thumbType: 'image/png', thumbBytes: v2.t.byteLength, thumbDigest: await sha256Hex(v2.t),
  })).body;
  await upload(a, 'tester-a', second.upload, v2.o, v2.t);
  // Kept out of the Artwork tab.
  const artNow = (await a.get(`/items/${artId}`)).body;
  expect((await a.send('PATCH', `/items/${artId}`, { artRole: 'cover', revision: artNow.revision })).status).toBe(200);
  // The same artwork as the logo, plus the banner details.
  const now = (await a.get(`/projects/${p.id}`)).body.project;
  expect((await a.send('PATCH', `/projects/${p.id}`, {
    logoItemId: artId, description: 'A lighthouse novel.\nSecond line.', githubUrl: 'https://github.com/example/lighthouse',
    websiteUrl: 'https://example.com/lighthouse', revision: now.revision,
  })).status).toBe(200);

  const series = (await a.send('POST', '/events', {
    id: uid(), title: 'Writing group', kind: 'meeting', zone: 'America/New_York', projectId: p.id, recurrence: 'FREQ=WEEKLY;COUNT=6',
    startAt: '2027-05-04T23:00:00.000Z', endAt: '2027-05-05T00:30:00.000Z', reminders: [15], notes: 'Bring pages',
  })).body;
  await a.send('POST', `/events/${series.id}/override`, {
    id: uid(), date: '2027-05-11', revision: series.revision, title: 'Writing group (moved)',
    startAt: '2027-05-12T23:00:00.000Z', endAt: '2027-05-13T00:30:00.000Z',
  });
  await a.send('POST', '/events', { id: uid(), title: 'Draft block', kind: 'work_session', zone: 'UTC', taskId: derived.id,
    startAt: '2027-04-30T09:00:00.000Z', endAt: '2027-04-30T11:00:00.000Z' });
  await a.send('POST', '/events', { id: uid(), title: 'Launch day', kind: 'release', zone: 'UTC', allDay: true, startDate: '2027-06-01', endDate: '2027-06-02' });
  await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'Finished chapter 3', nextAction: 'Chapter 4', blockers: 'None' });
  // The Phase 2 fields.
  const standing = { works: 'Saving\nLoading', halfDone: null, broken: 'Printing', date: '2026-12-20', by: 'Claude Code' };
  const at = (await a.get(`/projects/${p.id}`)).body.project;
  expect((await a.send('PATCH', `/projects/${p.id}`, { nextAction: 'Chapter 4', nextSteps: 'Outline\nDraft', standing, revision: at.revision })).status).toBe(200);
  await a.send('POST', '/tasks', { id: uid(), title: 'Print on paper', type: 'test', details: 'Use A4.\nBoth sides.', projectId: p.id });
  await a.send('POST', '/items', { id: uid(), kind: 'decision', title: 'Use SQLite', projectId: p.id, decidedBy: 'Claude Code' });
  await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body: 'AI session', workDate: '2026-12-19', aiName: 'Claude Code', commit: 'abc1234', fullNote: '  # Note\n\nAll of it. ' });
  const q = (await a.send('POST', `/projects/${p.id}/questions`, { id: uid(), question: 'A4 or Letter?', askedBy: 'Claude Code' })).body;
  await a.send('PATCH', `/questions/${q.id}`, { status: 'answered', answer: 'A4', revision: q.revision });
  await a.send('POST', `/projects/${p.id}/questions`, { id: uid(), question: 'Which font?' });
  // Trashed things stay out of the export.
  const gone = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Trashed idea' })).body;
  await a.send('POST', `/items/${gone.id}/trash`, {});
  return { p, artId, versions: [v1, v2], goneId: gone.id };
}

async function exportOf(c: C, privateLinks = false): Promise<ExportData> {
  const r = await c.get(`/export${privateLinks ? '?privateLinks=1' : ''}`);
  expect(r.status).toBe(200);
  return parseExport(r.body);
}

/** Imports an export the way the page does, uploading the artwork bytes from the source. */
async function importInto(target: C, user: 'tester-b' | 'tester-a', d: ExportData, bytesOf: (assetId: string) => Promise<Uint8Array>) {
  const check = await target.send('POST', '/restore/check', restoreIds(d));
  expect(check.status).toBe(200);
  for (const step of restoreSteps(d, 3)) {
    const r = await target.send('POST', '/restore/commit', step);
    expect(r.status, `${step.kind}: ${JSON.stringify(r.body)}`).toBe(200);
  }
  for (const a of d.assets) {
    const original = await bytesOf(a.id);
    expect(await sha256Hex(original)).toBe(a.digest);
    const thumb = fakePng(40, a.version);
    const r = await target.send('POST', '/restore/commit', { kind: 'assets', records: [{
      ...a, thumbType: 'image/png', thumbBytes: thumb.byteLength, thumbDigest: await sha256Hex(thumb),
    }] });
    expect(r.status).toBe(200);
    if ((r.body.added as string[]).length) {
      await upload(target, user, { original: `/assets/${a.id}/original`, thumb: `/assets/${a.id}/thumb` }, original, thumb);
    }
  }
  return check.body;
}

/** The parts of an export that must survive a round trip. */
function comparable(d: ExportData) {
  const { exportedAt: _e, workspace: _w, ...rest } = d;
  return {
    ...rest,
    journal: rest.journal.map(({ authorName: _a, ...j }) => j),
  };
}

describe('export and import', () => {
  it('exports everything not in the trash, leaving private links out unless asked', async () => {
    const a = await client('tester-a');
    const s = await stock(a);
    const d = await exportOf(a);
    expect(d.version).toBe(4);
    expect(d.items.some((i) => i.id === s.goneId)).toBe(false);
    expect(d.privateLinksOmitted).toBeGreaterThanOrEqual(1);
    expect(d.items.some((i) => i.title === 'Private draft')).toBe(false);
    const withPrivate = await exportOf(a, true);
    expect(withPrivate.items.find((i) => i.title === 'Private draft')!.link).toEqual({ url: 'https://example.com/secret', private: true });
    const p = d.projects.find((x) => x.id === s.p.id)!;
    // The session's next action becomes the project's.
    expect(p).toMatchObject({ favorite: true, lastAction: 'Finished chapter 3', nextAction: 'Chapter 4', state: 'active', coverItemId: s.artId, templateKey: 'novel' });
    expect(d.assets.filter((x) => x.itemId === s.artId).map((x) => x.version)).toEqual([1, 2]);
    expect(d.events.find((e) => e.seriesId)?.originalDate).toBe('2027-05-11');
    expect(d.taskOccurrences.some((o) => o.date === '2027-05-03')).toBe(true);
  });

  it('imports into another workspace exactly, then skips everything on a second import', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    await stock(a);
    const d = await exportOf(a, true);
    const bytesOf = async (assetId: string) => (await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${assetId}/original`)).bytes;
    await importInto(b, 'tester-b', d, bytesOf);

    const back = await exportOf(b, true);
    // B may hold earlier test data too; compare only what came from A.
    const pick = <T,>(list: T[], ids: Set<string>) => list.filter((x) => {
      const r = x as { id?: string; itemId?: string; taskId?: string | null };
      return ids.has((r.id ?? r.itemId ?? r.taskId)!);
    });
    const ids = new Set([...d.projects.map((x) => x.id), ...d.items.map((x) => x.id), ...d.events.map((x) => x.id),
      ...d.pins.map((x) => x.id), ...d.journal.map((x) => x.id), ...d.questions.map((x) => x.id), ...d.assets.map((x) => x.id)]);
    const subset: ExportData = {
      ...back,
      projects: pick(back.projects, ids), items: pick(back.items, ids), pins: pick(back.pins, ids), tasks: pick(back.tasks, ids),
      taskOccurrences: pick(back.taskOccurrences, ids), events: pick(back.events, ids), journal: pick(back.journal, ids), questions: pick(back.questions, ids), aiNotes: pick(back.aiNotes, ids), aiProposals: pick(back.aiProposals, ids),
      assets: pick(back.assets, ids), privateLinksOmitted: d.privateLinksOmitted,
    };
    const strip = (x: ExportData) => {
      const c = comparable(x);
      // Imported records get a fresh updated time where the import itself touched them (artwork shown, sources linked).
      return { ...c, items: c.items.map(({ updatedAt: _u, ...i }) => i), projects: c.projects.map(({ updatedAt: _u, ...p }) => p) };
    };
    expect(strip(subset)).toEqual(strip(d));
    expect(subset.items.filter((i) => i.kind === 'artwork').every((i) => i.artRole === 'cover')).toBe(true);

    // The artwork bytes are identical.
    for (const asset of d.assets) {
      const got = await bytesCall('tester-b', 'GET', `/api/w/${b.ws}/assets/${asset.id}/original`);
      expect(await sha256Hex(got.bytes)).toBe(asset.digest);
    }

    // A second import adds nothing and reports every record as already here.
    const before = await exportOf(b, true);
    const check = await importInto(b, 'tester-b', d, bytesOf);
    expect(check.projects.live.length).toBe(d.projects.length);
    expect(check.items.live.length).toBe(d.items.length);
    const after = await exportOf(b, true);
    expect(after.items.length).toBe(before.items.length);
    expect(after.events.length).toBe(before.events.length);
    expect(after.assets.length).toBe(before.assets.length);
  });

  it('shows the artwork version that was chosen, not only the newest', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const { artId } = await stock(a);
    const before = await exportOf(a);
    const first = before.assets.find((x) => x.itemId === artId && x.version === 1)!;
    const item = before.items.find((x) => x.id === artId)!;
    expect(item.assetId).not.toBe(first.id);
    await importInto(b, 'tester-b', before, async (id) => (await bytesCall('tester-a', 'GET', `/api/w/${a.ws}/assets/${id}/original`)).bytes);
    const shown = async () => (await exportOf(b)).items.find((x) => x.id === artId)!.assetId;
    expect(await shown()).toBe(item.assetId);
    const link = (assetId: string, itemId = artId) => b.send('POST', '/restore/commit', { kind: 'links', records: [{ itemId, assetId }] });
    expect((await link(first.id)).status).toBe(200);
    expect(await shown()).toBe(first.id);
    // A version that is not this item's is ignored.
    await link(uid());
    expect(await shown()).toBe(first.id);
  });

  it('finishes artwork whose upload was interrupted when the import is run again', async () => {
    const b = await client('tester-b');
    const p = (await b.send('POST', '/restore/commit', { kind: 'projects', records: [{ id: uid(), name: 'Resume', type: 'Music', createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z' }] })).body;
    const pid = (p.added as string[])[0]!;
    const itemId = uid();
    await b.send('POST', '/restore/commit', { kind: 'items', records: [{ id: itemId, projectId: pid, kind: 'artwork', title: 'Half', createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z' }] });
    const original = fakePng(200, 7);
    const assetId = uid();
    const record = async (thumb: Uint8Array) => ({ id: assetId, itemId, version: 1, contentType: 'image/png', bytes: original.byteLength,
      digest: await sha256Hex(original), width: 10, height: 10, createdAt: '2027-01-01T00:00:00.000Z',
      thumbType: 'image/png', thumbBytes: thumb.byteLength, thumbDigest: await sha256Hex(thumb) });
    expect((await b.send('POST', '/restore/commit', { kind: 'assets', records: [await record(fakePng(30, 1))] })).body.added).toEqual([assetId]);
    // The tab closed after the original went up; the retry makes a slightly different thumbnail.
    expect((await bytesCall('tester-b', 'PUT', `/api/w/${b.ws}/assets/${assetId}/original`, original)).status).toBe(200);
    const thumb2 = fakePng(31, 2);
    const again = await b.send('POST', '/restore/commit', { kind: 'assets', records: [await record(thumb2)] });
    expect(again.body).toMatchObject({ added: [assetId], skipped: 0 });
    expect((await bytesCall('tester-b', 'PUT', `/api/w/${b.ws}/assets/${assetId}/original`, original)).status).toBe(200);
    expect((await bytesCall('tester-b', 'PUT', `/api/w/${b.ws}/assets/${assetId}/thumb`, thumb2)).status).toBe(200);
    expect((await bytesCall('tester-b', 'GET', `/api/w/${b.ws}/assets/${assetId}/thumb`)).status).toBe(200);
    // Once ready, a further import leaves it alone.
    expect((await b.send('POST', '/restore/commit', { kind: 'assets', records: [await record(fakePng(32, 3))] })).body).toMatchObject({ added: [], skipped: 1 });
  });

  it('refuses another workspace’s artwork and invalid records', async () => {
    const a = await client('tester-a');
    const b = await client('tester-b');
    const bad = await b.send('POST', '/restore/commit', { kind: 'items', records: [{ id: uid(), kind: 'spell', title: 'x', createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z' }] });
    expect(bad.status).toBe(400);
    const orphan = await b.send('POST', '/restore/commit', { kind: 'items', records: [{ id: uid(), kind: 'idea', title: 'x', projectId: uid(), createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z' }] });
    expect(orphan.status).toBe(404);
    // Exports are per workspace: B cannot read A's.
    const cross = await bytesCall('tester-b', 'GET', `/api/w/${a.ws}/export`);
    expect(cross.status).toBe(404);
  });
});
