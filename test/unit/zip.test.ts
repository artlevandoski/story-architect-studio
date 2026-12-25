import { describe, expect, it } from 'vitest';
import { buildZip, crc32, readZip, ZipError } from '../../shared/zip';
import { markdownFiles, parseExport, restoreSteps, plannedPaths, EXPORT_FORMAT, type ExportData } from '../../shared/exportFormat';

const enc = new TextEncoder();

describe('zip', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
  });

  it('round-trips stored entries with UTF-8 names', async () => {
    const entries = [
      { path: 'export.json', bytes: enc.encode('{"a":1}') },
      { path: 'projects/café/notes.md', bytes: enc.encode('# Café\n') },
      { path: 'empty.txt', bytes: new Uint8Array(0) },
      { path: 'art/big.bin', bytes: new Uint8Array(70_000).map((_, i) => i % 251) },
    ];
    const back = await readZip(buildZip(entries));
    expect(back.map((e) => e.path)).toEqual(entries.map((e) => e.path));
    back.forEach((e, i) => expect(e.bytes).toEqual(entries[i]!.bytes));
  });

  it('reads deflated entries (an export re-zipped by another tool)', async () => {
    const text = enc.encode('hello hello hello hello');
    const zip = buildZip([{ path: 'a.txt', bytes: text }]);
    // Rewrite the single entry as deflated by hand.
    const deflated = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const name = enc.encode('a.txt');
    const crc = crc32(text);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(8, 8, true); local.setUint32(14, crc, true);
    local.setUint32(18, deflated.length, true); local.setUint32(22, text.length, true); local.setUint16(26, name.length, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(10, 8, true); cd.setUint32(16, crc, true);
    cd.setUint32(20, deflated.length, true); cd.setUint32(24, text.length, true); cd.setUint16(28, name.length, true);
    const localLen = 30 + name.length + deflated.length;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true);
    end.setUint32(12, 46 + name.length, true); end.setUint32(16, localLen, true);
    const parts = [new Uint8Array(local.buffer), name, deflated, new Uint8Array(cd.buffer), name, new Uint8Array(end.buffer)];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
    expect(zip.length).toBeGreaterThan(0);
    const [entry] = await readZip(out);
    expect(new TextDecoder().decode(entry!.bytes)).toBe('hello hello hello hello');
  });

  it('rejects damaged archives, unsafe paths and non-zips', async () => {
    const zip = buildZip([{ path: 'a.txt', bytes: enc.encode('abcdef') }]);
    const damaged = zip.slice(); damaged[36] = damaged[36]! ^ 0xff; // inside the file data (header 30 + name 5)
    await expect(readZip(damaged)).rejects.toThrow(/checksum/);
    await expect(readZip(enc.encode('not a zip at all, just text'))).rejects.toBeInstanceOf(ZipError);
    expect(() => buildZip([{ path: '../evil', bytes: new Uint8Array(1) }])).toThrow(/Unsafe/);
    expect(() => buildZip([{ path: 'a', bytes: new Uint8Array(1) }, { path: 'a', bytes: new Uint8Array(1) }])).toThrow(/Duplicate/);
  });
});

