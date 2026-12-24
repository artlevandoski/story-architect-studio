import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ApiFailure } from './api';
import { AssetImage } from './media';
import type { JournalEntry, Project, Task } from '../../shared/types';
import { QUEUED, useStudio, useWrite } from './data';
import { usePendingDone } from './offline/hooks';
import { bucketTask, effectiveDue, localDateOf } from '../../shared/dates';
import { describeRule, parseRule } from '../../shared/recurrence';

// ---------- icons (simple line icons, aria-hidden; text labels always accompany them) ----------

const paths: Record<string, string> = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  projects: 'M12 3l9 5-9 5-9-5 9-5zm-9 9l9 5 9-5M3 16l9 5 9-5',
  tasks: 'M4 4h16v16H4zM8 12l3 3 5-6',
  inbox: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5V16h8v-2.5A6 6 0 0 0 12 3z',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  ai: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12l2-1-2-4-2 1-2-1V5h-4v2l-2 1-2-1-2 4 2 1v0l-2 1 2 4 2-1 2 1v2h4v-2l2-1 2 1 2-4z',
  plus: 'M12 5v14M5 12h14',
  capture: 'M4 20l4-1 11-11-3-3L5 16zM14 6l3 3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  pin: 'M9 4h6l-1 6 4 3H6l4-3zM12 13v8',
  play: 'M7 4l13 8-13 8z',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  star: 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  note: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5',
  journal: 'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12M9 8h6',
  decision: 'M12 3v18M5 7h14l-3 4 3 4H5',
  up: 'M12 19V5M5 12l7-7 7 7',
  down: 'M12 5v14M5 12l7 7 7-7',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3',
  repeat: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
  bell: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  download: 'M12 3v12M7 10l5 5 5-5M4 21h16',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  upload: 'M12 16V4M6 10l6-6 6 6M4 20h16',
  cloud: 'M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8z',
  offline: 'M3 3l18 18M8.5 8.4A5 5 0 0 0 7 18h10M17.9 17.9A4 4 0 0 0 19 10a6 6 0 0 0-8.2-5.6',
  alert: 'M12 3l10 18H2zM12 10v4M12 17h.01',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9M12 3C9.5 5.6 8.2 8.6 8.2 12s1.3 6.4 3.8 9',
};

/** Brand marks drawn filled (16 × 16), used only to label a link to that service. */
const marks: Record<string, string> = {
  github: 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z',
};

export function Icon({ name, size = 20 }: { name: keyof typeof paths | string; size?: number }) {
  if (marks[name]) {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="currentColor" className="icon">
        <path d={marks[name]} />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={name === 'more' ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round" className="icon">
      <path d={paths[name] ?? paths.star} />
    </svg>
  );
}

// ---------- states ----------

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="muted state" role="status"><span className="spinner" aria-hidden="true" /> {label}</p>;
}

