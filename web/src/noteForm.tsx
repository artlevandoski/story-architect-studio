// "Paste an AI note" in Log work: paste a note, choose a file or drop one in, check what it would
// change, then save all of it or nothing. Reading happens on this device; no AI
// is needed or contacted.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { api, ApiFailure } from './api';
import { useResource, useStudio, useWrite } from './data';
import { ErrorRetry, Icon, Loading, SaveError, formatDate } from './ui';
import { Link } from './router';
import { TimeSpent, useTimeSpent } from './timeSpent';
import { newId } from '../../shared/ids';
import { parseAiNote, possibleSecrets, type AiNote } from '../../shared/aiNote';
import {
  alreadyThere, canFinish, finishedMatches, isOlder, matchProject, newEntries, projectChanges, type NewEntry, type NewKind,
} from '../../shared/noteReview';
import { joinNextAction, splitNextAction } from '../../shared/nextAction';
import {
  MAX_COMMIT_LENGTH, MAX_DETAILS_LENGTH, MAX_FULL_NOTE_LENGTH, MAX_LAST_ACTION_LENGTH, MAX_NAME_LENGTH, MAX_NEXT_ACTION_LENGTH, MAX_QUESTION_LENGTH,
  MAX_STANDING_LENGTH, TASK_TYPES, TASK_TYPE_LABELS,
  type AiSession, type AiSessionNote, type NoteCheck, type NoteDuplicate, type NoteSaved, type Project, type ProjectDetail, type Standing, type TaskType,
} from '../../shared/types';

const FILE = /\.(md|markdown|txt)$/i;
const MAX_FILE_BYTES = 2_000_000;
const MAX_JOURNAL = 10_000;
const count = (n: number) => n.toLocaleString();
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** The text of a file, including those Windows saves as UTF-16 or in its older encoding. */
async function readText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** A heading that takes focus when its step appears, so keyboard and screen reader users land there. */
function StepHeading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return <h3 ref={ref} tabIndex={-1} className="step-heading">{children}</h3>;
}

type Step = { name: 'paste' } | { name: 'review' } | { name: 'saved'; project: Project; saved: NoteSaved; what: string[] };

