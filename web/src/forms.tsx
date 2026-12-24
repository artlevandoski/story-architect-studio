import { useEffect, useRef, useState, type FormEvent } from 'react';
import { QUEUED, useResource, useStudio, useWrite } from './data';
import { deviceZone } from './api';
import { captureDraft, deviceProfile, markUnsaved } from './device';
import { newId } from '../../shared/ids';
import { addDays, localDateOf } from '../../shared/dates';
import { workDay } from '../../shared/journal';
import { looksLikeLink } from '../../shared/links';
import { TEMPLATES } from '../../shared/templates';
import { customTypes, isBuiltInType, MAX_TYPE_LENGTH, typeColor } from '../../shared/projectTypes';
import {
  APPROVAL_LABELS, DECISION_STATES, EVENT_KINDS, EVENT_KIND_LABELS, MAX_COMMIT_LENGTH, MAX_DETAILS_LENGTH, MAX_FULL_NOTE_LENGTH, MAX_NEXT_ACTION_LENGTH,
  PRIORITIES, PROJECT_STATES, PROJECT_STATE_LABELS, PROJECT_TYPES, TASK_TYPES, TASK_TYPE_LABELS,
  type CalendarEvent, type Item, type JournalEntry, type Project, type Task,
} from '../../shared/types';
import { Icon, SaveError, formatDate } from './ui';
import { RepeatFields } from './calendarForms';
import { ArtworkUpload, checkImageFile, prepareImage, uploadErrorText, type PreparedImage } from './media';
import { parseTags } from './items';
import { TrashButton } from './trash';
import { NameField, NextActionFields, nextFields } from './projectForms';

const NEW_TYPE = '__new';

/** The project Type menu: built-in types, custom types in use, and "New custom type…". The color follows the type. */
export function TypeField({ id, value, onChange }: { id: string; value: string; onChange: (type: string) => void }) {
  const projects = useResource<Project[]>('/projects');
  const custom = customTypes(projects.data ?? []);
  const listed = isBuiltInType(value) || custom.includes(value);
  const [writing, setWriting] = useState(false);
  const yours = !listed && value && !writing ? [...custom, value].sort((a, b) => a.localeCompare(b)) : custom;
  return (
    <div className="type-field">
      <label className="field" htmlFor={id}>
        <span className="type-label">Type <span className="swatch" style={{ background: typeColor(value || 'General') }} aria-hidden="true" /></span>
        <select id={id} value={writing ? NEW_TYPE : value} aria-describedby={`${id}-help`} onChange={(e) => {
          if (e.target.value === NEW_TYPE) { setWriting(true); onChange(''); } else { setWriting(false); onChange(e.target.value); }
        }}>
          {PROJECT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          {yours.length > 0 && <optgroup label="Your types">{yours.map((t) => <option key={t} value={t}>{t}</option>)}</optgroup>}
          <option value={NEW_TYPE}>New custom type…</option>
        </select>
      </label>
      {writing && (
        <label className="field">Custom type name
          <input value={value} onChange={(e) => onChange(e.target.value)} required maxLength={MAX_TYPE_LENGTH} autoFocus placeholder="For example Podcast" />
        </label>
      )}
      <span id={`${id}-help`} className="muted small">The color follows the type.</span>
    </div>
  );
}

export function ProjectForm({ onDone }: { onDone: (p: Project) => void }) {
  const w = useWrite();
  const { ws, toast, invalidate } = useStudio();
  const [id] = useState(newId);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('');
  const [type, setType] = useState<string>('General');
  const [state, setState] = useState<string>('idea');
  const [nextAction, setNextAction] = useState('');
  const [cover, setCover] = useState<File | null>(null);
  const [coverProblem, setCoverProblem] = useState('');
  const chooseTemplate = (key: string) => {
    setTemplate(key);
    const t = TEMPLATES.find((x) => x.key === key);
    if (t) setType(t.type);
  };
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!name.trim() || coverProblem) return;
    const p = await w.run<Project>('POST', '/projects', { id, name, type, state, nextAction, template: template || undefined });
    if (!p) return;
    onDone(p);
    if (cover) {
      // The project exists already; the cover follows in the background.
      try {
        const prepared = await prepareImage(cover);
        await new ArtworkUpload(ws, prepared, { art: { projectId: p.id, title: 'Cover', cover: true, pin: true } }).run();
        invalidate();
      } catch (err) {
        toast(`Cover not uploaded: ${uploadErrorText(err)} Add it from the Artwork tab.`);
      }
    }
  };
  const chosen = TEMPLATES.find((t) => t.key === template);
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoFocus /></label>
      <label className="field">Template <span className="muted">(optional)</span>
        <select value={template} onChange={(e) => chooseTemplate(e.target.value)}>
          <option value="">No template</option>
          {TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
      </label>
      {chosen && (
        <p className="muted small">{chosen.description} Adds {chosen.notes.map((n) => n.title).join(' and ')}, {chosen.tasks.length} starter {chosen.tasks.length === 1 ? 'task' : 'tasks'} and a next action. These are copied once and are yours to edit.</p>
      )}
      <div className="two">
        <TypeField id="new-type" value={type} onChange={setType} />
        <label className="field">Status
          <select value={state} onChange={(e) => setState(e.target.value)}>
            {PROJECT_STATES.map((s) => <option key={s} value={s}>{PROJECT_STATE_LABELS[s]}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Next action <span className="muted">(optional)</span>
        <textarea value={nextAction} onChange={(e) => setNextAction(e.target.value)} rows={2} maxLength={MAX_NEXT_ACTION_LENGTH} />
      </label>
      <label className="field">Cover image <span className="muted">(optional; PNG, JPEG, WebP or GIF up to 20 MB)</span>
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          setCover(f);
          setCoverProblem(f ? checkImageFile(f) ?? '' : '');
        }} />
      </label>
      {coverProblem && <p className="save-error" role="alert">{coverProblem}</p>}
      <p className="muted small">Use only artwork you made or have permission to use.</p>
      <SaveError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Create project'}</button>
    </form>
  );
}

