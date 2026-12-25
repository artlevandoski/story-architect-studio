// A project's Overview: what to do next first, then what needs the owner, then
// where things stand. Empty sections are left out, except Next action and Tasks.
import { useState, type ReactNode } from 'react';
import { useResource, useStudio, useWrite } from '../data';
import { Dialog, ErrorRetry, Icon, Loading, SaveError, TaskRow, formatDate, journalWhen, useKeepFocus } from '../ui';
import { TaskForm, formatMinutes } from '../forms';
import { NextActionForm, StandingForm } from '../projectForms';
import { copyText } from '../device';
import { itemPlace, useItemDialogs } from '../items';
import { Markdown } from '../markdown';
import { useRoute } from '../router';
import { QuestionRow } from './Questions';
import { firstLine, listLines, splitNextAction } from '../../../shared/nextAction';
import {
  ITEM_KIND_LABELS, TASK_TYPES, TASK_TYPE_LABELS,
  type Item, type JournalEntry, type Pin, type Project, type Question, type Standing, type Task, type TaskType,
} from '../../../shared/types';

const SHOWN = 5;

export type TaskFilter = 'all' | TaskType;
const typeOf = (t: Task): TaskType => t.type ?? 'todo'; // a copy saved by an older version has none
export const filterTasks = (tasks: Task[], f: TaskFilter) => tasks.filter((t) => f === 'all' || typeOf(t) === f);

export function TaskTypeFilter({ tasks, value, onChange }: { tasks: Task[]; value: TaskFilter; onChange: (f: TaskFilter) => void }) {
  return (
    <div className="segmented wrap task-filter" role="group" aria-label="Show tasks">
      {(['all', ...TASK_TYPES] as const).map((f) => (
        <button key={f} type="button" aria-pressed={value === f} onClick={() => onChange(f)}>
          {f === 'all' ? 'All' : TASK_TYPE_LABELS[f]} <span className="muted small">{filterTasks(tasks, f).length}</span>
        </button>
      ))}
    </div>
  );
}

/** The whole of one session: the summary, then the AI's note exactly as it was written. */
export function SessionReader({ entry }: { entry: JournalEntry }) {
  const { toast } = useStudio();
  const note = useResource<{ note: string }>(entry.hasFullNote ? `/journal/${entry.id}/note` : null);
  const text = note.data?.note;
  return (
    <div className="stack session-reader">
      <p className="muted small">{sessionMeta(entry)}</p>
      {entry.body && <p className="pre">{entry.body}</p>}
      {entry.nextAction && <p className="pre"><strong>Next:</strong> {entry.nextAction}</p>}
      {entry.blockers && <p className="pre"><strong>Blockers:</strong> {entry.blockers}</p>}
      {entry.refs && <p className="pre"><strong>References:</strong> {entry.refs}</p>}
      {entry.hasFullNote && (
        <section aria-labelledby="full-note-h" className="full-note">
          <div className="row"><h3 id="full-note-h">Full note</h3>
            {text && <button type="button" className="btn small" onClick={async () => toast(await copyText(text) ? 'Copied' : 'Could not copy. Select the text and copy it.')}>Copy</button>}</div>
          {note.error ? <ErrorRetry error={note.error} onRetry={note.reload} what="the full note" /> : text === undefined ? <Loading /> : <Markdown text={text} />}
        </section>
      )}
    </div>
  );
}
export const sessionMeta = (j: JournalEntry) => [
  journalWhen(j), j.aiName || j.authorName, j.durationMin !== null && formatMinutes(j.durationMin), j.commit && `commit ${j.commit}`,
].filter(Boolean).join(' · ');

function Section({ id, title, count, actions, children }: { id: string; title: string; count?: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card overview-card" aria-labelledby={id}>
      <div className="row"><h2 id={id}>{title}{!!count && <span className="muted small"> {count}</span>}</h2>{actions}</div>
      {children}
    </section>
  );
}