export function AddNote({ project, shown, onChecking, onDone }: { project: Project; shown: boolean; onChecking: (v: boolean) => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [step, setStep] = useState<Step>({ name: 'paste' });
  useEffect(() => onChecking(step.name !== 'paste'), [step.name, onChecking]);
  if (step.name === 'saved') {
    return <Saved here={project} {...step} onUndone={() => setStep({ name: 'paste' })} onDone={onDone} />;
  }
  if (step.name === 'review') {
    return <Review text={text} here={project} onBack={() => setStep({ name: 'paste' })} onSaved={(p, saved, what) => setStep({ name: 'saved', project: p, saved, what })} />;
  }
  return <Paste shown={shown} text={text} onText={setText} onNext={() => setStep({ name: 'review' })} />;
}

/** From the start of a connected AI's session to its note, at most a day. The studio counts the same way. */
const sessionMinutes = (s: AiSession): number | null => (s.startedAt && s.sentAt
  ? Math.min(1440, Math.max(0, Math.round((Date.parse(s.sentAt) - Date.parse(s.startedAt)) / 60_000))) : null);

/** A note a connected AI sent: straight to the review, and Undo puts it back in line. */
export function IncomingNote({ session, project, onDone }: { session: AiSession; project: Project; onDone: () => void }) {
  const loaded = useResource<AiSessionNote>(`/ai-sessions/${session.id}`);
  const [step, setStep] = useState<Step>({ name: 'review' });
  const w = useWrite();
  const { toast, ws, invalidate } = useStudio();
  const setAside = async () => {
    if (!await w.run('POST', `/ai-sessions/${session.id}/discard`, {})) return;
    toast('Note set aside. Nothing was changed.', { label: 'Undo', run: () => {
      api.write('POST', `/api/w/${ws}/ai-sessions/${session.id}/discard`, { undo: true }, newId()).then(invalidate, () => toast('The note could not be brought back.'));
    } });
    onDone();
  };
  if (step.name === 'saved') return <Saved here={project} {...step} onUndone={() => setStep({ name: 'review' })} onDone={onDone} />;
  if (!loaded.data) return loaded.error ? <ErrorRetry error={loaded.error} onRetry={loaded.reload} what="the note" /> : <Loading />;
  if (!loaded.data.note) return <p>This note is no longer kept here.</p>;
  return (
    <>
      <Review text={loaded.data.note} here={project} aiSessionId={session.id} minutes={sessionMinutes(session)} onSaved={(p, saved, what) => setStep({ name: 'saved', project: p, saved, what })}
        other={<button type="button" className="btn" onClick={() => void setAside()} disabled={w.pending}>Set aside without adding</button>} />
      <SaveError error={w.error} onRetry={setAside} />
    </>
  );
}

function Paste({ shown, text, onText, onNext }: { shown: boolean; text: string; onText: (t: string) => void; onNext: () => void }) {
  const [file, setFile] = useState('');
  const [problem, setProblem] = useState('');
  const [over, setOver] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (shown) field.current?.focus(); }, [shown]);
  useEffect(() => {
    // A file dropped beside the box must not make the browser leave the studio.
    const stop = (e: Event) => e.preventDefault();
    addEventListener('dragover', stop);
    addEventListener('drop', stop);
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop); };
  }, []);
  const read = async (f: File | undefined) => {
    if (!f) return;
    setFile('');
    if (!FILE.test(f.name)) { setProblem(`“${f.name}” is not a .md or .txt file.`); return; }
    if (f.size > MAX_FILE_BYTES) { setProblem(`“${f.name}” is too large for a note.`); return; }
    try {
      onText(await readText(f));
      setProblem('');
      setFile(f.name);
    } catch { setProblem(`“${f.name}” could not be read.`); }
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (e.dataTransfer.files.length > 1) { setProblem('Drop one file at a time.'); return; }
    void read(e.dataTransfer.files[0]);
  };
  const tooLong = text.length > MAX_FULL_NOTE_LENGTH;
  return (
    <form className={'stack note-drop' + (over ? ' over' : '')} onSubmit={(e) => { e.preventDefault(); onNext(); }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }} onDrop={drop}>
      <label className="field">The AI's note
        <textarea ref={field} value={text} onChange={(e) => { onText(e.target.value); setFile(''); }} rows={12} aria-invalid={tooLong} aria-describedby="note-help"
          placeholder="Paste the whole note here, or drop a file" />
      </label>
      <p id="note-help" className="muted small">You see every change before anything is saved. The note is read on this device and is never sent to an AI.</p>
      <div className="row tight wrap">
        <label className="btn file-btn"><Icon name="upload" size={18} /> Choose a .md or .txt file
          <input type="file" accept=".md,.markdown,.txt,text/plain,text/markdown" className="sr-only" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        <span className="muted small" role="status">{file && `Read ${file}`}</span>
      </div>
      {problem && <p className="save-error" role="alert">{problem}</p>}
      {tooLong && <p className="save-error" role="alert">This note is {count(text.length)} characters long. The limit is {count(MAX_FULL_NOTE_LENGTH)}. Shorten it or split it in two: nothing is ever cut for you.</p>}
      <button className="btn primary" disabled={!text.trim() || tooLong}>Review note</button>
    </form>
  );
}