export function TaskForm({ projects, defaultProjectId = '', defaultDate = '', onDone, task }: {
  /** Called with the saved task, or null when it was kept on this device to send later. */
  projects: Project[]; defaultProjectId?: string; defaultDate?: string; onDone: (t: Task | null) => void;
  /** When given, the form edits this task instead of creating one. */
  task?: Task;
}) {
  const { today } = useStudio();
  const w = useWrite();
  const [id] = useState(newId);
  const [title, setTitle] = useState(task?.title ?? '');
  const [projectId, setProjectId] = useState(task ? task.projectId ?? '' : defaultProjectId);
  const [dueDate, setDueDate] = useState(task ? task.dueDate ?? '' : defaultDate || today);
  const [priority, setPriority] = useState<string>(task?.priority ?? 'normal');
  const [recurrence, setRecurrence] = useState<string | null>(task?.recurrence ?? null);
  const [type, setType] = useState<string>(task?.type ?? 'todo');
  const [details, setDetails] = useState(task?.details ?? '');
  const conflict = w.error?.code === 'conflict' ? (w.error.current as Task | undefined) : undefined;
  const submit = async (e?: FormEvent, revision = task?.revision) => {
    e?.preventDefault();
    if (!title.trim()) return;
    const body = { title, projectId: projectId || null, dueDate: dueDate || null, priority, type, details, recurrence: dueDate ? recurrence : null };
    // Offline (or the studio unreachable), the change waits on this device
    // under the same key; a conflict found later is resolved from Sync.
    const t = task
      ? await w.runQueued<Task>('PATCH', `/tasks/${task.id}`, { ...body, revision }, `Edit task: ${title.trim()}`)
      : await w.runQueued<Task>('POST', '/tasks', { id, ...body }, `New task: ${title.trim()}`);
    if (t) onDone(t === QUEUED ? null : t);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">Task<input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} autoFocus /></label>
      <div className="two">
        <label className="field">Type
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {TASK_TYPES.map((t) => <option key={t} value={t}>{TASK_TYPE_LABELS[t]}</option>)}
          </select>
        </label>
        <label className="field">Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Unassigned</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Details <span className="muted">(optional)</span><textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} maxLength={MAX_DETAILS_LENGTH} /></label>
      <div className="two">
        <label className="field">Due date<input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
        <label className="field">Priority
          <select value={priority} onChange={(e) => setPriority(e.target.value)}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}
          </select>
        </label>
      </div>
      {dueDate && <RepeatFields value={recurrence} startDate={dueDate} onChange={setRecurrence} idPrefix={'task-' + id} />}
      {dueDate && recurrence && <p className="muted small">One task record; each occurrence is checked off on its own. The due date is the first occurrence.</p>}
      {conflict && (
        <div className="conflict" role="alert">
          <p><strong>This task changed elsewhere.</strong> Saved: “{conflict.title}”, {conflict.dueDate ?? 'no date'}, {conflict.completedAt ? 'done' : 'open'}. Your changes are still in the form.</p>
          <button type="button" className="btn primary" onClick={() => submit(undefined, conflict.revision)}>Save my changes over it</button>
        </div>
      )}
      <SaveError error={conflict ? null : w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : task ? 'Save task' : 'Add task'}</button>
      {task && <TrashButton what="item" id={task.id} title={task.title} onDone={() => onDone(null)} />}
    </form>
  );
}

