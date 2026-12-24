// Questions only the owner can settle: asked by an AI or by themselves, then
// answered or dismissed. An answer can be saved as an approved decision in the
// same write. Moving one to the trash is in trash.ts.
import { HttpError, badRequest, notFound } from './http';
import { QUESTION_SELECT, id, now, on, oneOf, projectOrThrow, revision, str, toQuestion, write, type Row } from './api';
import {
  MAX_ANSWER_LENGTH, MAX_NAME_LENGTH, MAX_QUESTION_LENGTH, QUESTION_STATES, type Question,
} from '../../shared/types';

async function questionOrThrow(db: D1Database, ws: string, questionId: string): Promise<Question> {
  const r = await db.prepare(QUESTION_SELECT + ' AND q.id = ?').bind(ws, questionId).first<Row>();
  if (!r) throw notFound();
  return toQuestion(r);
}

on('POST', '/projects/:id/questions', (c) => write(c, 'question.create', async () => {
  const db = c.env.DB;
  const project = await projectOrThrow(db, c.ws, c.params[0]!);
  const t = now();
  const q: Question = {
    id: id(c.body, 'id')!, projectId: project.id, question: str(c.body, 'question', { max: MAX_QUESTION_LENGTH, required: true })!,
    status: 'open', answer: null, askedBy: str(c.body, 'askedBy', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null,
    answeredAt: null, createdAt: t, updatedAt: t, revision: 1,
  };
  return {
    statements: [db.prepare(
      `INSERT INTO questions (workspace_id, id, project_id, author_id, question, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(c.ws, q.id, project.id, c.userId, q.question, q.askedBy, t, t)],
    status: 201, body: q,
  };
}));

/**
 * Edits, answers, dismisses or reopens a question. Reopening keeps an earlier
 * answer. With decision {id, title}, the answer is also saved as an approved
 * decision, made by decidedBy; both are saved or neither is.
 */
on('PATCH', '/questions/:id', (c) => write(c, 'question.update', async () => {
  const db = c.env.DB;
  const current = await questionOrThrow(db, c.ws, c.params[0]!);
  const rev = revision(c.body);
  if (rev !== current.revision) throw new HttpError(409, 'conflict', 'This question changed elsewhere.', current);
  const optional = (key: string, max: number, was: string | null) =>
    (c.body[key] === undefined ? was : str(c.body, key, { max, allowEmpty: true }) || null);
  const status = oneOf(c.body, 'status', QUESTION_STATES) ?? current.status;
  const answer = optional('answer', MAX_ANSWER_LENGTH, current.answer);
  if (status === 'answered' && !answer) throw badRequest('Write an answer.');
  const t = now();
  const next: Question = {
    ...current, status, answer,
    question: str(c.body, 'question', { max: MAX_QUESTION_LENGTH }) ?? current.question,
    askedBy: optional('askedBy', MAX_NAME_LENGTH, current.askedBy),
    answeredAt: status !== 'answered' ? null : current.status === 'answered' ? current.answeredAt : t,
    updatedAt: t, revision: rev + 1,
  };
  const statements = [db.prepare(
    `UPDATE questions SET question = ?, status = ?, answer = ?, asked_by = ?, answered_at = ?, updated_at = ?, revision = ?
     WHERE workspace_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL`,
  ).bind(next.question, status, answer, next.askedBy, next.answeredAt, t, next.revision, c.ws, current.id, rev)];
  if (c.body.decision !== undefined && c.body.decision !== null) {
    if (typeof c.body.decision !== 'object' || status !== 'answered') throw badRequest('Only an answer can be saved as a decision.');
    const d = c.body.decision as Row;
    statements.push(db.prepare(
      `INSERT INTO items (workspace_id, id, project_id, kind, title, body, approval_state, decided_by, created_at, updated_at)
       SELECT ?, ?, ?, 'decision', ?, ?, 'approved', ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM questions WHERE workspace_id = ? AND id = ? AND revision = ? AND updated_at = ?)`,
    ).bind(c.ws, id(d, 'id'), current.projectId, str(d, 'title', { max: 500, required: true }), answer,
      str(d, 'decidedBy', { max: MAX_NAME_LENGTH, allowEmpty: true }) || null, t, t, c.ws, current.id, next.revision, t));
  }
  return {
    statements, status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This question changed elsewhere.', await questionOrThrow(db, c.ws, current.id)) },
  };
}));