function Review({ text, here, onBack, other, aiSessionId, minutes = null, onSaved }: {
  /** What to offer besides adding: going back to a pasted text, or something else for one that was sent. */
  text: string; here: Project; onBack?: () => void; other?: ReactNode; aiSessionId?: string; minutes?: number | null; onSaved: (p: Project, s: NoteSaved, what: string[]) => void;
}) {
  const [note] = useState(() => parseAiNote(text));
  const all = useResource<Project[]>(note ? '/projects' : null);
  const match = note && all.data ? matchProject(note, here, all.data) : null;
  const [chosen, setChosen] = useState('');
  const back = other ?? <button type="button" className="btn" onClick={onBack}><Icon name="left" size={16} /> Back to the note</button>;

  if (!note) {
    return (
      <div className="stack">
        <StepHeading>No summary found</StepHeading>
        <p>This text has no “Studio summary” block, so the studio will not guess what it means. You can keep it as a plain journal entry in <strong>{here.name}</strong>. Nothing else would change.</p>
        <PlainEntry text={text} project={here} aiSessionId={aiSessionId} onSaved={onSaved} />
        {back}
      </div>
    );
  }
  if (!match) return all.error ? <div className="stack"><ErrorRetry error={all.error} onRetry={all.reload} what="your projects" />{back}</div> : <Loading />;

  const list = all.data!;
  const target = match.kind === 'here' ? here : list.find((p) => p.id === chosen);
  return (
    <div className="stack">
      <StepHeading>Check what will change</StepHeading>
      {match.kind === 'here' && <p>For <strong>{here.name}</strong>.{!match.named && !aiSessionId && ' The note names no project.'}</p>}
      {match.kind === 'other' && (
        <fieldset className="conflict">
          <legend className="sr-only">Which project is this note for?</legend>
          <p><strong>This note is for “{match.project.name}”</strong>, and you opened it from “{here.name}”. Which project should get it?</p>
          {[match.project, here].map((p) => (
            <label key={p.id} className="check"><input type="radio" name="note-project" checked={chosen === p.id} onChange={() => setChosen(p.id)} /> {p.name}</label>
          ))}
        </fieldset>
      )}
      {match.kind === 'unknown' && (
        <div className="conflict">
          <p><strong>This note names “{match.name}”</strong>, which {note.project && list.filter((p) => p.name.toLowerCase() === note.project!.toLowerCase()).length > 1 ? 'is the name of several projects' : 'is not a project in your studio'}. Choose where it belongs. No project is created.</p>
          <label className="field">Project
            <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose a project</option>
              {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
      )}
      {target && <Changes key={target.id} text={text} note={note} target={target} aiSessionId={aiSessionId} minutes={minutes} onSaved={onSaved} />}
      {back}
    </div>
  );
}

interface Loaded { check: NoteCheck; detail: ProjectDetail }
/** The project as it is now, with the version to save against. The version is read first, so a change in between is caught. */
function useLatest(projectId: string, text: string, body: string, workDate: string | null) {
  const { ws } = useStudio();
  const [state, setState] = useState<{ data?: Loaded; error?: ApiFailure }>({});
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const check = await api.query<NoteCheck>(`/api/w/${ws}/projects/${projectId}/notes/check`, { note: text, body, ...(workDate ? { workDate } : {}) });
        const detail = await api.get<ProjectDetail>(`/api/w/${ws}/projects/${projectId}`, { fresh: true });
        if (live) setState({ data: { check, detail } });
      } catch (e) {
        if (live) setState((s) => ({ ...s, error: e instanceof ApiFailure ? e : new ApiFailure(0, 'error', 'The project could not be read.') }));
      }
    })();
    return () => { live = false; };
  }, [ws, projectId, text, body, workDate, nonce]);
  return { ...state, reload: () => { setState((s) => ({ data: s.data })); setNonce((n) => n + 1); } };
}