/**
 * Quick capture. Text is accepted immediately; the destination is optional and
 * defaults to Unassigned (the Inbox). Unsent text is kept as a draft on this
 * device until it is saved.
 */
export function CaptureForm({ projects, compact = false, autoFocus = false, onSaved }: {
  projects: Project[]; compact?: boolean; autoFocus?: boolean; onSaved?: (item: Item) => void;
}) {
  const { toast } = useStudio();
  const w = useWrite();
  const [text, setText] = useState(captureDraft.load);
  const [projectId, setProjectId] = useState('');
  const idRef = useRef(newId());
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'queued' | 'failed'>('idle');
  // Personal devices keep the draft; restricted devices warn before leaving instead.
  const guardId = useRef(newId()).current;
  useEffect(() => {
    captureDraft.save(text);
    markUnsaved(guardId, !!text.trim());
  }, [text, guardId]);
  useEffect(() => () => markUnsaved(guardId, false), [guardId]);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const title = text.trim();
    if (!title) return;
    setStatus('saving');
    // A capture that is only a web link is saved as a link (host shown, opened externally).
    const asLink = looksLikeLink(title);
    const item = await w.runQueued<Item>('POST', '/items', asLink
      ? { id: idRef.current, kind: 'link', url: title, projectId: projectId || null }
      : { id: idRef.current, kind: 'idea', title, projectId: projectId || null }, `Capture: ${title.slice(0, 60)}`);
    if (item === QUEUED) {
      // Kept in the outbox under its own ID; the draft is no longer needed.
      idRef.current = newId();
      setText('');
      setStatus('queued');
    } else if (item) {
      idRef.current = newId();
      setText('');
      setStatus('saved');
      toast((asLink ? 'Link saved to ' : 'Idea saved to ') + (projectId ? 'project' : 'Inbox'));
      onSaved?.(item);
    } else setStatus('failed');
  };
  const statusText = {
    idle: '', saving: 'Saving…', saved: 'Saved', queued: 'Queued on this device. The Sync button shows when it is sent.',
    failed: deviceProfile() === 'personal' ? 'Not saved yet. Your text is kept as a draft.' : 'Not saved yet. Keep this tab open and retry.',
  }[status];
  return (
    <form className={'capture' + (compact ? ' compact' : '')} onSubmit={submit} aria-label="Capture an idea">
      {compact ? (
        <input value={text} onChange={(e) => { setText(e.target.value); setStatus('idle'); }} placeholder="Capture an idea…"
          aria-label="Idea" maxLength={500} autoFocus={autoFocus} />
      ) : (
        <textarea value={text} onChange={(e) => { setText(e.target.value); setStatus('idle'); }} placeholder="Capture an idea…"
          aria-label="Idea" maxLength={500} autoFocus={autoFocus} rows={4} />
      )}
      <div className="capture-actions">
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Destination">
          <option value="">Unassigned (Inbox)</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="btn primary" disabled={w.pending || !text.trim()}>{w.pending ? 'Saving…' : 'Save idea'}</button>
      </div>
      <p className={'capture-status ' + status} aria-live="polite">{statusText}</p>
      <SaveError error={w.error} onRetry={submit} />
    </form>
  );
}

