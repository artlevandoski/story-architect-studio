import { useState } from 'react';
import { useStudio } from '../data';
import { api, ApiFailure } from '../api';
import { newId } from '../../../shared/ids';
import { buildIcs, parseIcs, MAX_ICS_BYTES, type IcsEvent, type IcsPlan, type IcsTask } from '../../../shared/ics';
import type { CalendarEvent, Project, Task } from '../../../shared/types';
import { deviceZone } from '../calendarForms';
import { formatDate } from '../ui';

const CHUNK = 100;

type Stage =
  | { name: 'idle' }
  | { name: 'reading' }
  | { name: 'preview'; plan: IcsPlan; fresh: { events: IcsEvent[]; tasks: IcsTask[] }; same: number; differs: string[] }
  | { name: 'importing'; done: number; total: number }
  | { name: 'done'; lines: string[] }
  | { name: 'failed'; message: string };

const sameEvent = (a: IcsEvent, b: CalendarEvent) =>
  a.title === b.title && a.allDay === b.allDay && a.startAt === b.startAt && a.endAt === b.endAt && a.startDate === b.startDate &&
  a.endDate === b.endDate && (a.recurrence ?? null) === (b.recurrence ?? null) && a.exdates.join() === b.exdates.join();
const sameTask = (a: IcsTask, b: Task) => a.title === b.title && a.dueDate === b.dueDate && (a.recurrence ?? null) === (b.recurrence ?? null);

/** Calendar export and import (ICS). Nothing is written until the preview is confirmed. */
export function CalendarFiles({ projectId, projects }: { projectId?: string; projects: Project[] }) {
  const { ws, invalidate, toast } = useStudio();
  const [stage, setStage] = useState<Stage>({ name: 'idle' });
  const [exporting, setExporting] = useState(false);
  const [target, setTarget] = useState<string>(projectId ?? 'file');
  const project = projects.find((p) => p.id === projectId);

  const exportFile = async () => {
    setExporting(true);
    try {
      const data = await api.get<{ events: CalendarEvent[]; tasks: Task[] }>(`/api/w/${ws}/calendar/export${projectId ? `?project=${projectId}` : ''}`);
      const text = buildIcs(data);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
      const name = (project?.name ?? 'studio').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'studio';
      a.download = `${name}-calendar-${new Date().toISOString().slice(0, 10)}.ics`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast(`Exported ${data.events.length} ${data.events.length === 1 ? 'event' : 'events'} and ${data.tasks.length} dated ${data.tasks.length === 1 ? 'task' : 'tasks'}`);
    } catch (e) {
      toast('Export failed: ' + (e instanceof Error ? e.message : 'unknown error'));
    } finally {
      setExporting(false);
    }
  };

  const choose = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_ICS_BYTES) return setStage({ name: 'failed', message: 'This file is larger than 5 MB.' });
    setStage({ name: 'reading' });
    try {
      const plan = await parseIcs(await file.text(), deviceZone());
      const check = await api.query<{ events: CalendarEvent[]; tasks: Task[] }>(`/api/w/${ws}/calendar/import/check`, {
        eventIds: plan.events.map((e) => e.id), taskIds: plan.tasks.map((t) => t.id),
      });
      const evById = new Map(check.events.map((e) => [e.id, e]));
      const taskById = new Map(check.tasks.map((t) => [t.id, t]));
      const differs: string[] = [];
      let same = 0;
      for (const e of plan.events) { const cur = evById.get(e.id); if (cur) { if (sameEvent(e, cur)) same++; else differs.push(e.title); } }
      for (const t of plan.tasks) { const cur = taskById.get(t.id); if (cur) { if (sameTask(t, cur)) same++; else differs.push(t.title); } }
      setStage({
        name: 'preview', plan, same, differs,
        fresh: { events: plan.events.filter((e) => !evById.has(e.id)), tasks: plan.tasks.filter((t) => !taskById.has(t.id)) },
      });
    } catch (e) {
      setStage({ name: 'failed', message: e instanceof Error ? e.message : 'The file could not be read.' });
    }
  };

  const commit = async (fresh: { events: IcsEvent[]; tasks: IcsTask[] }) => {
    const assign = (pid: string | null) => (target === 'file' ? pid : target === 'none' ? null : target);
    const events = [...fresh.events].sort((a, b) => Number(!!a.seriesId) - Number(!!b.seriesId))
      .map((e) => ({ ...e, projectId: e.seriesId ? null : assign(e.projectId) }));
    // Edited occurrences follow their series' project on the server.
    const tasks = fresh.tasks.map((t) => ({ ...t, projectId: assign(t.projectId) }));
    const batches: { events: unknown[]; tasks: unknown[] }[] = [];
    for (let i = 0; i < events.length; i += CHUNK) batches.push({ events: events.slice(i, i + CHUNK), tasks: [] });
    for (let i = 0; i < tasks.length; i += CHUNK) batches.push({ events: [], tasks: tasks.slice(i, i + CHUNK) });
    const total = events.length + tasks.length;
    let done = 0, createdEvents = 0, createdTasks = 0, skipped = 0, cleared = 0;
    setStage({ name: 'importing', done, total });
    try {
      for (const b of batches) {
        const r = await api.write<{ createdEvents: number; createdTasks: number; skipped: number; projectsCleared: number }>(
          'POST', `/api/w/${ws}/calendar/import/commit`, b, newId());
        createdEvents += r.createdEvents; createdTasks += r.createdTasks; skipped += r.skipped; cleared += r.projectsCleared;
        done += b.events.length + b.tasks.length;
        setStage({ name: 'importing', done, total });
      }
      invalidate();
      setStage({
        name: 'done', lines: [
          `${createdEvents} ${createdEvents === 1 ? 'event' : 'events'} and ${createdTasks} ${createdTasks === 1 ? 'task' : 'tasks'} added.`,
          skipped ? `${skipped} already in your studio and left as they are.` : '',
          cleared ? `${cleared} named a project that is not in this studio, so ${cleared === 1 ? 'it was' : 'they were'} added as personal.` : '',
        ].filter(Boolean),
      });
    } catch (e) {
      invalidate();
      const msg = e instanceof ApiFailure ? e.message : 'The import stopped.';
      setStage({ name: 'failed', message: `${msg} ${done} of ${total} were saved. Choose the file again to continue; saved items will be skipped.` });
    }
  };

  return (
    <div className="stack calendar-files">
      <section className="stack">
        <h3>Export</h3>
        <p className="muted small">
          {project ? `Downloads ${project.name}'s events and dated tasks` : 'Downloads every event and dated task, including personal ones,'} as an .ics file for Google Calendar,
          Apple Calendar or Outlook. Repeat rules, cancelled and edited occurrences, time zones and reminders are kept.
        </p>
        <button type="button" className="btn" onClick={exportFile} disabled={exporting}>{exporting ? 'Preparing…' : 'Export calendar file'}</button>
      </section>
      <section className="stack">
        <h3>Import</h3>
        <p className="muted small">Choose an .ics file. You will see what will be added before anything is saved. Importing the same file again does not create duplicates.</p>
        <label className="btn file-btn">Choose calendar file
          <input type="file" accept=".ics,text/calendar" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {stage.name === 'reading' && <p role="status">Reading the file…</p>}
        {stage.name === 'failed' && <p className="save-error" role="alert">{stage.message}</p>}
        {stage.name === 'importing' && <p role="status">Importing… {stage.done} of {stage.total}</p>}
        {stage.name === 'done' && <div role="status">{stage.lines.map((l) => <p key={l}>{l}</p>)}</div>}
        {stage.name === 'preview' && <Preview stage={stage} projects={projects} target={target} setTarget={setTarget}
          onCancel={() => setStage({ name: 'idle' })} onImport={() => commit(stage.fresh)} />}
      </section>
    </div>
  );
}