export function ErrorRetry({ error, onRetry, what = 'this' }: { error: ApiFailure; onRetry: () => void; what?: string }) {
  return (
    <div className="state error" role="alert">
      <p>Could not load {what}. {error.message}</p>
      <button type="button" className="btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state empty">{children}</div>;
}

export function SaveError({ error, onRetry }: { error: ApiFailure | null; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <p className="save-error" role="alert">
      Not saved: {error.message}{' '}
      {error.retryable && onRetry && <button type="button" className="btn small" onClick={onRetry}>Retry</button>}
    </p>
  );
}

// ---------- dialog ----------

export function Dialog({ open, title, onClose, children, wide = false }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // showModal focuses the Close button; move focus to the first form field instead.
      d.querySelector<HTMLElement>('form input:not([type=radio]), form textarea, form select')?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  // The browser reports a close a moment later; by then the dialog may be open again.
  return (
    <dialog ref={ref} className={wide ? 'wide' : undefined} onClose={() => { if (!ref.current?.open) onClose(); }} aria-labelledby="dialog-title" onCancel={onClose}>
      <div className="dialog-head">
        <h2 id="dialog-title">{title}</h2>
        <button type="button" className="btn icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      </div>
      {open && children}
    </dialog>
  );
}

// ---------- project visuals ----------

/** A label that pairs the project color with its name, so color never stands alone. */
export function ProjectBadge({ project }: { project?: Project | null }) {
  if (!project) return <span className="badge"><span className="swatch unassigned" aria-hidden="true" />Unassigned</span>;
  return <span className="badge"><span className="swatch" style={{ background: project.color }} aria-hidden="true" />{project.name}</span>;
}

const typeGlyph: Record<string, string> = {
  'Video game': 'M6 9h12a4 4 0 0 1 0 8l-3-2H9l-3 2a4 4 0 0 1 0-8zM8 11v4M6 13h4M16 12h.01M18 14h.01',
  Tabletop: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  Novel: 'M4 5c3-1 6-1 8 1 2-2 5-2 8-1v14c-3-1-6-1-8 1-2-2-5-2-8-1zM12 6v14',
  Music: 'M9 18V6l10-2v12M9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM19 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  Animation: 'M4 6h16v12H4zM4 9h2M4 12h2M4 15h2M18 9h2M18 12h2M18 15h2M10 9l4 3-4 3z',
  Maker: 'M14 6l4 4-8 8H6v-4zM12 8l4 4',
  Software: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13 6l-2 12',
  Web: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
  // Custom types: a tag.
  custom: 'M3 12V4h8l10 10-8 8zM7.5 7.5h.01',
  Professional: 'M4 8h16v11H4zM9 8V5h6v3',
  General: 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7z',
};

/**
 * The project cover: the chosen artwork's current version, or a placeholder made
 * from the project color and a type glyph. Never sample or unapproved art.
 */
export function ProjectArt({ project, className = '' }: { project: Project; className?: string }) {
  if (project.coverAssetId) {
    return (
      <div className={'art has-cover ' + className} style={{ ['--pc' as string]: project.color }} aria-hidden="true">
        <AssetImage assetId={project.coverAssetId} alt="" />
      </div>
    );
  }
  return (
    <div className={'art ' + className} style={{ ['--pc' as string]: project.color }} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round">
        <path d={typeGlyph[project.type] ?? typeGlyph.custom} />
      </svg>
    </div>
  );
}

// ---------- tasks ----------

export function formatDate(date: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, opts);
}

export function dueLabel(task: Task, today: string): string {
  const due = effectiveDue(task);
  if (!due) return task.recurrence ? 'Series finished' : 'No date';
  const b = bucketTask(task, today);
  if (b === 'today') return 'Today';
  if (b === 'overdue') return 'Overdue · ' + formatDate(due);
  return formatDate(due);
}

/** "Every week on Tuesday" for a repeating task or event; null when it does not repeat. */
export function repeatText(recurrence: string | null, startDate: string | null): string | null {
  if (!recurrence || !startDate) return null;
  const r = parseRule(recurrence);
  return r.ok ? describeRule(r.rule, startDate) : 'Repeats';
}

/** When a journal entry's work was done; a session added later also says when it was added. */
export function journalWhen(j: Pick<JournalEntry, 'createdAt' | 'workDate'>): string {
  const saved = new Date(j.createdAt);
  if (!j.workDate || j.workDate === localDateOf(saved)) return saved.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const [y, m, d] = j.workDate.split('-').map(Number);
  const day = (x: Date) => x.toLocaleDateString(undefined, { dateStyle: 'medium' });
  return `${day(new Date(y!, m! - 1, d))} (added ${day(saved)})`;
}

