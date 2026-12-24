// Forms for a project's next action, where things stand and its questions.
import { useState, type FormEvent } from 'react';
import { useStudio, useWrite } from './data';
import { SaveError } from './ui';
import { newId } from '../../shared/ids';
import { splitNextAction } from '../../shared/nextAction';
import {
  MAX_ANSWER_LENGTH, MAX_LAST_ACTION_LENGTH, MAX_NAME_LENGTH, MAX_QUESTION_LENGTH, MAX_STANDING_LENGTH,
  type Project, type Question,
} from '../../shared/types';

const AI_NAMES = ['Claude Code', 'Claude', 'ChatGPT', 'Codex', 'Gemini'];

/** A person or an AI. Suggests the owner and common AIs, and takes any name. */
export function NameField({ label, value, onChange, id, help, me = true }: {
  label: string; value: string; onChange: (v: string) => void; id: string; help?: string; me?: boolean;
}) {
  const { session } = useStudio();
  return (
    <label className="field">{label}
      <input value={value} onChange={(e) => onChange(e.target.value)} maxLength={MAX_NAME_LENGTH} list={id + '-names'} aria-describedby={help ? id + '-help' : undefined} />
      <datalist id={id + '-names'}>{[...(me ? [session.user.displayName] : []), ...AI_NAMES].map((n) => <option key={n} value={n} />)}</datalist>
      {help && <span id={id + '-help'} className="muted small">{help}</span>}
    </label>
  );
}

/** The next action as the two fields show it. Older text is split on screen only. */
export function nextFields(project: Project): { action: string; steps: string } {
  const next = splitNextAction(project);
  return { action: next?.action ?? '', steps: next?.steps.join('\n') ?? '' };
}

/** One line to do and its steps. Pasting several lines fills in the steps too. */
export function NextActionFields({ action, steps, onChange }: { action: string; steps: string; onChange: (action: string, steps: string) => void }) {
  const write = (text: string) => {
    const [first = '', ...rest] = text.split(/\r?\n/);
    const more = rest.map((l) => l.trim()).filter(Boolean);
    onChange(more.length ? first : text.replace(/[\r\n]+/g, ''), more.length ? [...more, steps].filter((x) => x.trim()).join('\n') : steps);
  };
  return (
    <>
      <label className="field">Next action
        <textarea value={action} onChange={(e) => write(e.target.value)} rows={2} placeholder="One thing to do, starting with a verb" />
      </label>
      <label className="field">Steps <span className="muted">(optional, one per line)</span>
        <textarea value={steps} onChange={(e) => onChange(action, e.target.value)} rows={4} />
      </label>
    </>
  );
}

function Conflict({ children, onSave, pending }: { children: string; onSave: () => void; pending: boolean }) {
  return (
    <div className="conflict" role="alert">
      <p><strong>This project changed elsewhere.</strong> {children} Your text is still in the form.</p>
      <button type="button" className="btn primary" onClick={onSave} disabled={pending}>Save my changes over it</button>
    </div>
  );
}
const conflictOf = <T,>(e: { code: string; current?: unknown } | null) => (e?.code === 'conflict' ? e.current as T | undefined : undefined);

/** Edits the next action, or marks it done and asks for the one after it. */
export function NextActionForm({ project, done = false, onDone }: { project: Project; done?: boolean; onDone: () => void }) {
  const w = useWrite();
  const { toast } = useStudio();
  const [start] = useState(() => nextFields(project));
  const [next, setNext] = useState(done ? { action: '', steps: '' } : start);
  const [lastAction, setLastAction] = useState(project.lastAction ?? '');
  const conflict = conflictOf<Project>(w.error);
  const nextChanged = done || next.action.trim() !== start.action || next.steps.trim() !== start.steps;
  const save = async (e?: FormEvent, revision = project.revision) => {
    e?.preventDefault();
    const r = await w.run('PATCH', `/projects/${project.id}`, {
      // Older text is left as it was saved unless it was edited here.
      ...(nextChanged ? { nextAction: next.action, nextSteps: next.steps } : {}),
      ...(done ? {} : { lastAction }), revision,
    });
    if (r) { toast(done ? 'Marked done' : 'Saved'); onDone(); }
  };
  const missing = !next.action.trim() && !!next.steps.trim();
  return (
    <form className="stack" onSubmit={save}>
      {done && <p className="finished-action"><span className="muted small">Done</span><br />{start.action}</p>}
      {done && <p>What comes next? Leave it empty if nothing does yet.</p>}
      <NextActionFields action={next.action} steps={next.steps} onChange={(action, steps) => setNext({ action, steps })} />
      {!done && (
        <label className="field">Where you left off
          <textarea value={lastAction} onChange={(e) => setLastAction(e.target.value)} rows={3} maxLength={MAX_LAST_ACTION_LENGTH} aria-describedby="left-off-help" />
          <span id="left-off-help" className="muted small">Ending a session fills this in.</span>
        </label>
      )}
      {missing && <p className="save-error" role="alert">Write the next action above its steps.</p>}
      {conflict && <Conflict pending={w.pending} onSave={() => void save(undefined, conflict.revision)}>{`Its next action is now “${splitNextAction(conflict)?.action ?? 'none'}”.`}</Conflict>}
      <SaveError error={conflict ? null : w.error} onRetry={save} />
      <button className="btn primary" disabled={w.pending || missing}>{w.pending ? 'Saving…' : !done ? 'Save' : next.action.trim() ? 'Save next action' : 'Mark done, nothing next'}</button>
    </form>
  );
}

