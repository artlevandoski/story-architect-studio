// The studio's full export: versioned JSON (export.json), readable Markdown per
// project, a calendar file and the original artwork files. The JSON is the
// source of truth for import; Markdown and ICS are for reading elsewhere.
//
// Versioned independently of the app and the database (UPGRADE_POLICY.md):
// readers accept every format version up to their own and refuse newer ones.
// Version 2 (schema 13) adds questions, next steps, where things stand, AI
// details, task types and who made a decision. An older studio would drop them
// without a word, so it must refuse the file.
// Version 3 (schema 14) adds notes from connected AIs that wait for review.
// Version 4 (schema 15) adds new projects they propose.

import { listLines, splitNextAction } from './nextAction';
import type { Standing } from './types';

export const EXPORT_FORMAT = 'story-architect-studio-export';
export const EXPORT_VERSION = 4;

export interface ExportProject {
  id: string; name: string; type: string; color: string; state: string; favorite: boolean; nextAction: string | null;
  coverItemId: string | null; templateKey: string | null; templateVersion: number | null; archivedAt: string | null;
  createdAt: string; updatedAt: string;
  /** Added in schema 10; absent from older exports. */
  lastAction?: string | null;
  /** Added in version 2; absent from older exports. */
  nextSteps?: string | null; standing?: Standing | null;
  /** Added in schema 7; absent from older exports. */
  logoItemId?: string | null; description?: string | null; githubUrl?: string | null; websiteUrl?: string | null;
}
export interface ExportItem {
  id: string; projectId: string | null; kind: string; title: string; body: string; approval: string | null;
  sourceItemId: string | null; assetId: string | null; tags: string[];
  link: { url: string; private: boolean } | null;
  createdAt: string; updatedAt: string;
  /** Added in version 2; absent from older exports. */
  decidedBy?: string | null;
  /** Added in schema 16; absent from older exports. An older studio lists the picture as ordinary artwork, so the version stays. */
  artRole?: string | null;
}
export interface ExportPin { id: string; projectId: string; itemId: string; position: number }
export interface ExportTask {
  itemId: string; dueDate: string | null; priority: string; completedAt: string | null; recurrence: string | null;
  createdAt: string; updatedAt: string;
  /** Added in version 2; absent from older exports. The details are the item's body. */
  type?: string;
}
export interface ExportOccurrence { taskId: string; date: string; completedAt: string }
export interface ExportEvent {
  id: string; projectId: string | null; taskId: string | null; kind: string; title: string; allDay: boolean;
  startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null; zone: string; notes: string;
  recurrence: string | null; exdates: string[]; seriesId: string | null; originalDate: string | null; reminders: number[];
  icsUid: string | null; createdAt: string; updatedAt: string;
}
export interface ExportJournal {
  id: string; projectId: string; kind: string; body: string; nextAction: string | null; blockers: string | null; refs: string | null;
  durationMin: number | null; authorName: string; createdAt: string; updatedAt: string;
  /** Added in schema 11; absent from older exports. */
  workDate?: string | null;
  /** Added in version 2; absent from older exports. */
  aiName?: string | null; commit?: string | null; fullNote?: string | null;
}
export interface ExportQuestion {
  id: string; projectId: string; question: string; status: string; answer: string | null; askedBy: string | null;
  answeredAt: string | null; createdAt: string; updatedAt: string;
}
/** Sent by a connected AI and not reviewed yet. Added ones are in the journal. */
export interface ExportAiNote {
  id: string; projectId: string; aiName: string; note: string; startedAt: string | null; sentAt: string; createdAt: string; updatedAt: string;
}
/** A new project a connected AI proposed, not decided yet. */
export interface ExportAiProposal {
  id: string; aiName: string; name: string; type: string; description: string | null; note: string; sentAt: string; createdAt: string; updatedAt: string;
}
export interface ExportAsset {
  id: string; itemId: string; version: number; contentType: string; bytes: number; digest: string;
  width: number | null; height: number | null; createdAt: string;
  /** Where the original is inside the archive (added by the page that builds the archive). */
  path?: string;
}