export function Overview({ project, pins, tasks, projects, items, last, questions }: {
  project: Project; pins: Pin[]; tasks: Task[]; projects: Project[]; items: Item[]; last: JournalEntry | null; questions: Question[];
}) {
  const { navigate } = useRoute();
  const showTab = (t: string) => navigate(`/projects/${project.id}?tab=${t}`, { replace: true });
  const dialogs = useItemDialogs({ onShowTab: (i) => navigate(itemPlace(project.id, i), { replace: true }) });
  const [dialog, setDialog] = useState<'next' | 'done' | 'standing' | 'task' | 'session' | null>(null);
  const [editing, setEditing] = useState<Task | null>(null);
  const [filter, setFilter] = useState<TaskFilter>('all');
  const close = () => setDialog(null);

  const next = splitNextAction(project);
  const leftOff = firstLine(project.lastAction);
  const waiting = questions.filter((q) => q.status === 'open');
  const open = tasks.filter((t) => !t.completedAt);
  const shown = filterTasks(open, filter);
  const proposed = items.filter((i) => i.kind === 'decision' && i.approval === 'proposed');
  const more = (n: number, what: string, tab: string) => n > SHOWN && <button type="button" className="link-btn small more" onClick={() => showTab(tab)}>All {n} {what}</button>;
  const right = !!(project.standing || last || proposed.length || pins.length);

  return (
    <div className="overview">
      <section className="card next-card" aria-labelledby="next-h">
        <h2 id="next-h" className="banner-label">Next action</h2>
        {next ? <p className="next-action">{next.action}</p> : <p className="muted">Nothing planned yet.</p>}
        {next && next.steps.length > 0 && <ol className="next-steps">{next.steps.map((s, n) => <li key={n}>{s}</li>)}</ol>}
        {leftOff && <p className="left-off"><span className="muted">Where you left off:</span> {leftOff}</p>}
        <div className="row tight wrap">
          {next && <button type="button" className="btn primary" onClick={() => setDialog('done')}><Icon name="check" size={18} /> Mark done</button>}
          <button type="button" className={'btn' + (next ? '' : ' primary')} onClick={() => setDialog('next')} aria-label={next ? 'Edit next action' : undefined}>
            <Icon name={next ? 'edit' : 'plus'} size={18} /> {next ? 'Edit' : 'Add next action'}
          </button>
          {!project.standing && <button type="button" className="btn" onClick={() => setDialog('standing')}><Icon name="plus" size={18} /> Where things stand</button>}
        </div>
      </section>

      <div className={'overview-columns' + (right ? '' : ' single')}>
        <div className="stack">
          {waiting.length > 0 && (
            <Section id="questions-h" title="Needs your answer" count={waiting.length}>
              <ul className="questions">{waiting.slice(0, SHOWN).map((q) => <QuestionRow key={q.id} question={q} />)}</ul>
              {more(waiting.length, 'questions', 'Questions')}
            </Section>
          )}
          <Section id="tasks-h" title="Tasks" actions={<button type="button" className="btn small" onClick={() => setDialog('task')}><Icon name="plus" size={16} /> Task</button>}>
            {open.length > 0 && <TaskTypeFilter tasks={open} value={filter} onChange={setFilter} />}
            {shown.length ? <ul className="tasks">{shown.slice(0, SHOWN).map((t) => <TaskRow key={t.id} task={t} projects={projects} showProject={false} onEdit={setEditing} />)}</ul>
              : <p className="muted">{open.length ? `No open ${filter === 'test' ? 'tests' : 'to-dos'}.` : 'No open tasks.'}</p>}
            {more(shown.length, filter === 'test' ? 'tests' : filter === 'todo' ? 'to-dos' : 'tasks', 'Tasks')}
          </Section>
        </div>
        {right && (
          <div className="stack">
            {project.standing && <StandingCard standing={project.standing} onEdit={() => setDialog('standing')} />}
            {last && (
              <Section id="last-h" title="Last session">
                <p className="muted small">{sessionMeta(last)}</p>
                {/* Not again when it is the line under the next action. */}
                {last.body && last.body.trim() !== leftOff && <p className="pre clamp">{last.body}</p>}
                {last.blockers && <p className="pre clamp"><strong>Blockers:</strong> {last.blockers}</p>}
                <button type="button" className="btn small" onClick={() => setDialog('session')}><Icon name="note" size={16} /> {last.hasFullNote ? 'Open full note' : 'Open session'}</button>
              </Section>
            )}
            {proposed.length > 0 && (
              <Section id="confirm-h" title="Decisions to confirm" count={proposed.length}>
                <ul className="questions">{proposed.slice(0, SHOWN).map((d) => <ProposedDecision key={d.id} item={d} onEdit={() => dialogs.edit(d)} />)}</ul>
                {more(proposed.length, 'proposed decisions', 'Decisions')}
              </Section>
            )}
            {pins.length > 0 && (
              <Section id="pinned-h" title="Pinned">
                <ul className="mini-pins">
                  {pins.slice(0, SHOWN).map((p) => (
                    <li key={p.id}>
                      <Icon name="pin" size={16} />
                      {p.item.kind === 'link' && p.item.link ? (
                        <a href={p.item.link.url} target="_blank" rel="noopener noreferrer" className="mini-pin-open">
                          <span className="mini-pin-title">{p.item.title}</span> <Icon name="external" size={14} /><span className="sr-only"> (opens in a new tab)</span>
                        </a>
                      ) : (
                        <button type="button" className="mini-pin-open" onClick={() => dialogs.view(p.item)}><span className="mini-pin-title">{p.item.title}</span></button>
                      )}
                      <span className="muted small mini-pin-kind">{ITEM_KIND_LABELS[p.item.kind]}</span>
                    </li>
                  ))}
                </ul>
                {more(pins.length, 'on the Board', 'Board')}
              </Section>
            )}
          </div>
        )}
      </div>

      <Dialog open={dialog === 'next'} title={next ? 'Edit next action' : 'Add next action'} onClose={close}><NextActionForm project={project} onDone={close} /></Dialog>
      <Dialog open={dialog === 'done'} title="Mark done" onClose={close}><NextActionForm project={project} done onDone={close} /></Dialog>
      <Dialog open={dialog === 'standing'} title="Where things stand" onClose={close}><StandingForm project={project} onDone={close} /></Dialog>
      <Dialog open={dialog === 'task'} title={`Add task to ${project.name}`} onClose={close}><TaskForm projects={projects} defaultProjectId={project.id} onDone={close} /></Dialog>
      <Dialog open={!!editing} title="Edit task" onClose={() => setEditing(null)}>
        {editing && <TaskForm projects={projects} task={editing} onDone={() => setEditing(null)} />}
      </Dialog>
      <Dialog open={dialog === 'session' && !!last} title="Last session" onClose={close}>{last && <SessionReader entry={last} />}</Dialog>
      {dialogs.element}
    </div>
  );
}