// ---------- studio forms ----------

/** Upload artwork. The original is kept as is; a thumbnail is made on this device. */
export function ArtworkForm({ projects, defaultProjectId = '', onDone }: { projects: Project[]; defaultProjectId?: string; onDone: () => void }) {
  const { ws, invalidate, toast } = useStudio();
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [label, setLabel] = useState<'concept' | 'approved'>('concept');
  const [tags, setTags] = useState('');
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [pin, setPin] = useState(true);
  const [cover, setCover] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'preparing' | 'uploading' | 'failed'>('idle');
  const [problem, setProblem] = useState('');
  const job = useRef<ArtworkUpload | null>(null);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const choose = (f: File | null) => {
    job.current = null;
    setFile(f);
    setProblem(f ? checkImageFile(f) ?? '' : '');
    setPreviewUrl(f ? URL.createObjectURL(f) : null);
    // Only the file name (never a folder path) is offered as a title.
    if (f && !title) setTitle(f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').slice(0, 200));
  };
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!file || problem || phase === 'preparing' || phase === 'uploading') return;
    try {
      if (!job.current) {
        setPhase('preparing');
        const prepared: PreparedImage = await prepareImage(file);
        job.current = new ArtworkUpload(ws, prepared, {
          art: { projectId: projectId || null, title: title.trim() || 'Untitled artwork', caption, label, tags: parseTags(tags), pin: pin && !!projectId, cover: cover && !!projectId },
        });
      }
      setPhase('uploading');
      await job.current.run();
      invalidate();
      toast('Artwork saved');
      onDone();
    } catch (err) {
      setPhase('failed');
      setProblem(uploadErrorText(err));
    }
  };
  const busy = phase === 'preparing' || phase === 'uploading';
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">Image <span className="muted">(PNG, JPEG, WebP or GIF up to 20 MB)</span>
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" required onChange={(e) => choose(e.target.files?.[0] ?? null)} disabled={busy} />
      </label>
      {previewUrl && !checkImageFile(file!) && <img src={previewUrl} alt="Selected image preview" className="upload-preview" />}
      <label className="field">Title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} required /></label>
      <label className="field">Caption <span className="muted">(optional)</span><textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} maxLength={5000} /></label>
      <div className="two">
        <label className="field">Label
          <select value={label} onChange={(e) => setLabel(e.target.value as 'concept' | 'approved')}>
            <option value="concept">Concept</option><option value="approved">Approved</option>
          </select>
        </label>
        <label className="field">Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Unassigned (Inbox)</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Tags <span className="muted small">(separate with commas)</span><input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
      {projectId && (
        <div className="row tight wrap">
          <label className="check"><input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} /> Pin to board</label>
          <label className="check"><input type="checkbox" checked={cover} onChange={(e) => setCover(e.target.checked)} /> Use as project cover</label>
        </div>
      )}
      <p className="muted small">Use only artwork you made or have permission to use.</p>
      {problem && <p className="save-error" role="alert">{phase === 'failed' ? 'Not saved: ' : ''}{problem}</p>}
      <p className="capture-status" aria-live="polite">{phase === 'preparing' ? 'Preparing preview…' : phase === 'uploading' ? 'Uploading…' : ''}</p>
      <button className="btn primary" disabled={busy || !file || (!!problem && phase !== 'failed')}>
        {busy ? 'Saving…' : phase === 'failed' ? 'Retry upload' : 'Upload artwork'}
      </button>
    </form>
  );
}

export function LinkForm({ projects, defaultProjectId = '', onDone }: { projects: Project[]; defaultProjectId?: string; onDone: (i: Item) => void }) {
  const w = useWrite();
  const [id] = useState(newId);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [isPrivate, setPrivate] = useState(false);
  const [projectId, setProjectId] = useState(defaultProjectId);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = await w.run<Item>('POST', '/items', { id, kind: 'link', url, title: title || undefined, body, private: isPrivate, projectId: projectId || null });
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted small">Paste a Dropbox, Suno, GitHub, OneDrive, ChatGPT, Claude or other web link. The studio never opens it on the server; access stays with the original service.</p>
      <label className="field">Web address<input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={2048} placeholder="https://…" /></label>
      <label className="field">Label <span className="muted">(optional)</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} /></label>
      <label className="field">Notes <span className="muted">(optional)</span><textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={20000} /></label>
      {!defaultProjectId && (
        <label className="field">Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Unassigned (Inbox)</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <label className="check"><input type="checkbox" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} /> Private (left out of AI handoffs by default)</label>
      <SaveError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Save link'}</button>
    </form>
  );
}

