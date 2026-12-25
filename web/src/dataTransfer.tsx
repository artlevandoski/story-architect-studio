// "Your data" in Settings: download everything as one ZIP, and bring an export
// back in. The archive is built and read in the browser, so the studio's server
// only ever handles ordinary records and the usual artwork uploads.
import { useRef, useState } from 'react';
import { useStudio } from './data';
import { api } from './api';
import { Link } from './router';
import { Icon } from './ui';
import { newId } from '../../shared/ids';
import { localDateOf } from '../../shared/dates';
import { buildIcs } from '../../shared/ics';
import { buildZip, readZip } from '../../shared/zip';
import {
  exportCounts, markdownFiles, parseExport, plannedPaths, readme, restoreIds, restoreSteps,
  type ExportAsset, type ExportData, type RestoreKind,
} from '../../shared/exportFormat';
import type { CalendarEvent, Task } from '../../shared/types';
import { digestOf, prepareImage } from './media';

const enc = new TextEncoder();
const MAX_IMPORT_BYTES = 1_500_000_000;

function download(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const countLine = (c: ReturnType<typeof exportCounts>) =>
  [plural(c.projects, 'project'), plural(c.items, 'item'), plural(c.tasks, 'task'), plural(c.events, 'event'),
    plural(c.journal, 'journal entry', 'journal entries'), plural(c.questions, 'question'), ...(c.aiNotes ? [plural(c.aiNotes, 'waiting AI note')] : []), ...(c.aiProposals ? [plural(c.aiProposals, 'proposed project')] : []), plural(c.artwork, 'artwork file')].join(', ');

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

function ExportPanel() {
  const { ws, toast } = useStudio();
  const [withPrivate, setWithPrivate] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    setProgress('Gathering your work…');
    try {
      const data = await api.get<ExportData>(`/api/w/${ws}/export${withPrivate ? '?privateLinks=1' : ''}`, { fresh: true });
      const paths = plannedPaths(data);
      const files: { path: string; bytes: Uint8Array }[] = [];
      for (const [i, a] of data.assets.entries()) {
        setProgress(`Adding artwork ${i + 1} of ${data.assets.length}…`);
        const blob = await api.getBlob(`/api/w/${ws}/assets/${a.id}/original`);
        if ((await digestOf(blob)) !== a.digest) throw new Error(`Artwork "${a.id}" did not match its checksum. Try the export again.`);
        a.path = paths.asset.get(a.id)!;
        files.push({ path: a.path, bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
      setProgress('Writing the archive…');
      const cal = await api.get<{ events: CalendarEvent[]; tasks: Task[] }>(`/api/w/${ws}/calendar/export`, { fresh: true });
      const entries = [
        { path: 'README.txt', bytes: enc.encode(readme(data)) },
        { path: 'export.json', bytes: enc.encode(JSON.stringify(data, null, 2)) },
        { path: 'calendar.ics', bytes: enc.encode(buildIcs(cal)) },
        ...markdownFiles(data, paths).map((f) => ({ path: f.path, bytes: enc.encode(f.text) })),
        ...files,
      ];
      const stamp = localDateOf(new Date());
      download(buildZip(entries), `story-architect-studio-export-${stamp}.zip`);
      toast(`Exported ${countLine(exportCounts(data))}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="stack">
      <h3>Export everything</h3>
      <p className="muted small">
        One ZIP file with every project, item, task, event, question and journal entry (as Markdown and as a file the studio can import),
        a calendar file and your original artwork. Items in the trash are left out.
      </p>
      <label className="check">
        <input type="checkbox" checked={withPrivate} onChange={(e) => setWithPrivate(e.target.checked)} /> Include private links
      </label>
      <div className="row">
        <button type="button" className="btn" onClick={run} disabled={!!progress}>
          <Icon name="download" size={16} /> {progress ? 'Exporting…' : 'Export'}
        </button>
        {progress && <span className="muted small" role="status">{progress}</span>}
      </div>
      {error && <p className="notice warn" role="alert">{error}</p>}
    </div>
  );
}

type Found = Record<RestoreKind, { live: string[]; trashed: string[] }>;
type Stage =
  | { name: 'idle' }
  | { name: 'reading'; note: string }
  | { name: 'preview'; data: ExportData; originals: Map<string, Blob>; found: Found; file: string }
  | { name: 'importing'; done: number; total: number; note: string }
  | { name: 'done'; lines: string[] }
  | { name: 'failed'; message: string };

function ImportPanel() {
  const { ws, invalidate } = useStudio();
  const [stage, setStage] = useState<Stage>({ name: 'idle' });
  const input = useRef<HTMLInputElement>(null);

  const choose = async (file: File | undefined) => {
    if (input.current) input.current.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) return setStage({ name: 'failed', message: 'This file is larger than 1.5 GB.' });
    try {
      setStage({ name: 'reading', note: 'Opening the archive…' });
      const entries = await readZip(new Uint8Array(await file.arrayBuffer()));
      const byPath = new Map(entries.map((e) => [e.path, e.bytes]));
      const json = byPath.get('export.json');
      if (!json) throw new Error('This ZIP has no export.json. Choose a file made by Export everything.');
      const data = parseExport(JSON.parse(new TextDecoder().decode(json)));
      // Every original must be present and match the checksum recorded at export time.
      const originals = new Map<string, Blob>();
      for (const [i, a] of data.assets.entries()) {
        setStage({ name: 'reading', note: `Checking artwork ${i + 1} of ${data.assets.length}…` });
        const bytes = a.path ? byPath.get(a.path) : undefined;
        if (!bytes) throw new Error(`The artwork file ${a.path ?? a.id} is missing from this archive.`);
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: a.contentType });
        if (blob.size !== a.bytes || (await digestOf(blob)) !== a.digest) throw new Error(`The artwork file ${a.path} is damaged (checksum mismatch).`);
        originals.set(a.id, blob);
      }
      setStage({ name: 'reading', note: 'Comparing with this studio…' });
      const found = await api.query<Found>(`/api/w/${ws}/restore/check`, restoreIds(data));
      setStage({ name: 'preview', data, originals, found, file: file.name });
    } catch (e) {
      setStage({ name: 'failed', message: message(e) });
    }
  };

  const commit = async (data: ExportData, originals: Map<string, Blob>) => {
    const steps = restoreSteps(data);
    const total = steps.length + data.assets.length;
    let done = 0;
    const added: Record<string, number> = {};
    const skipped: Record<string, number> = {};
    const uploaded = new Set<string>();
    const tally = (kind: string, body: { added: string[]; skipped: number }) => {
      added[kind] = (added[kind] ?? 0) + body.added.length;
      skipped[kind] = (skipped[kind] ?? 0) + body.skipped;
    };
    try {
      for (const step of steps) {
        setStage({ name: 'importing', done, total, note: `Adding ${step.kind === 'links' ? 'covers and links between items' : step.kind === 'aiNotes' ? 'waiting AI notes' : step.kind === 'aiProposals' ? 'proposed projects' : step.kind}…` });
        tally(step.kind, await api.write<{ added: string[]; skipped: number }>('POST', `/api/w/${ws}/restore/commit`, step, newId()));
        done++;
      }
      for (const [i, a] of data.assets.entries()) {
        setStage({ name: 'importing', done, total, note: `Uploading artwork ${i + 1} of ${data.assets.length}…` });
        if (await importAsset(ws, a, originals.get(a.id)!, tally)) uploaded.add(a.itemId);
        done++;
        // After an item's last version, show the version that was chosen in the old studio.
        const chosen = data.items.find((x) => x.id === a.itemId)?.assetId;
        if (chosen && uploaded.has(a.itemId) && !data.assets.slice(i + 1).some((x) => x.itemId === a.itemId)) {
          await api.write('POST', `/api/w/${ws}/restore/commit`, { kind: 'links', records: [{ itemId: a.itemId, assetId: chosen }] }, newId());
        }
      }
      invalidate();
      // Every task is also an item record; count them once, as the preview does.
      added.items = (added.items ?? 0) - (added.tasks ?? 0);
      const line = (kind: string, one: string, many?: string) => (added[kind] ? `${plural(added[kind]!, one, many)} added` : null);
      const lines = [line('projects', 'project'), line('items', 'item'), line('tasks', 'task'), line('events', 'event'),
        line('journal', 'journal entry', 'journal entries'), line('questions', 'question'), line('aiNotes', 'waiting AI note'), line('aiProposals', 'proposed project'), line('assets', 'artwork file')].filter((x): x is string => !!x);
      const already = Object.entries(skipped).filter(([k]) => k !== 'links' && k !== 'tasks').reduce((n, [, v]) => n + v, 0);
      if (already) lines.push(`${plural(already, 'record')} already here, left unchanged`);
      setStage({ name: 'done', lines: lines.length ? lines : ['Nothing new: everything in this file is already here.'] });
    } catch (e) {
      invalidate();
      setStage({
        name: 'failed',
        message: `${message(e)} What was added so far is kept. Choose the same file again to finish: records already added are skipped.`,
      });
    }
  };

  const busy = stage.name === 'reading' || stage.name === 'importing';
  return (
    <div className="stack">
      <h3>Import an export</h3>
      <p className="muted small">
        Brings in a ZIP made by Export everything. You see what it contains before anything is added. Anything already in this
        studio, including items in the trash, is left exactly as it is.
      </p>
      <div className="row">
        <button type="button" className="btn" onClick={() => input.current?.click()} disabled={busy}>
          <Icon name="upload" size={16} /> Choose export file
        </button>
        <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={(e) => choose(e.target.files?.[0])} />
      </div>
      {stage.name === 'reading' && <p className="muted small" role="status">{stage.note}</p>}
      {stage.name === 'failed' && <p className="notice warn" role="alert">{stage.message}</p>}
      {stage.name === 'preview' && <ImportPreview stage={stage} onCancel={() => setStage({ name: 'idle' })} onConfirm={() => commit(stage.data, stage.originals)} />}
      {stage.name === 'importing' && (
        <div className="stack" role="status">
          <progress max={stage.total} value={stage.done} aria-label="Import progress" />
          <p className="muted small">{stage.note} Keep this page open.</p>
        </div>
      )}
      {stage.name === 'done' && (
        <div className="notice" role="status">
          <p><strong>Import finished.</strong></p>
          <ul>{stage.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

async function importAsset(ws: string, a: ExportAsset, original: Blob, tally: (kind: string, body: { added: string[]; skipped: number }) => void) {
  const prepared = await prepareImage(original);
  const { path: _p, ...record } = a;
  const res = await api.write<{ added: string[]; skipped: number }>('POST', `/api/w/${ws}/restore/commit`, {
    kind: 'assets',
    records: [{ ...record, thumbType: prepared.thumbType, thumbBytes: prepared.thumbBytes, thumbDigest: prepared.thumbDigest }],
  }, newId());
  tally('assets', res);
  if (!res.added.length) return false;
  await api.putBytes(`/api/w/${ws}/assets/${a.id}/original`, original);
  await api.putBytes(`/api/w/${ws}/assets/${a.id}/thumb`, prepared.thumb);
  return true;
}

function ImportPreview({ stage, onCancel, onConfirm }: {
  stage: Extract<Stage, { name: 'preview' }>; onCancel: () => void; onConfirm: () => void;
}) {
  const { data, found, file } = stage;
  const c = exportCounts(data);
  const here = (k: RestoreKind) => found[k].live.length + found[k].trashed.length;
  const trashed = (Object.keys(found) as RestoreKind[]).reduce((n, k) => n + found[k].trashed.length, 0);
  const already = (Object.keys(found) as RestoreKind[]).reduce((n, k) => n + here(k), 0);
  const total = c.projects + data.items.length + data.events.length + data.pins.length + data.journal.length + data.questions.length + data.aiNotes.length + data.aiProposals.length + data.assets.length + data.tasks.length;
  const sameWorkspace = data.workspace.id === useStudio().ws;
  return (
    <div className="card stack import-preview" aria-labelledby="restore-preview-h">
      <h4 id="restore-preview-h">{file}</h4>
      <p className="small">
        Exported {new Date(data.exportedAt).toLocaleString()} from “{data.workspace.name}”
        {sameWorkspace ? ' (this studio)' : ''}. Every artwork checksum matches.
      </p>
      <p>Contains {countLine(c)}.</p>
      {!data.includesPrivateLinks && data.privateLinksOmitted > 0 && (
        <p className="muted small">{plural(data.privateLinksOmitted, 'private link')} {data.privateLinksOmitted === 1 ? 'was' : 'were'} left out of this export.</p>
      )}
      {already > 0 ? (
        <p className="notice">
          {already === total ? 'Everything in this file is already here. Importing adds nothing.' : `${plural(already, 'record')} of ${total} ${already === 1 ? 'is' : 'are'} already here and will be skipped, not replaced.`}
          {trashed > 0 && ` ${plural(trashed, 'record')} ${trashed === 1 ? 'is' : 'are'} in the trash here; restore from Trash instead.`}
        </p>
      ) : (
        <p className="muted small">Nothing in this file is in this studio yet.</p>
      )}
      <div className="row">
        <button type="button" className="btn primary" onClick={onConfirm} disabled={already === total}>Import</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

export function YourData() {
  return (
    <section className="card stack" aria-labelledby="your-data-h">
      <h2 id="your-data-h">Your data</h2>
      <ExportPanel />
      <hr />
      <ImportPanel />
      <hr />
      <p className="small"><Link to="/trash">Open the trash</Link> <span className="muted">to restore deleted projects, items and events (kept 30 days).</span></p>
    </section>
  );
}