function Preview({ stage, projects, target, setTarget, onCancel, onImport }: {
  stage: Extract<Stage, { name: 'preview' }>; projects: Project[]; target: string; setTarget: (v: string) => void;
  onCancel: () => void; onImport: () => void;
}) {
  const { plan, fresh, same, differs } = stage;
  const adds = fresh.events.length + fresh.tasks.length;
  const when = (e: IcsEvent) => e.allDay ? formatDate(e.startDate!) : new Date(e.startAt!).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="stack import-preview" aria-live="polite">
      <p><strong>{adds}</strong> to add: {fresh.events.length} {fresh.events.length === 1 ? 'event' : 'events'}
        {fresh.events.some((e) => e.recurrence) && ` (${fresh.events.filter((e) => e.recurrence).length} repeating)`} and {fresh.tasks.length} {fresh.tasks.length === 1 ? 'task' : 'tasks'}.</p>
      {same > 0 && <p className="muted small">{same} already in your studio, unchanged. They will be skipped.</p>}
      {differs.length > 0 && (
        <details className="conflict"><summary>{differs.length} already in your studio but different here. Your studio's version is kept.</summary>
          <ul>{differs.slice(0, 30).map((t, i) => <li key={i}>{t}</li>)}</ul>
        </details>
      )}
      {plan.skipped.length > 0 && (
        <details><summary>{plan.skipped.length} cannot be imported</summary>
          <ul>{plan.skipped.slice(0, 50).map((s, i) => <li key={i}><strong>{s.title}</strong>: {s.reason}</li>)}</ul>
        </details>
      )}
      {plan.ignored.length > 0 && (
        <details><summary>Some fields are left out</summary>
          <ul>{plan.ignored.map((x) => <li key={x.field}>{x.field} ({x.count}): {x.reason}</li>)}</ul>
        </details>
      )}
      {plan.warnings.map((w) => <p key={w} className="muted small">{w}</p>)}
      {adds > 0 && (
        <>
          <details><summary>Show what will be added</summary>
            <ul>
              {fresh.events.slice(0, 100).map((e) => <li key={e.id}>{e.title} · {e.seriesId ? `edited occurrence (${e.originalDate})` : when(e)}{e.recurrence ? ' · repeats' : ''}</li>)}
              {fresh.tasks.slice(0, 100).map((t) => <li key={t.id}>Task: {t.title} · due {formatDate(t.dueDate)}</li>)}
            </ul>
          </details>
          <label className="field">Project for added items
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="file">As in the file (personal if the project is not here)</option>
              <option value="none">Personal / unassigned</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </>
      )}
      <div className="row end">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn primary" onClick={onImport} disabled={adds === 0}>{adds === 0 ? 'Nothing to add' : `Import ${adds}`}</button>
      </div>
    </div>
  );
}