/** A new note or decision. */
export function EntryForm({ kind, projectId, onDone }: { kind: 'note' | 'decision'; projectId: string; onDone: (i: Item) => void }) {
  const w = useWrite();
  const [id] = useState(newId);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tags, setTags] = useState('');
  const { session } = useStudio();
  const [decidedBy, setDecidedBy] = useState(session.user.displayName);
  const [chosen, setApproval] = useState('');
  // The owner's decisions are approved; anyone else's wait for approval.
  const mine = !decidedBy.trim() || decidedBy.trim().toLowerCase() === session.user.displayName.toLowerCase();
  const approval = chosen || (mine ? 'approved' : 'proposed');
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = await w.run<Item>('POST', '/items', {
      id, kind, title, body, tags: parseTags(tags), projectId, ...(kind === 'decision' ? { approval, decidedBy } : {}),
    });
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">{kind === 'decision' ? 'Decision' : 'Title'}<input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} /></label>
      {kind === 'decision' && <NameField id="decided-by" label="Who made it" value={decidedBy} onChange={setDecidedBy} help="Yours start as approved. An AI's start as proposed." />}
      {kind === 'decision' && (
        <label className="field">Status
          <select value={approval} onChange={(e) => setApproval(e.target.value)}>
            {DECISION_STATES.map((s) => <option key={s} value={s}>{APPROVAL_LABELS[s]}</option>)}
          </select>
        </label>
      )}
      <label className="field">{kind === 'decision' ? 'Reasoning' : 'Text'} <span className="muted small">(Markdown)</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={kind === 'note' ? 10 : 4} maxLength={20000} />
      </label>
      <label className="field">Tags <span className="muted small">(separate with commas)</span><input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
      <SaveError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : kind === 'decision' ? 'Record decision' : 'Save note'}</button>
    </form>
  );
}

/** End a work session: what got done, the next action, blockers and references. */
/** "1 h 5 min" from minutes. */
export function formatMinutes(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Minutes since an instant, refreshed every 30 seconds. */
export function useElapsed(since: string | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [since]);
  return since ? Math.max(0, Math.round((now - Date.parse(since)) / 60_000)) : null;
}