/** Works, Half done and Broken are saved together, with their date and who reported them. */
export function StandingForm({ project, onDone }: { project: Project; onDone: () => void }) {
  const w = useWrite();
  const { today, session, toast } = useStudio();
  const was = project.standing;
  const [works, setWorks] = useState(was?.works ?? '');
  const [halfDone, setHalfDone] = useState(was?.halfDone ?? '');
  const [broken, setBroken] = useState(was?.broken ?? '');
  const [date, setDate] = useState(today);
  const [by, setBy] = useState(session.user.displayName);
  const conflict = conflictOf<Project>(w.error);
  const save = async (e?: FormEvent, revision = project.revision) => {
    e?.preventDefault();
    const r = await w.run('PATCH', `/projects/${project.id}`, { standing: { works, halfDone, broken, date, by }, revision });
    if (r) { toast('Saved'); onDone(); }
  };
  return (
    <form className="stack" onSubmit={save}>
      <p className="muted small">One thing per line. Leave all three empty to remove this section.</p>
      <label className="field">Works<textarea value={works} onChange={(e) => setWorks(e.target.value)} rows={3} maxLength={MAX_STANDING_LENGTH} /></label>
      <label className="field">Half done<textarea value={halfDone} onChange={(e) => setHalfDone(e.target.value)} rows={3} maxLength={MAX_STANDING_LENGTH} /></label>
      <label className="field">Broken<textarea value={broken} onChange={(e) => setBroken(e.target.value)} rows={3} maxLength={MAX_STANDING_LENGTH} /></label>
      <div className="two">
        <label className="field">Date<input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} required /></label>
        <NameField id="standing-by" label="Reported by" value={by} onChange={setBy} />
      </div>
      {conflict && <Conflict pending={w.pending} onSave={() => void save(undefined, conflict.revision)}>Someone may have reported where things stand.</Conflict>}
      <SaveError error={conflict ? null : w.error} onRetry={save} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Save'}</button>
    </form>
  );
}

/** Asks a question, or edits one. */
export function QuestionForm({ projectId, question, onDone }: { projectId: string; question?: Question; onDone: () => void }) {
  const w = useWrite();
  const { session, toast } = useStudio();
  const [id] = useState(newId);
  const [text, setText] = useState(question?.question ?? '');
  const [askedBy, setAskedBy] = useState(question ? question.askedBy ?? '' : session.user.displayName);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = question
      ? await w.run('PATCH', `/questions/${question.id}`, { question: text, askedBy, revision: question.revision })
      : await w.run('POST', `/projects/${projectId}/questions`, { id, question: text, askedBy });
    if (r) { toast(question ? 'Question saved' : 'Question added'); onDone(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">Question<textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} required maxLength={MAX_QUESTION_LENGTH} /></label>
      <NameField id="asked-by" label="Asked by" value={askedBy} onChange={setAskedBy} />
      <QuestionError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending || !text.trim()}>{w.pending ? 'Saving…' : question ? 'Save question' : 'Add question'}</button>
    </form>
  );
}

function QuestionError({ error, onRetry }: { error: ReturnType<typeof useWrite>['error']; onRetry: () => void }) {
  if (error?.code === 'conflict') return <p className="save-error" role="alert">This question changed elsewhere. Close and open it again to see the latest version.</p>;
  return <SaveError error={error} onRetry={onRetry} />;
}

/** Answers a question. The answer can also be kept as an approved decision, in the same save. */
export function AnswerForm({ question, onDone }: { question: Question; onDone: () => void }) {
  const w = useWrite();
  const { session, toast } = useStudio();
  const [decisionId] = useState(newId);
  const [answer, setAnswer] = useState(question.answer ?? '');
  const [decide, setDecide] = useState(false);
  const [title, setTitle] = useState(question.question.replace(/\s+/g, ' ').slice(0, 500));
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = await w.run('PATCH', `/questions/${question.id}`, {
      status: 'answered', answer, revision: question.revision,
      ...(decide ? { decision: { id: decisionId, title, decidedBy: session.user.displayName } } : {}),
    });
    if (r) { toast(decide ? 'Answered and saved as a decision' : 'Answered'); onDone(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <p className="pre question-text">{question.question}</p>
      <label className="field">Your answer<textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={4} required maxLength={MAX_ANSWER_LENGTH} /></label>
      <label className="check"><input type="checkbox" checked={decide} onChange={(e) => setDecide(e.target.checked)} /> Also save it as an approved decision</label>
      {decide && (
        <label className="field">Decision
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} aria-describedby="decision-help" />
          <span id="decision-help" className="muted small">Your answer is saved as its reasoning.</span>
        </label>
      )}
      <QuestionError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending || !answer.trim() || (decide && !title.trim())}>{w.pending ? 'Saving…' : 'Save answer'}</button>
    </form>
  );
}