export interface ExportData {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  /** Database schema the export was taken from (informational). */
  schema: number;
  workspace: { id: string; name: string };
  includesPrivateLinks: boolean;
  /** Private links left out (when includesPrivateLinks is false). */
  privateLinksOmitted: number;
  projects: ExportProject[];
  items: ExportItem[];
  pins: ExportPin[];
  tasks: ExportTask[];
  taskOccurrences: ExportOccurrence[];
  events: ExportEvent[];
  journal: ExportJournal[];
  /** Added in version 2; read as empty from older exports. */
  questions: ExportQuestion[];
  /** Added in version 3; read as empty from older exports. */
  aiNotes: ExportAiNote[];
  /** Added in version 4; read as empty from older exports. */
  aiProposals: ExportAiProposal[];
  assets: ExportAsset[];
}

export const EXPORT_SCHEMA = 16;

export function exportCounts(d: Pick<ExportData, 'projects' | 'items' | 'tasks' | 'events' | 'journal' | 'questions' | 'aiNotes' | 'aiProposals' | 'assets'>) {
  return {
    projects: d.projects.length, items: d.items.filter((i) => i.kind !== 'task').length, tasks: d.tasks.length,
    events: d.events.length, journal: d.journal.length, questions: d.questions.length, aiNotes: d.aiNotes.length, aiProposals: d.aiProposals.length, artwork: d.assets.length,
  };
}

// ---------- file names ----------

export function slug(text: string, fallback = 'untitled'): string {
  const s = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return s || fallback;
}

