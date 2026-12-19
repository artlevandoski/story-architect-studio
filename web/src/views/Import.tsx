import { useState } from 'react';
import { api, ApiFailure } from '../api';
import { useStudio } from '../data';
import { newId } from '../../../shared/ids';
import { ArtworkUpload, prepareImage, uploadErrorText } from '../media';
import { decodeDataImage, parsePrototypeExport, planCounts, planPrototypeImport, type ImportPlan } from '../../../shared/prototype';

// Import from the browser prototype. Read the file, preview, choose, confirm.
// Nothing is written until the user presses Import, existing records are never
// overwritten, and the export file is left untouched.

type Stage =
  | { name: 'choose'; problem?: string }
  | { name: 'preview'; plan: ImportPlan; dupProjects: Set<string>; dupItems: Set<string> }
  | { name: 'importing'; message: string }
  | { name: 'done'; summary: string[]; failures: string[] };

const MAX_FILE = 60 * 1024 * 1024;
const count = (n: number, word: string) => `${n} ${n === 1 ? word : word + 's'}`;

export function PrototypeImport() {
  const { ws, invalidate } = useStudio();
  const [stage, setStage] = useState<Stage>({ name: 'choose' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [includeInbox, setIncludeInbox] = useState(true);

  const read = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE) return setStage({ name: 'choose', problem: 'This file is larger than 60 MB.' });
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      return setStage({ name: 'choose', problem: 'This file is not valid JSON.' });
    }
    const parsed = parsePrototypeExport(json);
    if (!parsed.ok) return setStage({ name: 'choose', problem: parsed.reason });
    const plan = await planPrototypeImport(parsed.data);
    try {
      const dup = await api.query<{ projects: string[]; items: string[] }>(`/api/w/${ws}/import/check`, {
        projectIds: plan.projects.map((p) => p.id), itemIds: plan.items.map((i) => i.id),
      });
      setSelected(new Set(plan.projects.map((p) => p.id)));
      setStage({ name: 'preview', plan, dupProjects: new Set(dup.projects), dupItems: new Set(dup.items) });
    } catch (e) {
      setStage({ name: 'choose', problem: e instanceof ApiFailure ? e.message : 'Could not check for duplicates.' });
    }
  };

  const run = async (plan: ImportPlan, dupItems: Set<string>) => {
    const projects = plan.projects.filter((p) => selected.has(p.id));
    const items = plan.items.filter((i) => (i.projectId ? selected.has(i.projectId) : includeInbox));
    const textItems = items.filter((i) => i.kind !== 'artwork');
    const art = items.filter((i) => i.kind === 'artwork' && !dupItems.has(i.id));
    const failures: string[] = [];
    try {
      setStage({ name: 'importing', message: 'Importing projects, ideas, notes, tasks and links…' });
      const result = await api.write<{ created: { projects: number; items: number }; skipped: { projects: number; items: number } }>(
        'POST', `/api/w/${ws}/import/commit`,
        { projects: projects.map(({ coverItemId: _c, ...p }) => p), items: textItems.map(({ image: _i, ...i }) => i) },
        // Each run gets its own key; the server skips records that already exist, so a repeat is safe.
        newId());
      let uploaded = 0;
      for (const [n, a] of art.entries()) {
        setStage({ name: 'importing', message: `Uploading artwork ${n + 1} of ${art.length}…` });
        try {
          const { type, bytes } = decodeDataImage(a.image!);
          const prepared = await prepareImage(new Blob([bytes], { type }));
          const cover = projects.find((p) => p.coverItemId === a.id);
          await new ArtworkUpload(ws, prepared, {
            art: { id: a.id, projectId: a.projectId, title: a.title, caption: a.body, pin: a.pinned && !!a.projectId, cover: !!cover },
          }).run();
          uploaded++;
        } catch (e) {
          failures.push(`${a.title}: ${uploadErrorText(e)}`);
        }
      }
      invalidate();
      setStage({
        name: 'done', failures,
        summary: [
          `${result.created.projects} ${result.created.projects === 1 ? 'project' : 'projects'} and ${result.created.items} ${result.created.items === 1 ? 'item' : 'items'} imported.`,
          uploaded > 0 ? `${count(uploaded, 'artwork image')} uploaded.` : '',
          result.skipped.projects + result.skipped.items > 0
            ? `${result.skipped.projects + result.skipped.items} already in your studio and left as they are.` : '',
        ].filter(Boolean),
      });
    } catch (e) {
      setStage({ name: 'choose', problem: `Nothing was imported: ${e instanceof ApiFailure ? e.message : 'the import failed'}. Try again.` });
    }
  };

  return (
    <section className="card stack" aria-labelledby="import-h">
      <h2 id="import-h">Import from the prototype</h2>
      {stage.name === 'choose' && (
        <>
          <p className="muted small">
            The prototype kept its data in the browser where you used it. Export it there first with <code>tools/prototype-export.html</code> (see STATUS.md), then choose the downloaded file here. You will see a preview before anything is saved, and items already imported are skipped.
          </p>
          <label className="field">Prototype export file
            <input type="file" accept="application/json,.json" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {stage.problem && <p className="save-error" role="alert">{stage.problem}</p>}
        </>
      )}
      {stage.name === 'preview' && (() => {
        const { plan, dupProjects, dupItems } = stage;
        const counts = planCounts(plan);
        const chosenItems = plan.items.filter((i) => (i.projectId ? selected.has(i.projectId) : includeInbox));
        const dupCount = chosenItems.filter((i) => dupItems.has(i.id)).length;
        return (
          <>
            <p>This file has {count(counts.projects, 'project')}, {count(counts.ideas, 'idea')}, {count(counts.notes, 'note')}, {count(counts.tasks, 'task')}, {count(counts.links, 'link')} and {count(counts.artwork, 'artwork image')} ({counts.inbox} in the inbox).</p>
            {plan.skippedSampleArt > 0 && <p className="muted small">{plan.skippedSampleArt} prototype sample {plan.skippedSampleArt === 1 ? 'picture is' : 'pictures are'} not imported. They are placeholder art, not your work.</p>}
            {plan.skippedInvalid > 0 && <p className="muted small">{plan.skippedInvalid} incomplete or unsafe {plan.skippedInvalid === 1 ? 'entry is' : 'entries are'} skipped.</p>}
            <fieldset className="field">
              <legend>Projects to import</legend>
              {plan.projects.map((p) => {
                const n = plan.items.filter((i) => i.projectId === p.id).length;
                return (
                  <label key={p.id} className="check">
                    <input type="checkbox" checked={selected.has(p.id)} onChange={(e) => setSelected((s) => {
                      const next = new Set(s);
                      if (e.target.checked) next.add(p.id); else next.delete(p.id);
                      return next;
                    })} />
                    {p.name} <span className="muted small">({p.type}, {n} {n === 1 ? 'item' : 'items'}{dupProjects.has(p.id) ? ', already imported' : ''})</span>
                  </label>
                );
              })}
              {counts.inbox > 0 && (
                <label className="check"><input type="checkbox" checked={includeInbox} onChange={(e) => setIncludeInbox(e.target.checked)} /> Inbox ideas ({counts.inbox})</label>
              )}
            </fieldset>
            {dupCount > 0 && <p className="small"><strong>{dupCount} of {chosenItems.length} chosen items are already in your studio</strong> from an earlier import. They will be skipped, not copied again.</p>}
            <div className="row end wrap">
              <button type="button" className="btn" onClick={() => setStage({ name: 'choose' })}>Cancel</button>
              <button type="button" className="btn primary" disabled={!chosenItems.length && !selected.size} onClick={() => run(plan, dupItems)}>Import</button>
            </div>
          </>
        );
      })()}
      {stage.name === 'importing' && <p role="status"><span className="spinner" aria-hidden="true" /> {stage.message}</p>}
      {stage.name === 'done' && (
        <>
          {stage.summary.map((s) => <p key={s}>{s}</p>)}
          {stage.failures.length > 0 && (
            <div className="save-error" role="alert">
              <p>Some artwork was not uploaded. Open it in the project’s Artwork tab and use Replace image, or upload it again there.</p>
              <ul>{stage.failures.map((f) => <li key={f}>{f}</li>)}</ul>
            </div>
          )}
          <button type="button" className="btn" onClick={() => setStage({ name: 'choose' })}>Done</button>
        </>
      )}
    </section>
  );
}