function Duplicate({ d }: { d: NoteDuplicate }) {
  return (
    <div className="conflict" role="alert">
      <p><strong>This note was already added</strong> to “{d.projectName}” ({d.workDate ? `work date ${formatDate(d.workDate, { dateStyle: 'medium' })}, ` : ''}saved {new Date(d.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}). It will not be added again.</p>
      <Link to={`/projects/${d.projectId}?tab=Journal`}>Open its journal</Link>
    </div>
  );
}

function SecretsWarning({ text, agreed, onAgree }: { text: string; agreed: boolean; onAgree: (v: boolean) => void }) {
  const [found] = useState(() => possibleSecrets(text));
  if (!found.length) return null;
  return (
    <div className="conflict" role="alert">
      <p><strong>This note may hold a password or key.</strong> The whole note is kept in your journal, backups and exports. Go back and remove it first if it is real.</p>
      <ul>{found.slice(0, 5).map((f) => <li key={f.line}>Line {f.line}: {f.what} ({f.shown})</li>)}{found.length > 5 && <li>and {found.length - 5} more</li>}</ul>
      <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => onAgree(e.target.checked)} /> I checked. Save the note as it is.</label>
    </div>
  );
}
const hasSecrets = (text: string) => possibleSecrets(text).length > 0;

function PlainEntry({ text, project, aiSessionId, onSaved }: { text: string; project: Project; aiSessionId?: string; onSaved: (p: Project, s: NoteSaved, what: string[]) => void }) {
  const w = useWrite();
  const long = text.trim().length > MAX_JOURNAL;
  const body = long ? text.trim().slice(0, 1000).replace(/\s+\S*$/, '') + ' …' : text.trim();
  const latest = useLatest(project.id, text, '', null);
  const [id] = useState(newId);
  const [agreed, setAgreed] = useState(false);
  const [risky] = useState(() => hasSecrets(text));
  const duplicate = latest.data?.check.duplicate ?? (w.error?.code === 'duplicate_note' ? w.error.current as NoteDuplicate : null);
  const save = async () => {
    const r = await w.run<NoteSaved>('POST', `/projects/${project.id}/notes`, { id, kind: 'entry', note: text, body, version: latest.data!.check.version, ...(aiSessionId ? { aiSessionId } : {}) });
    if (r) onSaved(project, r, ['1 journal entry']);
  };
  const stale = w.error?.code === 'conflict';
  if (duplicate) return <Duplicate d={duplicate} />;
  return (
    <>
      {long && <p className="muted small">This text is {count(text.trim().length)} characters long. The journal shows how it begins, and “Open full note” shows all of it.</p>}
      <SecretsWarning text={text} agreed={agreed} onAgree={setAgreed} />
      {latest.error && <ErrorRetry error={latest.error} onRetry={latest.reload} what="the project" />}
      {stale ? <p className="save-error" role="alert">The project changed a moment ago. <button type="button" className="btn small" onClick={() => { w.clearError(); latest.reload(); }}>Try again</button></p>
        : <SaveError error={w.error} onRetry={save} />}
      <button type="button" className="btn primary" onClick={() => void save()} disabled={w.pending || !latest.data || stale || (risky && !agreed)}>{w.pending ? 'Saving…' : 'Save as a plain journal entry'}</button>
    </>
  );
}

const KIND_TITLES: Record<NewKind, string> = { task: 'New tasks', question: 'New questions', decision: 'New decisions', idea: 'New ideas' };
const standingText = (s: Standing | null) => (s
  ? [['Works', s.works], ['Half done', s.halfDone], ['Broken', s.broken]].map(([k, v]) => `${k}: ${v ? (v.includes('\n') ? '\n' + v : v) : 'nothing listed'}`).join('\n')
    + `\n(${formatDate(s.date, { dateStyle: 'medium' })}${s.by ? `, ${s.by}` : ''})` : '');