export function SessionForm({ project, lastSession, onDone }: { project: Project; lastSession: JournalEntry | null; onDone: (j: JournalEntry | null) => void }) {
  const w = useWrite();
  const elapsed = useElapsed(project.sessionStartedAt);
  const [id] = useState(newId);
  const [body, setBody] = useState('');
  const [prefilled] = useState(() => nextFields(project));
  const [plan, setPlan] = useState(prefilled);
  const [aiName, setAiName] = useState('');
  const [commit, setCommit] = useState('');
  const [fullNote, setFullNote] = useState('');
  const [blockers, setBlockers] = useState('');
  const [refs, setRefs] = useState('');
  const [clear, setClear] = useState(false);
  const cancel = useWrite();
  const { toast, today } = useStudio();
  const [workDate, setWorkDate] = useState(today);
  // The same rules as the studio's: older work only joins the journal, and the timer belongs to later work.
  const lastDay = lastSession && workDay(lastSession);
  const older = !!workDate && !!lastDay && workDate < lastDay;
  const timed = elapsed !== null && !older && !(workDate && workDate < localDateOf(new Date(project.sessionStartedAt!)));
  // The project's current next action was filled in for the latest session; it does not belong to an older one.
  const untouched = plan.action.trim() === prefilled.action && plan.steps.trim() === prefilled.steps;
  const next = older && untouched ? { action: '', steps: '' } : plan;
  const stepsAlone = !next.action.trim() && !!next.steps.trim();
  const noteTooLong = fullNote.length > MAX_FULL_NOTE_LENGTH;
  /** Ticking empties the field, ready for a new next action or none; unticking brings the text back. */
  const finish = (done: boolean) => {
    setClear(done);
    if (done && untouched) setPlan({ action: '', steps: '' });
    if (!done && !plan.action.trim() && !plan.steps.trim()) setPlan(prefilled);
  };
  const cancelSession = async () => {
    if (await cancel.run('POST', `/projects/${project.id}/session`, { action: 'cancel' })) {
      toast('Session cancelled. Nothing was saved to the journal.');
      onDone(null);
    }
  };
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = await w.runQueued<JournalEntry>('POST', `/projects/${project.id}/journal`, {
      id, kind: 'session', body, blockers, refs, workDate: workDate || null, zone: deviceZone(),
      // Older text that was not edited here is sent back as it was saved.
      ...(untouched && !older ? { nextAction: project.nextAction, nextSteps: project.nextSteps } : { nextAction: next.action, nextSteps: next.steps }),
      ...(aiName.trim() ? { aiName } : {}), ...(commit.trim() ? { commit } : {}), ...(fullNote.trim() ? { fullNote } : {}),
      ...(clear && !older ? { finishedNextAction: project.nextAction } : {}),
    },
      `End session: ${project.name}`);
    if (r) onDone(r === QUEUED ? null : r);
  };
  return (
    <form className="stack" onSubmit={submit}>
      {elapsed !== null && <p className="session-elapsed"><Icon name="clock" size={16} /> Session time: <strong>{formatMinutes(elapsed)}</strong>{timed ? ', recorded when you end the session.' : '. The timer keeps running: this work is from an earlier day.'}</p>}
      <label className="field">Work date
        <input type="date" value={workDate} max={today} onChange={(e) => setWorkDate(e.target.value)} required aria-describedby="session-date-help" />
        <span id="session-date-help" className="muted small" role="status">{older
          ? `The latest session is from ${formatDate(lastDay!)}. This one is added to the journal only; the project's Last Action and Next Action stay as they are.`
          : 'The day you did the work.'}</span>
      </label>
      <label className="field">What did you complete?
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={10000} aria-describedby={older ? undefined : 'session-body-help'} />
        {!older && <span id="session-body-help" className="muted small">Becomes “Where you left off” on the project.</span>}
      </label>
      <NextActionFields action={next.action} steps={next.steps} onChange={(action, steps) => setPlan({ action, steps })} />
      {stepsAlone && <p className="save-error" role="alert">Write the next action above its steps.</p>}
      {project.nextAction && !older && (
        <label className="check"><input type="checkbox" checked={clear} onChange={(e) => finish(e.target.checked)} /> This is done, clear it</label>
      )}
      <label className="field">Blockers <span className="muted">(optional)</span><textarea value={blockers} onChange={(e) => setBlockers(e.target.value)} rows={2} maxLength={5000} /></label>
      <label className="field">References <span className="muted">(optional)</span><textarea value={refs} onChange={(e) => setRefs(e.target.value)} rows={2} maxLength={5000} placeholder="Files, links or notes you used" /></label>
      <details className="ai-details">
        <summary>Done by an AI (optional)</summary>
        <div className="stack">
          <NameField id="session-ai" label="AI's name" value={aiName} onChange={setAiName} me={false} help="Shown on the session instead of your name." />
          <label className="field">Commit<input value={commit} onChange={(e) => setCommit(e.target.value)} maxLength={MAX_COMMIT_LENGTH} /></label>
          <label className="field">Full original note
            <textarea value={fullNote} onChange={(e) => setFullNote(e.target.value)} rows={5} aria-invalid={noteTooLong} aria-describedby="full-note-help" />
            <span id="full-note-help" className={noteTooLong ? 'save-error small' : 'muted small'}>
              {noteTooLong ? `This is ${fullNote.length.toLocaleString()} characters long. The limit is ${MAX_FULL_NOTE_LENGTH.toLocaleString()}.` : 'Kept word for word.'}
            </span>
          </label>
        </div>
      </details>
      <SaveError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending || stepsAlone || noteTooLong || (!body.trim() && !next.action.trim())}>{w.pending ? 'Saving…' : older ? 'Add to journal' : 'End session'}</button>
      {elapsed !== null && (
        <div className="session-cancel">
          <button type="button" className="btn" onClick={() => void cancelSession()} disabled={cancel.pending || w.pending}>Cancel session instead</button>
          <span className="muted small">Started by mistake? This stops the timer and saves nothing.</span>
          <SaveError error={cancel.error} />
        </div>
      )}
    </form>
  );
}