/** The name a single downloaded picture gets: its title and version, without characters that file systems refuse. */
export function artworkFileName(title: string, version: number, contentType: string): string {
  const ext = EXT[contentType] ?? 'bin';
  const name = title.replace(/\.(png|jpe?g|webp|gif)$/i, '').replace(/[\\/:*?"<>|\p{C}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const short = [...name].slice(0, 80).join('').replace(/^[. ]+|[. ]+$/g, '');
  return `${short || 'artwork'}-v${version}.${ext}`;
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Archive paths for each project folder and artwork original, unique and stable for one export. */
export function plannedPaths(d: Pick<ExportData, 'projects' | 'items' | 'assets'>) {
  const used = new Set<string>();
  const unique = (base: string, ext = '') => {
    let p = base + ext;
    for (let n = 2; used.has(p); n++) p = `${base}-${n}${ext}`;
    used.add(p);
    return p;
  };
  const folder = new Map<string | null, string>();
  folder.set(null, unique('inbox'));
  for (const p of [...d.projects].sort((a, b) => a.name.localeCompare(b.name))) folder.set(p.id, unique('projects/' + slug(p.name, 'project')));
  const items = new Map(d.items.map((i) => [i.id, i]));
  const asset = new Map<string, string>();
  for (const a of [...d.assets].sort((x, y) => x.itemId.localeCompare(y.itemId) || x.version - y.version)) {
    const item = items.get(a.itemId);
    const dir = folder.get(item?.projectId ?? null) ?? 'inbox';
    asset.set(a.id, unique(`${dir}/artwork/${slug(item?.title ?? 'artwork', 'artwork')}-v${a.version}`, '.' + (EXT[a.contentType] ?? 'bin')));
  }
  return { folder, asset };
}

// ---------- Markdown ----------

const line = (s: string | null | undefined) => (s ?? '').replace(/\r?\n/g, ' ').trim();
const KIND_HEADINGS: [string, string][] = [
  ['idea', 'Ideas'], ['note', 'Notes'], ['decision', 'Decisions'], ['link', 'Links'], ['artwork', 'Artwork'],
];

/** One Markdown file per project folder (and one for unassigned items). */
export function markdownFiles(d: ExportData, paths = plannedPaths(d)): { path: string; text: string }[] {
  const byProject = new Map<string | null, ExportItem[]>();
  for (const i of d.items) byProject.set(i.projectId, [...(byProject.get(i.projectId) ?? []), i]);
  const tasks = new Map(d.tasks.map((t) => [t.itemId, t]));
  const journalBy = new Map<string, ExportJournal[]>();
  for (const j of d.journal) journalBy.set(j.projectId, [...(journalBy.get(j.projectId) ?? []), j]);
  const questionsBy = new Map<string, ExportQuestion[]>();
  for (const q of d.questions) questionsBy.set(q.projectId, [...(questionsBy.get(q.projectId) ?? []), q]);
  const assetsBy = new Map<string, ExportAsset[]>();
  for (const a of d.assets) assetsBy.set(a.itemId, [...(assetsBy.get(a.itemId) ?? []), a]);
  const eventsBy = new Map<string, ExportEvent[]>();
  for (const e of d.events) if (e.projectId && !e.seriesId) eventsBy.set(e.projectId, [...(eventsBy.get(e.projectId) ?? []), e]);

  const section = (items: ExportItem[], folder: string): string[] => {
    const out: string[] = [];
    const taskItems = items.filter((i) => i.kind === 'task');
    if (taskItems.length) {
      out.push('## Tasks', '');
      for (const i of taskItems) {
        const t = tasks.get(i.id);
        const due = t?.dueDate ? ` (due ${t.dueDate}${t.recurrence ? `, repeats ${t.recurrence}` : ''})` : '';
        out.push(`- [${t?.completedAt ? 'x' : ' '}] ${t?.type === 'test' ? '[Test] ' : ''}${line(i.title)}${due}`);
        for (const l of i.body.trim() ? i.body.trim().split(/\r?\n/) : []) out.push(l.trim() ? `  ${l}` : '');
      }
      out.push('');
    }
    for (const [kind, heading] of KIND_HEADINGS) {
      const list = items.filter((i) => i.kind === kind);
      if (!list.length) continue;
      out.push(`## ${heading}`, '');
      for (const i of list) {
        out.push(`### ${line(i.title)}`, '');
        if (i.approval) out.push(`Status: ${i.approval}${i.decidedBy ? `, by ${line(i.decidedBy)}` : ''}`, '');
        if (i.artRole) out.push(`Uploaded as: ${i.artRole}`, '');
        if (i.link) out.push(`<${i.link.url}>${i.link.private ? ' (private)' : ''}`, '');
        for (const a of assetsBy.get(i.id) ?? []) {
          const rel = paths.asset.get(a.id)?.slice(folder.length + 1);
          if (rel) out.push(`![${line(i.title)} v${a.version}](${encodeURI(rel)})`, '');
        }
        if (i.body.trim()) out.push(i.body.trim(), '');
        if (i.tags.length) out.push(`Tags: ${i.tags.join(', ')}`, '');
      }
    }
    return out;
  };

  const files: { path: string; text: string }[] = [];
  for (const p of d.projects) {
    const folder = paths.folder.get(p.id)!;
    const out = [`# ${line(p.name)}`, '', `${p.type} · ${p.state.replace('_', ' ')}${p.favorite ? ' · favorite' : ''}`, ''];
    if (p.description) out.push(p.description, '');
    if (p.githubUrl) out.push(`GitHub: <${p.githubUrl}>`, '');
    if (p.websiteUrl) out.push(`Website: <${p.websiteUrl}>`, '');
    if (p.lastAction) out.push('**Last action:**', '', p.lastAction.trim(), '');
    const next = splitNextAction({ nextAction: p.nextAction, nextSteps: p.nextSteps });
    // Text from before steps existed is exported as it was written.
    if (next && !p.nextSteps) out.push('**Next action:**', '', p.nextAction!.trim(), '');
    else if (next) out.push('**Next action:**', '', next.action, '', ...next.steps.map((x, n) => `${n + 1}. ${x}`), '');
    if (p.standing) {
      out.push('## Where things stand', '', `Reported ${p.standing.date}${p.standing.by ? ` by ${line(p.standing.by)}` : ''}`, '');
      for (const [label, text] of [['Works', p.standing.works], ['Half done', p.standing.halfDone], ['Broken', p.standing.broken]] as const) {
        if (text) out.push(`**${label}:**`, '', ...listLines(text).map((x) => `- ${x}`), '');
      }
    }
    const questions = questionsBy.get(p.id) ?? [];
    if (questions.length) {
      out.push('## Questions', '');
      for (const q of questions) {
        out.push(`- ${line(q.question)} (${q.status}${q.askedBy ? `, asked by ${line(q.askedBy)}` : ''})`);
        if (q.answer) out.push(`  Answer: ${line(q.answer)}`);
      }
      out.push('');
    }
    out.push(...section(byProject.get(p.id) ?? [], folder));
    const events = eventsBy.get(p.id) ?? [];
    if (events.length) {
      out.push('## Calendar', '');
      for (const e of events) out.push(`- ${e.allDay ? e.startDate : e.startAt} ${line(e.title)} (${e.kind}${e.recurrence ? `, repeats ${e.recurrence}` : ''})`);
      out.push('', 'The full calendar is in calendar.ics at the top of this export.', '');
    }
    const journal = journalBy.get(p.id) ?? [];
    if (journal.length) {
      out.push('## Journal', '');
      const day = (j: ExportJournal) => j.workDate || j.createdAt.slice(0, 10);
      for (const j of [...journal].sort((a, b) => day(a).localeCompare(day(b)) || a.createdAt.localeCompare(b.createdAt))) {
        out.push(`### ${day(j)} ${j.kind === 'session' ? 'Session' : 'Entry'}${j.durationMin ? ` (${j.durationMin} min)` : ''}${j.aiName ? `, ${line(j.aiName)}` : ''}`, '');
        if (j.body.trim()) out.push(j.body.trim(), '');
        if (j.nextAction) out.push('Next:', '', j.nextAction.trim(), '');
        if (j.blockers) out.push(`Blockers: ${line(j.blockers)}`, '');
        if (j.commit) out.push(`Commit: ${line(j.commit)}`, '');
        if (j.fullNote) out.push('Full note:', '', ...j.fullNote.trim().split(/\r?\n/).map((l) => `> ${l}`.trimEnd()), '');
      }
    }
    files.push({ path: `${folder}/${slug(p.name, 'project')}.md`, text: out.join('\n').trimEnd() + '\n' });
  }
  const loose = byProject.get(null) ?? [];
  if (loose.length) {
    const folder = paths.folder.get(null)!;
    files.push({ path: `${folder}/inbox.md`, text: ['# Inbox (no project)', '', ...section(loose, folder)].join('\n').trimEnd() + '\n' });
  }
  return files;
}

export function readme(d: ExportData): string {
  const c = exportCounts(d);
  return [
    'Story Architect Studio export',
    '',
    `Exported ${d.exportedAt} from workspace "${d.workspace.name}".`,
    `Contains ${c.projects} projects, ${c.items} items, ${c.tasks} tasks, ${c.events} events, ${c.journal} journal entries, ${c.questions} questions and ${c.artwork} artwork files.`,
    d.includesPrivateLinks ? 'Private links are included.' : `Private links are left out (${d.privateLinksOmitted}).`,
    'Items in the trash are not included.',
    '',
    'export.json   Everything, in a versioned format the studio can import again.',
    'calendar.ics  Events and dated tasks, for any calendar app.',
    'projects/     One folder per project: a Markdown summary and its original artwork.',
    'inbox/        Ideas and items not filed in a project.',
    '',
    'Every artwork file is the original you uploaded; export.json lists its SHA-256 checksum.',
    '',
  ].join('\n');
}

// ---------- reading an export back ----------

export class ExportFormatError extends Error {}

/** Checks the outer shape of export.json. The server validates every field again. */
export function parseExport(json: unknown): ExportData {
  if (!json || typeof json !== 'object') throw new ExportFormatError('export.json is not valid.');
  const d = json as Partial<ExportData>;
  if (d.format !== EXPORT_FORMAT) throw new ExportFormatError('This is not a Story Architect Studio export.');
  if (typeof d.version !== 'number' || d.version < 1) throw new ExportFormatError('This export has no format version.');
  if (d.version > EXPORT_VERSION) throw new ExportFormatError('This export was made by a newer version of the studio. Update the studio first.');
  for (const key of ['projects', 'items', 'pins', 'tasks', 'taskOccurrences', 'events', 'journal', 'assets'] as const) {
    if (!Array.isArray(d[key])) throw new ExportFormatError(`export.json is missing ${key}.`);
  }
  if (d.questions === undefined && d.version < 2) d.questions = [];
  if (!Array.isArray(d.questions)) throw new ExportFormatError('export.json is missing questions.');
  if (d.aiNotes === undefined && d.version < 3) d.aiNotes = [];
  if (!Array.isArray(d.aiNotes)) throw new ExportFormatError('export.json is missing aiNotes.');
  if (d.aiProposals === undefined && d.version < 4) d.aiProposals = [];
  if (!Array.isArray(d.aiProposals)) throw new ExportFormatError('export.json is missing aiProposals.');
  return d as ExportData;
}

// ---------- import plan ----------

export type RestoreKind = 'projects' | 'items' | 'tasks' | 'events' | 'pins' | 'journal' | 'questions' | 'aiNotes' | 'aiProposals' | 'assets';
export interface RestoreStep { kind: RestoreKind | 'links'; records: Record<string, unknown>[] }

/** IDs per kind, for asking the studio which records already exist. */
export function restoreIds(d: ExportData): Record<RestoreKind, string[]> {
  return {
    projects: d.projects.map((p) => p.id), items: d.items.map((i) => i.id), tasks: d.tasks.map((t) => t.itemId),
    events: d.events.map((e) => e.id), pins: d.pins.map((p) => p.id), journal: d.journal.map((j) => j.id),
    questions: d.questions.map((q) => q.id), aiNotes: d.aiNotes.map((x) => x.id), aiProposals: d.aiProposals.map((x) => x.id),
    assets: d.assets.map((a) => a.id),
  };
}

/** The studio takes 2 MB per request; full notes can fill that long before a chunk is full. */
export const MAX_CHUNK_BYTES = 1_500_000;
const chunks = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const x of list) {
    const own = encoder.encode(JSON.stringify(x)).length + 1;
    const last = out[out.length - 1];
    if (!last || last.length >= size || bytes + own > MAX_CHUNK_BYTES) { out.push([x]); bytes = own; } else { last.push(x); bytes += own; }
  }
  return out;
};

/**
 * The commit requests, in dependency order, without artwork (the page adds
 * asset records once it has made thumbnails). References that need their
 * target to exist first (an item's source, a project's cover) come last.
 */
export function restoreSteps(d: ExportData, size = 200): RestoreStep[] {
  const occ = new Map<string, ExportOccurrence[]>();
  for (const o of d.taskOccurrences) occ.set(o.taskId, [...(occ.get(o.taskId) ?? []), o]);
  const steps: RestoreStep[] = [];
  const add = (kind: RestoreStep['kind'], records: Record<string, unknown>[]) => {
    for (const c of chunks(records, size)) steps.push({ kind, records: c });
  };
  add('projects', d.projects.map((p) => ({ ...p })));
  add('items', d.items.map(({ sourceItemId: _s, assetId: _a, ...i }) => ({ ...i })));
  add('tasks', d.tasks.map((t) => ({ ...t, occurrences: occ.get(t.itemId) ?? [] })));
  // A series before its edited occurrences.
  add('events', [...d.events].sort((a, b) => Number(!!a.seriesId) - Number(!!b.seriesId)).map((e) => ({ ...e })));
  add('pins', d.pins.map((p) => ({ ...p })));
  add('journal', d.journal.map((j) => ({ ...j })));
  add('questions', d.questions.map((q) => ({ ...q })));
  add('aiNotes', d.aiNotes.map((x) => ({ ...x })));
  add('aiProposals', d.aiProposals.map((x) => ({ ...x })));
  const itemIds = new Set(d.items.map((i) => i.id));
  add('links', [
    ...d.items.filter((i) => i.sourceItemId && itemIds.has(i.sourceItemId)).map((i) => ({ itemId: i.id, sourceItemId: i.sourceItemId })),
    ...d.projects.filter((p) => p.coverItemId && itemIds.has(p.coverItemId)).map((p) => ({ projectId: p.id, coverItemId: p.coverItemId })),
    ...d.projects.filter((p) => p.logoItemId && itemIds.has(p.logoItemId)).map((p) => ({ projectId: p.id, logoItemId: p.logoItemId })),
  ]);
  return steps;
}