function Changes({ text, note, target, aiSessionId, minutes, onSaved }: {
  text: string; note: AiNote; target: Project; aiSessionId?: string; minutes: number | null; onSaved: (p: Project, s: NoteSaved, what: string[]) => void;
}) {
  // A note from a connection already belongs to a project, so it need not name one.
  const missing = note.missing.filter((m) => !aiSessionId || !['Project', 'Studio ID'].includes(m));
  const w = useWrite();
  const { today, session } = useStudio();
  const future = !!note.workDate && note.workDate > today;
  const [workDate, setWorkDate] = useState(note.workDate && !future ? note.workDate : today);
  const time = useTimeSpent(minutes);
  const [entries, setEntries] = useState<NewEntry[]>(() => newEntries(note));
  // Only what the owner touched; everything else follows the latest state of the project.
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [refreshed, setRefreshed] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [risky] = useState(() => hasSecrets(text));
  const ids = useRef<Record<string, string>>({});
  const idOf = (key: string) => (ids.current[key] ??= newId());

  // Texts longer than a field takes are shortened there and said so; the full note keeps them.
  const shortened: string[] = [];
  const fit = (name: string, v: string | null, max: number): string => {
    if (!v || v.length <= max) return v ?? '';
    shortened.push(name);
    return v.slice(0, max - 2).replace(/\s+\S*$/, '') + ' …';
  };
  const done = fit('Done this session', note.done ?? note.whereItStands, MAX_JOURNAL);
  const aiName = fit('AI', note.aiName, MAX_NAME_LENGTH);
  const commit = fit('Commit', note.commit, MAX_COMMIT_LENGTH);
  const journalNext = fit('Next action', note.nextAction && joinNextAction(note.nextAction, note.steps), MAX_NEXT_ACTION_LENGTH);

  const latest = useLatest(target.id, text, done, workDate);
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (refreshed) heading.current?.focus(); }, [refreshed, latest.data]);
  if (!latest.data) return latest.error ? <ErrorRetry error={latest.error} onRetry={latest.reload} what="the project" /> : <Loading />;

  const { check, detail } = latest.data;
  const { project } = detail;
  const duplicate = check.duplicate ?? (w.error?.code === 'duplicate_note' ? w.error.current as NoteDuplicate : null);
  if (duplicate) return <Duplicate d={duplicate} />;

  const older = isOlder(workDate, detail.lastSession);
  const changes = projectChanges({ ...note, aiName: aiName || null }, project, workDate);
  const lastAction = changes.lastAction && fit('Where it stands', changes.lastAction, MAX_LAST_ACTION_LENGTH);
  const matches = finishedMatches(note, detail.tasks);
  const open = detail.tasks.filter(canFinish);
  const rows = entries.map((e) => {
    const already = alreadyThere(e, detail, entries);
    return { e, already, on: ticks[e.key] ?? (!already && !(older && (e.kind === 'task' || e.kind === 'question'))) };
  });
  const finished = matches.map((m) => {
    const taskId = picked[m.key] ?? m.taskId ?? '';
    const known = open.some((t) => t.id === taskId);
    return { m, taskId: known ? taskId : '', on: known && (ticks[m.key] ?? (m.exact && !older)) };
  });
  const on = (key: string, there: unknown) => !!there && !older && (ticks[key] ?? true);
  const useLast = on('last', lastAction), useNext = on('next', changes.next), useStanding = on('standing', changes.standing);
  const tick = (key: string) => (v: boolean) => setTicks((t) => ({ ...t, [key]: v }));

  const problems = rows.filter((r) => r.on).flatMap(({ e }) => {
    const name = `“${e.text.trim().slice(0, 40) || 'An empty line'}”`;
    if (!e.text.trim()) return ['A ticked line has no text. Write something or untick it.'];
    if (e.text.length > (e.kind === 'question' ? MAX_QUESTION_LENGTH : 500)) return [`${name} is too long. Shorten it or untick it.`];
    return e.more.length > MAX_DETAILS_LENGTH ? [`The details of ${name} are too long. Shorten them or untick it.`] : [];
  });
  if (useNext && joinNextAction(changes.next!.action, changes.next!.steps).length > MAX_NEXT_ACTION_LENGTH) problems.push('The next action and its steps are too long. Untick them, or go back and shorten them.');
  if (useStanding && [changes.standing!.works, changes.standing!.halfDone, changes.standing!.broken].some((t) => (t?.length ?? 0) > MAX_STANDING_LENGTH)) problems.push('Where things stand is too long. Untick it, or go back and shorten it.');
  if (time.bad) problems.push('Correct the time spent, or leave it empty.');
  if (risky && !agreed) problems.push('Confirm the warning about a possible password or key first.');

  const save = async (ev?: FormEvent) => {
    ev?.preventDefault();
    const pick = (kind: NewKind) => rows.filter((r) => r.on && r.e.kind === kind).map((r) => r.e);
    const by = aiName || 'AI';
    const ticked = finished.filter((f) => f.on);
    const r = await w.run<NoteSaved>('POST', `/projects/${project.id}/notes`, {
      id: idOf('entry'), kind: 'session', note: text, body: done, version: check.version, workDate, aiName, commit, journalNext, durationMin: time.minutes, ...(aiSessionId ? { aiSessionId } : {}),
      ...(useLast ? { lastAction } : {}),
      ...(useNext ? { nextAction: changes.next!.action, nextSteps: changes.next!.steps } : {}),
      ...(useStanding ? { standing: changes.standing } : {}),
      tasks: pick('task').map((e) => ({ id: idOf(e.key), title: e.text, type: e.type, details: e.more })),
      questions: pick('question').map((e) => ({ id: idOf(e.key), question: e.text, askedBy: by })),
      decisions: pick('decision').map((e) => ({
        id: idOf(e.key), title: e.text, body: e.more, ...(e.by === 'owner' ? { approval: 'approved', decidedBy: session.user.displayName } : { approval: 'proposed', decidedBy: by }),
      })),
      ideas: pick('idea').map((e) => ({ id: idOf(e.key), title: e.text, body: e.more })),
      finished: ticked.map((f) => ({ id: f.taskId })),
    });
    if (!r) return;
    onSaved(project, r, [
      '1 session in the journal', ...(useLast ? ['where you left off'] : []), ...(useNext ? ['the next action'] : []), ...(useStanding ? ['where things stand'] : []),
      ...([['task', 'new task'], ['question', 'new question'], ['decision', 'new decision'], ['idea', 'new idea']] as const).flatMap(([k, one]) => (pick(k).length ? [plural(pick(k).length, one)] : [])),
      ...(ticked.length ? [`${plural(ticked.length, 'task')} marked done`] : []),
    ]);
  };
  const stale = w.error?.code === 'conflict';
  const refresh = () => { w.clearError(); setRefreshed(true); latest.reload(); };

  const change = (key: string, title: string, was: string, next: string, checked: boolean) => (
    <fieldset className="note-change">
      <legend className="sr-only">{title}</legend>
      <label className="check"><input type="checkbox" checked={checked} onChange={(e) => tick(key)(e.target.checked)} /> <strong>{title}</strong></label>
      <div className="two">
        <div><span className="muted small">Now</span><p className={'pre' + (was ? '' : ' muted')}>{was || 'Nothing yet'}</p></div>
        <div className="after"><span className="muted small">After</span><p className="pre">{next}</p></div>
      </div>
    </fieldset>
  );
  const now = splitNextAction(project);
  const nothing = !lastAction && !changes.next && !changes.standing;

  return (
    <form className="stack note-review" onSubmit={save}>
      {refreshed && !stale && <p ref={heading} tabIndex={-1} className="conflict" role="status">The project changed while this was open, so nothing was saved. This is the latest version, with your edits kept. Check it and save again.</p>}
      <SecretsWarning text={text} agreed={agreed} onAgree={setAgreed} />
      <div className="two">
        <label className="field">Work date<input type="date" value={workDate} max={today} required onChange={(e) => { if (e.target.value) setWorkDate(e.target.value); }} aria-describedby="note-date-help" />
          <span id="note-date-help" className="muted small">
            {future ? `The note says ${note.workDate}, which is in the future.` : note.workDateText ? `The note says “${note.workDateText.slice(0, 60)}”, which is not a date the studio can read.` : note.workDate ? 'From the note.' : 'The note has no work date.'}
            {!note.workDate || future ? ' Today is filled in.' : ''}
          </span>
        </label>
        <div className="field">Done by<p className="note-by">{aiName || 'Not named in the note'}{commit && <><br /><span className="muted small">Commit {commit}</span></>}</p></div>
      </div>
      <TimeSpent time={time} help={minutes === null ? 'A good guess is fine.' : 'From “Start Studio Session” to “End Studio Session”. Take off any breaks.'} />
      {older && (
        <p className="conflict" role="status">
          <span><strong>This note is older than your latest session</strong> ({formatDate(workDate, { dateStyle: 'medium' })}). It joins the journal, and the next action and where things stand stay as they are. Its tasks and questions start unticked.</span>
        </p>
      )}
      {done && <div><h4>Goes in the journal</h4><p className="pre note-done">{done}</p></div>}
      <p className="muted small">The whole note is kept word for word with the session.{shortened.length > 0 && ` Too long for the studio's own fields, so shortened there: ${[...new Set(shortened)].join(', ')}.`}</p>

      {!older && (
        <section aria-labelledby="note-changes-h">
          <h4 id="note-changes-h">Changes to the project</h4>
          {nothing && <p className="muted">None. The next action and where things stand stay as they are.</p>}
          {changes.next && change('next', 'Next action', now ? [now.action, ...now.steps.map((s) => `• ${s}`)].join('\n') : '',
            [changes.next.action, ...changes.next.steps.split('\n').filter(Boolean).map((s) => `• ${s}`)].join('\n'), useNext)}
          {lastAction && change('last', 'Where you left off', project.lastAction ?? '', lastAction, useLast)}
          {changes.standing && change('standing', 'Where things stand', standingText(project.standing), standingText(changes.standing), useStanding)}
          {!note.nextAction && note.steps && <p className="muted small">The note has steps but no next action, so they stay in the full note only.</p>}
        </section>
      )}

      {(Object.keys(KIND_TITLES) as NewKind[]).map((kind) => {
        const list = rows.filter((r) => r.e.kind === kind);
        return list.length > 0 && (
          <section key={kind} aria-labelledby={`note-${kind}-h`}>
            <h4 id={`note-${kind}-h`}>{KIND_TITLES[kind]}</h4>
            <ul className="note-entries">
              {list.map(({ e, already, on: checked }) => (
                <EntryRow key={e.key} entry={e} already={already} checked={checked} by={e.by === 'owner' ? `${session.user.displayName}, approved` : e.by ? `${aiName || 'AI'}, proposed` : ''}
                  onTick={tick(e.key)} onChange={(v) => setEntries((l) => l.map((x) => (x.key === e.key ? { ...x, ...v } : x)))} />
              ))}
            </ul>
          </section>
        );
      })}

      {finished.length > 0 && (
        <section aria-labelledby="note-finished-h">
          <h4 id="note-finished-h">Finished tasks</h4>
          <ul className="note-entries">
            {finished.map(({ m, taskId, on: checked }) => (
              <li key={m.key}>
                <input type="checkbox" checked={checked} disabled={!taskId} onChange={(e) => tick(m.key)(e.target.checked)} aria-label={`Mark done: ${m.text}`} />
                <div className="stack">
                  <span>{m.text}</span>
                  {m.done ? <span className="muted small">Already done in your tasks</span> : (
                    <label className="field small">{taskId ? (m.exact && taskId === m.taskId ? 'Same as your task' : 'Mark this task done') : 'No open task has this name'}
                      <select value={taskId} onChange={(e) => { setPicked((p) => ({ ...p, [m.key]: e.target.value })); tick(m.key)(!!e.target.value); }}>
                        <option value="">None</option>
                        {open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {missing.length > 0 && <p className="muted small">Not in the note: {missing.join(', ')}. Those stay as they are.</p>}
      {problems.length > 0 && <ul className="save-error note-problems" role="alert">{[...new Set(problems)].map((p) => <li key={p}>{p}</li>)}</ul>}
      {latest.error && <ErrorRetry error={latest.error} onRetry={latest.reload} what="the project" />}
      {stale ? (
        <div className="conflict" role="alert">
          <p><strong>This project changed while the review was open.</strong> Nothing was saved.</p>
          <button type="button" className="btn primary" onClick={refresh}>Show the latest version</button>
        </div>
      ) : <SaveError error={w.error} onRetry={save} />}
      <button className="btn primary" disabled={w.pending || stale || problems.length > 0}>{w.pending ? 'Saving…' : `Add to ${project.name}`}</button>
    </form>
  );
}

/** A text box as tall as its text, so nothing in a review is hidden. */
function GrowingText(props: ComponentProps<'textarea'>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    };
    fit();
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, [props.value]);
  return <textarea ref={ref} rows={1} {...props} />;
}

function EntryRow({ entry, already, checked, by, onTick, onChange }: {
  entry: NewEntry; already: string | null; checked: boolean; by: string; onTick: (v: boolean) => void; onChange: (v: Partial<NewEntry>) => void;
}) {
  const [details] = useState(!!entry.more);
  const what = entry.kind[0]!.toUpperCase() + entry.kind.slice(1);
  const hint = `hint-${entry.key}`;
  return (
    <li>
      <input type="checkbox" checked={checked} onChange={(e) => onTick(e.target.checked)} aria-label={`Add ${entry.kind}: ${entry.text.slice(0, 120)}`} aria-describedby={already || by ? hint : undefined} />
      <div className="stack">
        <div className="note-entry-line">
          <GrowingText value={entry.text} onChange={(e) => onChange({ text: entry.kind === 'question' ? e.target.value : e.target.value.replace(/[\r\n]+/g, ' ') })} aria-label={what} />
          {entry.kind === 'task' && (
            <select value={entry.type} onChange={(e) => onChange({ type: e.target.value as TaskType })} aria-label="Type">
              {TASK_TYPES.map((t) => <option key={t} value={t}>{TASK_TYPE_LABELS[t]}</option>)}
            </select>
          )}
        </div>
        {details && <GrowingText value={entry.more} onChange={(e) => onChange({ more: e.target.value })} aria-label={`${what} details`} />}
        {(already || by) && <span id={hint} className="small muted">{already && <span className="pill">{already}</span>} {by}</span>}
      </div>
    </li>
  );
}

function Saved({ here, project, saved, what, onUndone, onDone }: {
  here: Project; project: Project; saved: NoteSaved; what: string[]; onUndone: () => void; onDone: () => void;
}) {
  const w = useWrite();
  const { toast } = useStudio();
  const undo = async () => {
    if (await w.run('POST', `/projects/${project.id}/notes/undo`, saved)) { toast('Undone. Everything is as it was.'); onUndone(); }
  };
  return (
    <div className="stack">
      <StepHeading>Added to {project.name}</StepHeading>
      <ul>{what.map((x) => <li key={x}>{x[0]!.toUpperCase() + x.slice(1)}</li>)}</ul>
      <p className="muted small">Undo takes all of it back, including the previous next action and where things stand. It is offered until you close this window.</p>
      {w.error?.code === 'changed_since' ? <p className="save-error" role="alert">{w.error.message}</p> : <SaveError error={w.error} onRetry={undo} />}
      {project.id !== here.id && <Link to={`/projects/${project.id}`}>Open {project.name}</Link>}
      <div className="row tight wrap">
        <button type="button" className="btn primary" onClick={onDone}>Done</button>
        <button type="button" className="btn" onClick={() => void undo()} disabled={w.pending}>{w.pending ? 'Undoing…' : 'Undo'}</button>
      </div>
    </div>
  );
}