const sample = (): ExportData => ({
  format: EXPORT_FORMAT, version: 1, exportedAt: '2027-01-01T00:00:00.000Z', schema: 5, workspace: { id: 'w', name: 'Studio' },
  includesPrivateLinks: false, privateLinksOmitted: 0,
  projects: [
    { id: 'p1', name: 'Night Shift', type: 'Novel', color: 'mint', state: 'active', favorite: false, nextAction: 'Edit', coverItemId: null,
      templateKey: null, templateVersion: null, archivedAt: null, createdAt: 'x', updatedAt: 'x' },
    { id: 'p2', name: 'Night Shift', type: 'Music', color: 'mint', state: 'idea', favorite: false, nextAction: null, coverItemId: null,
      templateKey: null, templateVersion: null, archivedAt: null, createdAt: 'x', updatedAt: 'x' },
  ],
  items: [
    { id: 'i1', projectId: 'p1', kind: 'artwork', title: 'Cover / final', body: '', approval: 'approved', sourceItemId: null, assetId: 'a1', tags: [], link: null, createdAt: 'x', updatedAt: 'x' },
    { id: 'i2', projectId: null, kind: 'idea', title: 'Loose', body: 'Body', approval: null, sourceItemId: null, assetId: null, tags: ['x'], link: null, createdAt: 'x', updatedAt: 'x' },
    { id: 'i3', projectId: 'p1', kind: 'task', title: 'Draft', body: '', approval: null, sourceItemId: null, assetId: null, tags: [], link: null, createdAt: 'x', updatedAt: 'x' },
  ],
  pins: [], taskOccurrences: [], events: [], journal: [], questions: [], aiNotes: [], aiProposals: [],
  tasks: [{ itemId: 'i3', dueDate: '2027-02-01', priority: 'normal', completedAt: null, recurrence: null, createdAt: 'x', updatedAt: 'x' }],
  assets: [{ id: 'a1', itemId: 'i1', version: 1, contentType: 'image/png', bytes: 1, digest: 'd', width: 1, height: 1, createdAt: 'x' }],
});

describe('export format', () => {
  it('gives projects with the same name separate folders and safe artwork names', () => {
    const paths = plannedPaths(sample());
    expect(paths.folder.get('p1')).toBe('projects/night-shift');
    expect(paths.folder.get('p2')).toBe('projects/night-shift-2');
    expect(paths.asset.get('a1')).toBe('projects/night-shift/artwork/cover-final-v1.png');
  });

  it('writes readable Markdown that links the artwork', () => {
    const files = markdownFiles(sample());
    const night = files.find((f) => f.path === 'projects/night-shift/night-shift.md')!;
    expect(night.text).toContain('- [ ] Draft (due 2027-02-01)');
    expect(night.text).toContain('![Cover / final v1](artwork/cover-final-v1.png)');
    expect(files.find((f) => f.path === 'inbox/inbox.md')!.text).toContain('Tags: x');
  });

  it('reads an export from before questions existed, and requires them from version 2', () => {
    const { questions: _, ...old } = sample();
    expect(parseExport(JSON.parse(JSON.stringify(old))).questions).toEqual([]);
    expect(() => parseExport({ ...old, version: 2 })).toThrow(/missing questions/);
    const { aiNotes: __, ...two } = sample();
    expect(parseExport({ ...JSON.parse(JSON.stringify(two)), version: 2 }).aiNotes).toEqual([]);
    expect(() => parseExport({ ...two, version: 3 })).toThrow(/missing aiNotes/);
    const { aiProposals: ___, ...three } = sample();
    expect(parseExport({ ...JSON.parse(JSON.stringify(three)), version: 3 }).aiProposals).toEqual([]);
    expect(() => parseExport({ ...three, version: 4 })).toThrow(/missing aiProposals/);
  });

  it('splits an import so full notes never pass the request limit', () => {
    const d = sample();
    d.journal = Array.from({ length: 30 }, (_, n) => ({
      id: `j${n}`, projectId: 'p1', kind: 'session', body: 'x', nextAction: null, blockers: null, refs: null, durationMin: null,
      createdAt: 'x', updatedAt: 'x', fullNote: 'é'.repeat(200_000),
    }) as unknown as ExportData['journal'][number]);
    const steps = restoreSteps(d).filter((s) => s.kind === 'journal');
    expect(steps.flatMap((s) => s.records).length).toBe(30);
    for (const s of steps) expect(new TextEncoder().encode(JSON.stringify({ kind: s.kind, records: s.records })).length).toBeLessThan(2_000_000);
  });

  it('refuses other files and newer format versions', () => {
    expect(() => parseExport({ format: 'other' })).toThrow(/not a Story Architect Studio export/);
    expect(() => parseExport({ ...sample(), version: 99 })).toThrow(/newer version/);
    expect(parseExport(JSON.parse(JSON.stringify(sample()))).projects.length).toBe(2);
  });
});
