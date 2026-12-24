// Prototype import. The client parses the export and plans stable IDs
// (shared/prototype.ts); the server re-validates every field, reports which IDs
// already exist, and commits only new records in one atomic batch. Artwork
// images are uploaded afterwards through the normal artwork routes.
import { badRequest, json } from './http';
import { cleanType, typeColor } from '../../shared/projectTypes';
import { createTaskStatements, id, now, on, oneOf, str, write, type Ctx } from './api';
import { newId } from '../../shared/ids';
import { checkLink } from '../../shared/links';
import { type Task } from '../../shared/types';

const MAX_PROJECTS = 100;
const MAX_ITEMS = 600;

async function existing(c: Ctx, table: 'projects' | 'items', ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  // D1 allows 100 bound parameters per statement.
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 90) chunks.push(ids.slice(i, i + 90));
  if (!chunks.length) return found;
  const results = await c.env.DB.batch(chunks.map((ch) =>
    c.env.DB.prepare(`SELECT id FROM ${table} WHERE workspace_id = ? AND id IN (${ch.map(() => '?').join(',')})`).bind(c.ws, ...ch)));
  for (const r of results) for (const row of r.results as { id: string }[]) found.add(row.id);
  return found;
}

function idList(v: unknown, max: number): string[] {
  if (!Array.isArray(v) || v.length > max) throw badRequest('Too many records in one import.');
  return v.map((x) => id({ x }, 'x')!);
}

/** Read-only: which of these IDs are already in the workspace (duplicates from an earlier import). */
on('POST', '/import/check', async (c) => {
  const projectIds = idList(c.body.projectIds ?? [], MAX_PROJECTS);
  const itemIds = idList(c.body.itemIds ?? [], MAX_ITEMS);
  const [p, i] = await Promise.all([existing(c, 'projects', projectIds), existing(c, 'items', itemIds)]);
  return json({ projects: [...p], items: [...i] });
}, { readOnly: true, maxBody: 200_000 });

on('POST', '/import/commit', (c) => write(c, 'import.prototype', async () => {
  const db = c.env.DB;
  const rawProjects = Array.isArray(c.body.projects) ? c.body.projects as Record<string, unknown>[] : [];
  const rawItems = Array.isArray(c.body.items) ? c.body.items as Record<string, unknown>[] : [];
  if (rawProjects.length > MAX_PROJECTS || rawItems.length > MAX_ITEMS) throw badRequest('Too many records in one import.');

  const projects = rawProjects.map((p) => {
    const type = cleanType(p.type) ?? 'General';
    return { id: id(p, 'id')!, name: str(p, 'name', { max: 120, required: true })!, type, color: typeColor(type) };
  });
  const items = rawItems.map((it) => {
    const kind = oneOf(it, 'kind', ['idea', 'note', 'task', 'link'] as const);
    if (!kind) throw badRequest('Unsupported item in import.');
    const url = kind === 'link' ? checkLink(it.url) : null;
    if (url && !url.ok) throw badRequest(url.reason);
    return {
      id: id(it, 'id')!, projectId: id(it, 'projectId', false) ?? null, kind,
      title: str(it, 'title', { max: 500, required: true })!, body: str(it, 'body', { max: 20_000, allowEmpty: true }) ?? '',
      pinned: it.pinned === true && kind !== 'task', done: it.done === true, link: url && url.ok ? url : null,
    };
  });

  const [haveProjects, haveItems] = await Promise.all([
    existing(c, 'projects', projects.map((p) => p.id)),
    existing(c, 'items', items.map((i) => i.id)),
  ]);
  const importIds = new Set(projects.map((p) => p.id));
  for (const it of items) {
    if (it.projectId && !importIds.has(it.projectId) && !haveProjects.has(it.projectId)) throw badRequest('An item refers to a project that is not in this import.');
  }

  const t = now();
  const statements: D1PreparedStatement[] = [];
  const newProjects = projects.filter((p) => !haveProjects.has(p.id));
  for (const p of newProjects) {
    statements.push(db.prepare(
      `INSERT INTO projects (workspace_id, id, name, type, color, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'idea', ?, ?)`,
    ).bind(c.ws, p.id, p.name, p.type, p.color, t, t));
  }
  const newItems = items.filter((i) => !haveItems.has(i.id));
  const nextPos = new Map<string, number>();
  for (const [n, it] of newItems.entries()) {
    // Preserve the export's order: earlier entries were newer in the prototype.
    const at = new Date(Date.parse(t) - n).toISOString();
    if (it.kind === 'task') {
      const task: Task = {
        id: it.id, projectId: it.projectId, title: it.title, dueDate: null, priority: 'normal',
        completedAt: it.done ? t : null, createdAt: at, updatedAt: at, revision: 1, sourceItemId: null, type: 'todo', details: '', recurrence: null, nextDue: null,
      };
      statements.push(...createTaskStatements(db, c.ws, task));
      continue;
    }
    statements.push(db.prepare(
      'INSERT INTO items (workspace_id, id, project_id, kind, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(c.ws, it.id, it.projectId, it.kind, it.title, it.body, at, at));
    if (it.link) {
      statements.push(db.prepare(
        'INSERT INTO links (workspace_id, item_id, url, host, provider, private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
      ).bind(c.ws, it.id, it.link.url, it.link.host, it.link.provider, at, at));
    }
    if (it.pinned && it.projectId) {
      if (!nextPos.has(it.projectId)) {
        const max = await db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM pins WHERE workspace_id = ? AND project_id = ?')
          .bind(c.ws, it.projectId).first<{ p: number }>();
        nextPos.set(it.projectId, (max?.p ?? 0) + 1);
      }
      const pos = nextPos.get(it.projectId)!;
      nextPos.set(it.projectId, pos + 1);
      statements.push(db.prepare(
        'INSERT INTO pins (workspace_id, id, project_id, item_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(c.ws, newId(), it.projectId, it.id, pos, at, at));
    }
  }
  return {
    statements, status: 200,
    body: {
      created: { projects: newProjects.length, items: newItems.length },
      skipped: { projects: projects.length - newProjects.length, items: items.length - newItems.length },
    },
  };
}), { maxBody: 2_000_000 });
