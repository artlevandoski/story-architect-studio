// A project's questions: the Questions tab, and one question as the Overview shows it.
import { useState } from 'react';
import { useStudio, useWrite } from '../data';
import { Dialog, Empty, Icon, SaveError, useKeepFocus } from '../ui';
import { AnswerForm, QuestionForm } from '../projectForms';
import { useMoveToTrash } from '../trash';
import { QUESTION_STATE_LABELS, QUESTION_STATES, type Project, type Question, type QuestionState } from '../../../shared/types';

/** One question with its buttons. full adds editing, reopening and deleting. */
export function QuestionRow({ question, full = false }: { question: Question; full?: boolean }) {
  const w = useWrite();
  const { toast } = useStudio();
  const trash = useMoveToTrash();
  const keep = useKeepFocus<HTMLLIElement>();
  const [open, setOpen] = useState<'answer' | 'edit' | null>(null);
  const set = async (status: QuestionState, revision = question.revision): Promise<void> => {
    keep.acted();
    const r = await w.run<Question>('PATCH', `/questions/${question.id}`, { status, revision });
    if (!r) return;
    if (status === 'dismissed') toast('Question dismissed', { label: 'Undo', run: () => void set('open', r.revision) });
    else toast('Question open again');
  };
  const about = question.question.replace(/\s+/g, ' ').slice(0, 80);
  const asked = [question.askedBy && `Asked by ${question.askedBy}`, new Date(question.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })];
  return (
    <li className="question" ref={keep.ref}>
      <p className="pre question-text">{question.question}</p>
      <p className="muted small">{asked.filter(Boolean).join(' · ')}</p>
      {full && question.answer && <p className="pre"><strong>{question.status === 'answered' ? 'Answer:' : 'Earlier answer:'}</strong> {question.answer}</p>}
      <div className="row tight wrap">
        {question.status === 'open' ? (
          <>
            <button type="button" className="btn small primary" onClick={() => setOpen('answer')} aria-label={`Answer: ${about}`}>Answer</button>
            <button type="button" className="btn small" onClick={() => void set('dismissed')} disabled={w.pending} aria-label={`Dismiss: ${about}`}>Dismiss</button>
          </>
        ) : full && (
          <>
            {question.status === 'answered' && <button type="button" className="btn small" onClick={() => setOpen('answer')} aria-label={`Change the answer: ${about}`}>Change answer</button>}
            <button type="button" className="btn small" onClick={() => void set('open')} disabled={w.pending} aria-label={`Reopen: ${about}`}>Reopen</button>
          </>
        )}
        {full && (
          <>
            <button type="button" className="btn small" onClick={() => setOpen('edit')} aria-label={`Edit question: ${about}`}><Icon name="edit" size={16} /> Edit</button>
            <button type="button" className="btn small danger" disabled={trash.pending} aria-label={`Delete question: ${about}`}
              onClick={() => { keep.acted(); void trash.move('question', question.id, about); }}><Icon name="trash" size={16} /> Delete</button>
          </>
        )}
      </div>
      {w.error?.code === 'conflict' ? <p className="save-error" role="alert">This question changed elsewhere. The latest version is on its way.</p> : <SaveError error={w.error ?? trash.error} />}
      <Dialog open={open === 'answer'} title="Answer the question" onClose={() => setOpen(null)}>
        <AnswerForm question={question} onDone={() => setOpen(null)} />
      </Dialog>
      <Dialog open={open === 'edit'} title="Edit question" onClose={() => setOpen(null)}>
        <QuestionForm projectId={question.projectId} question={question} onDone={() => setOpen(null)} />
      </Dialog>
    </li>
  );
}

export function QuestionsTab({ project, questions }: { project: Project; questions: Question[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="row"><h2>Questions</h2><button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" /> Question</button></div>
      {questions.length === 0 ? <Empty>No questions yet. Keep what only you can settle here, so it is not forgotten. Open questions go into AI handoffs.</Empty> :
        QUESTION_STATES.map((s) => {
          const list = questions.filter((q) => q.status === s);
          return list.length > 0 && (
            <section key={s} aria-labelledby={'q-' + s}>
              <h3 id={'q-' + s} className="group">{QUESTION_STATE_LABELS[s]} <span className="muted small">{list.length}</span></h3>
              <ul className="questions card">{list.map((q) => <QuestionRow key={q.id} question={q} full />)}</ul>
            </section>
          );
        })}
      <Dialog open={adding} title="Add a question" onClose={() => setAdding(false)}>
        <QuestionForm projectId={project.id} onDone={() => setAdding(false)} />
      </Dialog>
    </>
  );
}