function StandingCard({ standing, onEdit }: { standing: Standing; onEdit: () => void }) {
  const parts = [['Works', standing.works], ['Half done', standing.halfDone], ['Broken', standing.broken]] as const;
  return (
    <Section id="standing-h" title="Where things stand"
      actions={<button type="button" className="btn small" onClick={onEdit} aria-label="Edit where things stand"><Icon name="edit" size={16} /> Edit</button>}>
      <p className="muted small">{formatDate(standing.date, { month: 'short', day: 'numeric', year: 'numeric' })}{standing.by && ` · reported by ${standing.by}`}</p>
      {parts.map(([label, text]) => text && (
        <div key={label} className={'standing ' + label.toLowerCase().replace(' ', '-')}>
          <h3>{label}</h3>
          <ul>{listLines(text).map((l, n) => <li key={n}>{l}</li>)}</ul>
        </div>
      ))}
    </Section>
  );
}

function ProposedDecision({ item, onEdit }: { item: Item; onEdit: () => void }) {
  const w = useWrite();
  const { toast } = useStudio();
  const keep = useKeepFocus<HTMLLIElement>();
  const approve = async () => {
    keep.acted();
    if (await w.run('PATCH', `/items/${item.id}`, { approval: 'approved', revision: item.revision })) toast('Decision approved. It is in the Decisions tab.');
  };
  return (
    <li className="question" ref={keep.ref}>
      <p className="question-text">{item.title}</p>
      {item.body && <p className="muted small pre clamp">{item.body}</p>}
      {item.decidedBy && <p className="muted small">Proposed by {item.decidedBy}</p>}
      <div className="row tight wrap">
        <button type="button" className="btn small primary" onClick={() => void approve()} disabled={w.pending} aria-label={`Approve: ${item.title}`}>Approve</button>
        <button type="button" className="btn small" onClick={onEdit} aria-label={`Edit: ${item.title}`}>Edit</button>
      </div>
      {w.error?.code === 'conflict' ? <p className="save-error" role="alert">This decision changed elsewhere. The latest version is on its way.</p> : <SaveError error={w.error} onRetry={approve} />}
    </li>
  );
}
