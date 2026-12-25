// New projects a connected AI proposes (selfhost/src/mcp.ts). A proposal only
// waits here. When the owner accepts it, the project is made from the fields
// they checked, and its starting note joins the notes waiting for review, so
// tasks, questions and decisions go through the same check and Undo as always.
import { HttpError, json, notFound } from './http';
import { blankProject, now, on, oneOf, id, projectType, str, write, type Row } from './api';
import type { Caller } from './aiSessions';
import { newId } from '../../shared/ids';
import { MAX_DESCRIPTION_LENGTH } from '../../shared/links';
import { PROJECT_STATES, type AiProposal, type AiProposalNote } from '../../shared/types';

const KEEP_NOTES_MS = 30 * 86400_000;
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
const toProposal = (r: Row): AiProposal => ({
  id: String(r.id), aiName: String(r.ai_name), connectionId: String(r.connection_id), name: String(r.name), type: String(r.type),
  description: s(r.description), status: r.status as AiProposal['status'], projectId: s(r.project_id), sentAt: String(r.sent_at),
});

on('GET', '/ai-proposals', async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM ai_proposals WHERE workspace_id = ? AND status = 'waiting' ORDER BY sent_at").bind(c.ws).all<Row>();
  return json(results.map(toProposal));
});

on('GET', '/ai-proposals/:id', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM ai_proposals WHERE workspace_id = ? AND id = ?').bind(c.ws, c.params[0]!).first<Row>();
  if (!r) throw notFound();
  return json({ ...toProposal(r), note: s(r.note) } satisfies AiProposalNote);
});

/** Makes the project. Its note then waits under the proposal's own ID, so a second try cannot make a second project. */
on('POST', '/ai-proposals/:id/accept', (c) => write(c, 'ai_proposal.accept', async () => {
  const db = c.env.DB;
  const pid = id(c.body, 'projectId')!;
  const name = str(c.body, 'name', { max: 120, required: true })!;
  const type = projectType(c.body) ?? 'General';
  const state = oneOf(c.body, 'state', PROJECT_STATES) ?? 'active';
  const description = str(c.body, 'description', { max: MAX_DESCRIPTION_LENGTH, allowEmpty: true }) || null;
  const r = await db.prepare('SELECT * FROM ai_proposals WHERE workspace_id = ? AND id = ?').bind(c.ws, c.params[0]!).first<Row>();
  if (!r) throw notFound();
  if (r.status !== 'waiting') throw new HttpError(409, 'proposal_handled', 'This project was already created or set aside, perhaps on another device. Close this window to see the latest.');
  const t = now();
  const project = { ...blankProject(pid, name, type, state, t), description };
  return {
    statements: [
      db.prepare(
        `INSERT INTO projects (workspace_id, id, name, type, color, state, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(c.ws, pid, name, type, project.color, state, description, t, t),
      db.prepare(
        `INSERT INTO ai_sessions (workspace_id, id, project_id, ai_name, connection_id, status, note, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
      ).bind(c.ws, String(r.id), pid, String(r.ai_name), String(r.connection_id), String(r.note), String(r.sent_at), t, t),
      db.prepare("UPDATE ai_proposals SET status = 'accepted', project_id = ?, note = NULL, updated_at = ? WHERE workspace_id = ? AND id = ?").bind(pid, t, c.ws, String(r.id)),
    ],
    status: 201, body: project,
  };
}));

/** Sets a proposal aside. Bringing it back undoes that. */
on('POST', '/ai-proposals/:id/discard', (c) => write(c, 'ai_proposal.discard', async () => {
  const [from, to] = c.body.undo === true ? ['discarded', 'waiting'] : ['waiting', 'discarded'];
  const r = await c.env.DB.prepare('SELECT status, note FROM ai_proposals WHERE workspace_id = ? AND id = ?').bind(c.ws, c.params[0]!).first<Row>();
  if (!r) throw notFound();
  if (r.status !== from || r.note === null) throw new HttpError(409, 'conflict', 'This proposal changed elsewhere.');
  return {
    statements: [c.env.DB.prepare('UPDATE ai_proposals SET status = ?, updated_at = ? WHERE workspace_id = ? AND id = ?').bind(to, now(), c.ws, c.params[0]!)],
    status: 200, body: { id: c.params[0], status: to },
  };
}));

// ---------- for connected AIs ----------

/** One of this connection's own proposals. */
export async function ownProposal(db: D1Database, who: Caller, proposalId: string): Promise<AiProposal | null> {
  const r = await db.prepare('SELECT * FROM ai_proposals WHERE workspace_id = ? AND id = ? AND connection_id = ?').bind(who.ws, proposalId, who.connectionId).first<Row>();
  return r && toProposal(r);
}

/** Puts a new project in front of the owner. Sent again before the review, it replaces the earlier one. */
export async function sendProposal(db: D1Database, who: Caller, proposalId: string | null, p: { name: string; type: string; description: string | null; note: string }): Promise<{ id: string; replaced: boolean }> {
  const t = now();
  if (proposalId) {
    await db.prepare("UPDATE ai_proposals SET name = ?, type = ?, description = ?, note = ?, sent_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND connection_id = ? AND status = 'waiting'")
      .bind(p.name, p.type, p.description, p.note, t, t, who.ws, proposalId, who.connectionId).run();
    return { id: proposalId, replaced: true };
  }
  const pid = newId();
  await db.batch([
    db.prepare("UPDATE ai_proposals SET note = NULL WHERE workspace_id = ? AND note IS NOT NULL AND status = 'discarded' AND updated_at < ?").bind(who.ws, new Date(Date.now() - KEEP_NOTES_MS).toISOString()),
    db.prepare(
      'INSERT INTO ai_proposals (workspace_id, id, ai_name, connection_id, name, type, description, note, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(who.ws, pid, who.aiName, who.connectionId, p.name, p.type, p.description, p.note, t, t, t),
  ]);
  return { id: pid, replaced: false };
}
