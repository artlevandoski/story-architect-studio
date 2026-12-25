// Full workspace export (DATA_PROTECTION.md): everything that is not in the
// trash, in the versioned format in shared/exportFormat.ts. Artwork bytes are
// not included here; the page fetches each original through the normal,
// authorized media route and checks it against the digest listed here.
import { json } from './http';
import { cleanType, typeColor } from '../../shared/projectTypes';
import { on, s, toStanding, type Row } from './api';
import {
  EXPORT_FORMAT, EXPORT_SCHEMA, EXPORT_VERSION,
  type ExportAiNote, type ExportAiProposal, type ExportAsset, type ExportData, type ExportEvent, type ExportItem, type ExportJournal, type ExportProject, type ExportQuestion,
} from '../../shared/exportFormat';

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const list = (v: unknown): unknown[] => { try { const x = JSON.parse(String(v ?? '[]')); return Array.isArray(x) ? x : []; } catch { return []; } };

on('GET', '/export', async (c) => {
  const db = c.env.DB;
  const ws = c.ws;
  const withPrivate = c.url.searchParams.get('privateLinks') === '1';
  const live = (alias: string) => `${alias}.workspace_id = ? AND ${alias}.deleted_at IS NULL`;
  const [wsRow, projects, items, pins, tasks, occ, events, journal, questions, aiNotes, aiProposals, assets] = await db.batch([
    db.prepare('SELECT id, name FROM workspaces WHERE id = ?').bind(ws),
    db.prepare(`SELECT * FROM projects p WHERE ${live('p')} ORDER BY p.created_at`).bind(ws),
    db.prepare(`SELECT i.*, l.url AS link_url, l.private AS link_private,
        (SELECT json_group_array(t.name) FROM item_tags x JOIN tags t ON t.workspace_id = x.workspace_id AND t.id = x.tag_id
          WHERE x.workspace_id = i.workspace_id AND x.item_id = i.id) AS tags_json
      FROM items i LEFT JOIN links l ON l.workspace_id = i.workspace_id AND l.item_id = i.id AND l.deleted_at IS NULL
      WHERE ${live('i')} ORDER BY i.created_at`).bind(ws),
    db.prepare(`SELECT * FROM pins x WHERE ${live('x')} ORDER BY x.project_id, x.position`).bind(ws),
    db.prepare(`SELECT t.* FROM tasks t JOIN items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.deleted_at IS NULL
      WHERE ${live('t')} ORDER BY t.created_at`).bind(ws),
    db.prepare('SELECT * FROM task_occurrences WHERE workspace_id = ? ORDER BY task_id, occurrence_date').bind(ws),
    db.prepare(`SELECT * FROM events e WHERE ${live('e')} ORDER BY e.series_id IS NOT NULL, e.created_at`).bind(ws),
    db.prepare(`SELECT j.*, u.display_name AS author_name FROM journal_entries j JOIN users u ON u.id = j.author_id
      WHERE ${live('j')} ORDER BY j.created_at`).bind(ws),
    db.prepare(`SELECT * FROM questions q WHERE ${live('q')} ORDER BY q.created_at`).bind(ws),
    db.prepare("SELECT * FROM ai_sessions WHERE workspace_id = ? AND status = 'waiting' ORDER BY sent_at").bind(ws),
    db.prepare("SELECT * FROM ai_proposals WHERE workspace_id = ? AND status = 'waiting' ORDER BY sent_at").bind(ws),
    db.prepare(`SELECT * FROM assets a WHERE ${live('a')} AND a.status = 'ready' ORDER BY a.item_id, a.version`).bind(ws),
  ]);
  const rows = (r: D1Result | undefined) => (r?.results ?? []) as Row[];

  const projectIds = new Set(rows(projects).map((r) => String(r.id)));
  let privateLinksOmitted = 0;
  const itemList: ExportItem[] = [];
  for (const r of rows(items)) {
    // An item of a trashed project is trashed with it; skip anything orphaned defensively.
    if (r.project_id !== null && !projectIds.has(String(r.project_id))) continue;
    if (r.kind === 'link' && r.link_private === 1 && !withPrivate) { privateLinksOmitted++; continue; }
    itemList.push({
      id: String(r.id), projectId: s(r.project_id), kind: String(r.kind), title: String(r.title), body: String(r.body ?? ''),
      approval: s(r.approval_state), decidedBy: s(r.decided_by), artRole: s(r.art_role), sourceItemId: s(r.source_item_id), assetId: s(r.asset_id),
      tags: (list(r.tags_json) as string[]).sort((a, b) => a.localeCompare(b)),
      link: r.link_url ? { url: String(r.link_url), private: r.link_private === 1 } : null,
      createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    });
  }
  const itemIds = new Set(itemList.map((i) => i.id));
  const taskIds = new Set(rows(tasks).map((r) => String(r.item_id)).filter((id) => itemIds.has(id)));

  const data: ExportData = {
    format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: new Date().toISOString(), schema: EXPORT_SCHEMA,
    workspace: { id: String(rows(wsRow)[0]?.id ?? ws), name: String(rows(wsRow)[0]?.name ?? '') },
    includesPrivateLinks: withPrivate, privateLinksOmitted,
    projects: rows(projects).map((r): ExportProject => ({
      id: String(r.id), name: String(r.name), type: String(r.type), color: typeColor(String(r.type)), state: String(r.state),
      favorite: r.favorite === 1, lastAction: s(r.last_action), nextAction: s(r.next_action),
      nextSteps: s(r.next_steps), standing: toStanding(r),
      coverItemId: r.cover_item_id && itemIds.has(String(r.cover_item_id)) ? String(r.cover_item_id) : null,
      logoItemId: r.logo_item_id && itemIds.has(String(r.logo_item_id)) ? String(r.logo_item_id) : null,
      description: s(r.description), githubUrl: s(r.github_url), websiteUrl: s(r.website_url),
      templateKey: s(r.template_key), templateVersion: n(r.template_version), archivedAt: s(r.archived_at),
      createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    })),
    items: itemList,
    pins: rows(pins).filter((r) => itemIds.has(String(r.item_id)) && projectIds.has(String(r.project_id)))
      .map((r) => ({ id: String(r.id), projectId: String(r.project_id), itemId: String(r.item_id), position: Number(r.position) })),
    tasks: rows(tasks).filter((r) => taskIds.has(String(r.item_id))).map((r) => ({
      itemId: String(r.item_id), dueDate: s(r.due_date), priority: String(r.priority), type: r.task_type === 'test' ? 'test' : 'todo', completedAt: s(r.completed_at),
      recurrence: s(r.recurrence), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    })),
    taskOccurrences: rows(occ).filter((r) => taskIds.has(String(r.task_id)))
      .map((r) => ({ taskId: String(r.task_id), date: String(r.occurrence_date), completedAt: String(r.completed_at) })),
    events: rows(events)
      .filter((r) => (r.project_id === null || projectIds.has(String(r.project_id))) && (r.task_id === null || taskIds.has(String(r.task_id))))
      .map((r): ExportEvent => ({
        id: String(r.id), projectId: s(r.project_id), taskId: s(r.task_id), kind: String(r.kind), title: String(r.title),
        allDay: r.all_day === 1, startAt: s(r.start_at), endAt: s(r.end_at), startDate: s(r.start_date), endDate: s(r.end_date),
        zone: String(r.zone), notes: String(r.notes ?? ''), recurrence: s(r.recurrence), exdates: list(r.exdates) as string[],
        seriesId: s(r.series_id), originalDate: s(r.original_date), reminders: list(r.reminders) as number[], icsUid: s(r.ics_uid),
        createdAt: String(r.created_at), updatedAt: String(r.updated_at),
      })),
    journal: rows(journal).filter((r) => projectIds.has(String(r.project_id))).map((r): ExportJournal => ({
      id: String(r.id), projectId: String(r.project_id), kind: String(r.kind), body: String(r.body ?? ''), nextAction: s(r.next_action),
      blockers: s(r.blockers), refs: s(r.refs), durationMin: n(r.duration_min), workDate: s(r.work_date),
      aiName: s(r.ai_name), commit: s(r.commit_ref), fullNote: s(r.full_note), authorName: String(r.author_name ?? ''),
      createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    })),
    questions: rows(questions).filter((r) => projectIds.has(String(r.project_id))).map((r): ExportQuestion => ({
      id: String(r.id), projectId: String(r.project_id), question: String(r.question), status: String(r.status), answer: s(r.answer),
      askedBy: s(r.asked_by), answeredAt: s(r.answered_at), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    })),
    aiNotes: rows(aiNotes).filter((r) => projectIds.has(String(r.project_id))).map((r): ExportAiNote => ({
      id: String(r.id), projectId: String(r.project_id), aiName: String(r.ai_name), note: String(r.note), startedAt: s(r.started_at), sentAt: String(r.sent_at),
      createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    })),
    aiProposals: rows(aiProposals).map((r): ExportAiProposal => ({
      id: String(r.id), aiName: String(r.ai_name), name: String(r.name), type: String(r.type), description: s(r.description), note: String(r.note),
      sentAt: String(r.sent_at), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    })),
    assets: rows(assets).filter((r) => itemIds.has(String(r.item_id))).map((r): ExportAsset => ({
      id: String(r.id), itemId: String(r.item_id), version: Number(r.version), contentType: String(r.content_type),
      bytes: Number(r.bytes), digest: String(r.digest), width: n(r.width), height: n(r.height), createdAt: String(r.created_at),
    })),
  };
  // Event series whose edited occurrences were dropped above still list them as exdates; nothing else refers to them.
  const seriesIds = new Set(data.events.filter((e) => !e.seriesId).map((e) => e.id));
  data.events = data.events.filter((e) => !e.seriesId || seriesIds.has(e.seriesId));
  return json(data);
});