/** A task row. Completion writes the single task record; every view refreshes from it. */
export function TaskRow({ task, projects, showProject = true, children, onEdit, compact = false }: {
  task: Task; projects: Project[]; showProject?: boolean; children?: ReactNode; onEdit?: (t: Task) => void;
  /** Checkbox and title only, for narrow calendar columns where the date is already shown. */
  compact?: boolean;
}) {
  const { today, toast } = useStudio();
  const w = useWrite();
  const project = projects.find((p) => p.id === task.projectId);
  // A repeating task completes one occurrence at a time; the record itself is shared.
  const occurrence = task.recurrence ? effectiveDue(task) : null;
  // A completion waiting in the outbox shows as chosen, marked as not yet sent.
  const pending = usePendingDone(task, occurrence);
  const done = pending ?? !!task.completedAt;
  const bucket = bucketTask(task, today);
  const repeats = repeatText(task.recurrence, task.dueDate);
  const toggle = async () => {
    if (occurrence) {
      const r = await w.runQueued('POST', `/tasks/${task.id}/occurrences`, { date: occurrence, done: !done },
        `${done ? 'Reopen' : 'Complete'}: ${task.title} (${formatDate(occurrence)})`);
      if (r && r !== QUEUED) toast(done ? `Reopened for ${formatDate(occurrence)}` : `Done for ${formatDate(occurrence)}`);
      return;
    }
    const r = await w.runQueued('PATCH', `/tasks/${task.id}`, { completed: !done, revision: task.revision },
      `${done ? 'Reopen' : 'Complete'}: ${task.title}`);
    if (r && r !== QUEUED) toast(done ? 'Task reopened' : 'Task completed');
  };
  return (
    <li className={'task' + (done ? ' done' : '')}>
      <label>
        <input type="checkbox" checked={done} disabled={w.pending || (!!task.recurrence && !occurrence)} onChange={toggle}
          aria-label={occurrence ? `${task.title}, ${formatDate(occurrence, { month: 'long', day: 'numeric' })}` : undefined} />
        <span className="task-title">{task.title}</span>
      </label>
      {!compact && <span className="task-meta">
        {showProject && <ProjectBadge project={project} />}
        {task.type === 'test' && <span className="pill">Test</span>}
        <span className={'due ' + bucket}>{done ? 'Done' : dueLabel(task, today)}</span>
        {pending !== undefined && <span className="pill waiting" title="Saved on this device, not yet sent">Waiting to send</span>}
        {task.priority === 'high' && !done && <span className="prio">High priority</span>}
        {repeats && <span className="pill repeat" title={repeats}><Icon name="repeat" size={14} /> Repeats</span>}
        {task.sourceItemId && <span className="muted small">From an idea</span>}
        {onEdit && (
          <button type="button" className="btn small icon-btn" onClick={() => onEdit(task)} aria-label={`Edit ${task.title}`}>
            <Icon name="edit" size={16} />
          </button>
        )}
      </span>}
      {!compact && task.details && (
        <details className="task-details">
          <summary aria-label={`Details of ${task.title}`}>Details</summary>
          <p className="pre">{task.details}</p>
        </details>
      )}
      {children}
      <SaveError error={w.error} onRetry={toggle} />
    </li>
  );
}

/** Confirms before an action. Used sparingly, for removals. */
export function useConfirm() {
  const [state, setState] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null);
  const ask = (message: string) => new Promise<boolean>((resolve) => setState({ message, resolve }));
  const close = (ok: boolean) => { state?.resolve(ok); setState(null); };
  const element = (
    <Dialog open={!!state} title="Please confirm" onClose={() => close(false)}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); close(true); }}>
        <p>{state?.message}</p>
        <div className="row end">
          <button type="button" className="btn" onClick={() => close(false)}>Cancel</button>
          <button className="btn primary">Continue</button>
        </div>
      </form>
    </Dialog>
  );
  return { ask, element };
}

/**
 * Keeps the keyboard's place when the row it is on goes away, for example after
 * a question is answered: focus moves to the next row, or to the page's main heading.
 * Give ref to the row and call acted() when one of its buttons starts something.
 */
export function useKeepFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const used = useRef(false);
  useLayoutEffect(() => {
    const row = ref.current;
    return () => {
      const at = document.activeElement;
      // A button turned off while saving has already lost focus to the page.
      if (!row || !(row.contains(at) || (used.current && (!at || at === document.body)))) return;
      const beside = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector<HTMLElement>('button');
      setTimeout(() => {
        const to = beside?.isConnected ? beside : document.querySelector<HTMLElement>('#next-h, main h2');
        if (to && to !== beside) to.tabIndex = -1;
        to?.focus();
      });
    };
  }, []);
  return { ref, acted: () => { used.current = true; } };
}