const minutesText = (m: number | null) => (m === null ? '' : String(m));

/** Edits a journal entry. A session's length can be corrected too; the project's next action is not changed. */
export function JournalEditForm({ entry, onDone }: { entry: JournalEntry; onDone: () => void }) {
  const w = useWrite();
  const { toast, today } = useStudio();
  const session = entry.kind === 'session';
  const [body, setBody] = useState(entry.body);
  const [nextAction, setNextAction] = useState(entry.nextAction ?? '');
  const [blockers, setBlockers] = useState(entry.blockers ?? '');
  const [refs, setRefs] = useState(entry.refs ?? '');
  const [aiName, setAiName] = useState(entry.aiName ?? '');
  const [commit, setCommit] = useState(entry.commit ?? '');
  const [minutes, setMinutes] = useState(minutesText(entry.durationMin));
  const savedDay = workDay(entry);
  const [workDate, setWorkDate] = useState(savedDay);
  const badMinutes = minutes.trim() !== '' && !/^\d{1,4}$/.test(minutes.trim()) || Number(minutes) > 1440;
  const empty = session ? !body.trim() && !nextAction.trim() : !body.trim();
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (badMinutes || empty) return;
    const r = await w.run('PATCH', `/journal/${entry.id}`, {
      body, nextAction, blockers, refs, revision: entry.revision,
      ...(session ? { aiName, commit, durationMin: minutes.trim() === '' ? null : Number(minutes) } : {}),
      ...(session && workDate !== savedDay ? { workDate: workDate || null } : {}),
    });
    if (r) { toast('Journal entry saved'); onDone(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">{session ? 'What did you complete?' : 'Entry'}
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={10000} autoFocus required={!session} />
      </label>
      {session && (
        <>
          <label className="field">Work date
            <input type="date" value={workDate} max={today > savedDay ? today : savedDay} onChange={(e) => setWorkDate(e.target.value)} required />
          </label>
          <label className="field">Next action
            <textarea value={nextAction} onChange={(e) => setNextAction(e.target.value)} rows={3} maxLength={MAX_NEXT_ACTION_LENGTH} aria-describedby="journal-next-help" />
            <span id="journal-next-help" className="muted small">Changes here do not change the project's Last Action or Next Action.</span>
          </label>
          <div className="two">
            <NameField id="journal-ai" label="AI's name (optional)" value={aiName} onChange={setAiName} me={false} />
            <label className="field">Commit (optional)<input value={commit} onChange={(e) => setCommit(e.target.value)} maxLength={MAX_COMMIT_LENGTH} /></label>
          </div>
          <label className="field">Length in minutes <span className="muted">(optional)</span>
            <input value={minutes} onChange={(e) => setMinutes(e.target.value)} inputMode="numeric" maxLength={4}
              aria-invalid={badMinutes} aria-describedby="journal-minutes-help" />
            <span id="journal-minutes-help" className={badMinutes ? 'save-error small' : 'muted small'}>
              {badMinutes ? 'Use a whole number from 0 to 1440, or leave it empty.' : 'Leave empty if the session was not timed.'}
            </span>
          </label>
        </>
      )}
      <label className="field">Blockers <span className="muted">(optional)</span><textarea value={blockers} onChange={(e) => setBlockers(e.target.value)} rows={2} maxLength={5000} /></label>
      <label className="field">References <span className="muted">(optional)</span><textarea value={refs} onChange={(e) => setRefs(e.target.value)} rows={2} maxLength={5000} /></label>
      {w.error?.code === 'conflict' && <p className="save-error" role="alert">This entry changed elsewhere. Close and open it again to see the latest version.</p>}
      {w.error?.code !== 'conflict' && <SaveError error={w.error} onRetry={submit} />}
      <button className="btn primary" disabled={w.pending || badMinutes || empty}>{w.pending ? 'Saving…' : 'Save'}</button>
    </form>
  );
}
