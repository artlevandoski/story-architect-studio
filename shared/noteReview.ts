// What adding an AI note would change in a project. The review screen shows this
// before anything is saved.
import { sameText, type AiNote, type NoteItem } from './aiNote';
import { workDay } from './journal';
import { listLines, splitNextAction } from './nextAction';
import {
  MAX_LAST_ACTION_LENGTH,
  type Item, type JournalEntry, type Project, type ProjectDetail, type Standing, type Task, type TaskType,
} from './types';

export type ProjectMatch =
  /** The note is for this project, or names none. */
  | { kind: 'here'; named: boolean }
  /** The note is for another project in the studio. */
  | { kind: 'other'; project: Project }
  /** The note names a project the studio cannot tell: none, or several, have that name. */
  | { kind: 'unknown'; name: string };

/** By Studio ID, then by the exact name (letter case aside). */
export function matchProject(note: AiNote, here: Project, all: Project[]): ProjectMatch {
  const byId = note.studioId ? [here, ...all].find((p) => p.id.toLowerCase() === note.studioId) : undefined;
  if (byId) return byId.id === here.id ? { kind: 'here', named: true } : { kind: 'other', project: byId };
  if (!note.project) return note.studioId ? { kind: 'unknown', name: note.studioId } : { kind: 'here', named: false };
  const name = sameText(note.project);
  if (sameText(here.name) === name) return { kind: 'here', named: true };
  const named = all.filter((p) => sameText(p.name) === name);
  return named.length === 1 ? { kind: 'other', project: named[0]! } : { kind: 'unknown', name: note.project };
}

export type NewKind = 'task' | 'question' | 'decision' | 'idea';
export interface NewEntry {
  /** Stays the same when the review is refreshed, so edits are kept. */
  key: string;
  kind: NewKind; text: string; more: string;
  type?: TaskType;
  /** Decisions: the owner's are approved, an AI's are proposed. */
  by?: 'owner' | 'ai';
}

/** Everything the note would add, in the order it is shown. Long lines keep their full text as details. */
export function newEntries(note: AiNote): NewEntry[] {
  const make = (kind: NewKind, list: NoteItem[], extra: Partial<NewEntry> = {}, tag = '') => list.map((i, n): NewEntry => ({
    key: `${kind}${tag}-${n}`, kind, ...extra,
    ...(kind === 'question' ? { text: [i.text, i.more].filter(Boolean).join('\n'), more: '' }
      : i.text.length > 500 ? { text: i.text.slice(0, 120).replace(/\s+\S*$/, '') + '…', more: [i.text, i.more].filter(Boolean).join('\n') }
        : { text: i.text, more: i.more }),
  }));
  return [
    ...make('task', note.tasks).map((e, n) => ({ ...e, type: note.tasks[n]!.type })),
    ...make('question', note.questions),
    ...make('decision', note.ownerDecisions, { by: 'owner' }, '-owner'),
    ...make('decision', note.aiDecisions, { by: 'ai' }, '-ai'),
    ...make('idea', note.ideas),
  ];
}

type Known = Pick<ProjectDetail, 'items' | 'tasks' | 'questions'>;
/** Why an entry need not be added, or null. Checked against its text as edited. */
export function alreadyThere(entry: Pick<NewEntry, 'key' | 'kind' | 'text'>, d: Known, others: Pick<NewEntry, 'key' | 'kind' | 'text'>[]): string | null {
  const t = sameText(entry.text);
  if (!t) return null;
  if (entry.kind === 'task') {
    const same = d.tasks.filter((x) => sameText(x.title) === t);
    if (same.length) return same.some((x) => !x.completedAt) ? 'Already in your tasks' : 'Already done in your tasks';
  } else if (entry.kind === 'question') {
    const same = d.questions.find((x) => sameText(x.question) === t);
    if (same) return same.status === 'open' ? 'Already in your questions' : `Already ${same.status}`;
  } else if (d.items.some((x: Item) => x.kind === entry.kind && sameText(x.title) === t)) {
    return entry.kind === 'decision' ? 'Already in your decisions' : 'Already in your ideas';
  }
  const at = others.findIndex((o) => o.key === entry.key);
  return others.slice(0, Math.max(0, at)).some((o) => o.kind === entry.kind && sameText(o.text) === t) ? 'Twice in this note' : null;
}

export interface FinishedMatch { key: string; text: string; taskId: string | null; exact: boolean; done: boolean }

const FILLER = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'all', 'now']);
const words = (t: string) => new Set(sameText(t).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !FILLER.has(w)));
/** How much of the shorter title is in the other, from 0 to 1. "Fixed" counts as "fix". Two words at least. */
function likeness(a: string, b: string): number {
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return 0;
  const shared = [...x].filter((w) => [...y].some((v) => v.startsWith(w) || w.startsWith(v))).length;
  return shared < 2 ? 0 : Math.min(1, shared / Math.min(x.size, y.size));
}
/** Repeating tasks are finished one date at a time, so a note cannot tick them. */
export const canFinish = (t: Task) => !t.completedAt && !t.recurrence;

/** The open task each finished line most likely means. Only the same words count as exact. */
export function finishedMatches(note: AiNote, tasks: Task[]): FinishedMatch[] {
  const open = tasks.filter(canFinish);
  const used = new Set<string>();
  const out = note.finished.map((text, n): FinishedMatch => {
    const hit = open.find((t) => !used.has(t.id) && sameText(t.title) === sameText(text));
    if (hit) used.add(hit.id);
    return { key: `finished-${n}`, text, taskId: hit?.id ?? null, exact: !!hit, done: !hit && tasks.some((t) => t.completedAt && sameText(t.title) === sameText(text)) };
  });
  for (const m of out) {
    if (m.taskId || m.done) continue;
    const best = open.filter((t) => !used.has(t.id)).map((t) => ({ t, score: likeness(t.title, m.text) })).sort((a, b) => b.score - a.score)[0];
    if (best && best.score >= 0.6) { m.taskId = best.t.id; used.add(best.t.id); }
  }
  return out;
}

export interface ProjectChanges {
  lastAction: string | null;
  next: { action: string; steps: string } | null;
  standing: Standing | null;
}

/** What the note changes in the project itself. Null parts stay as they are. */
export function projectChanges(note: AiNote, project: Project, date: string): ProjectChanges {
  const done = note.done && (note.done.length <= MAX_LAST_ACTION_LENGTH ? note.done : listLines(note.done)[0]!.slice(0, 500));
  const last = note.whereItStands ?? done;
  const now = splitNextAction(project);
  const steps = note.steps ?? '';
  const sameAction = !!now && !!note.nextAction && sameText(now.action) === sameText(note.nextAction);
  // The same action without steps says nothing new about them.
  const sameNext = sameAction && (!steps || listLines(steps).join('\n') === now.steps.join('\n'));
  const { works, halfDone, broken } = note;
  const was = project.standing;
  const reported = !!(works || halfDone || broken);
  const by = note.aiName;
  const sameStanding = !!was && was.works === works && was.halfDone === halfDone && was.broken === broken && was.date === date && was.by === by;
  return {
    lastAction: last && last !== project.lastAction ? last : null,
    next: note.nextAction && !sameNext ? { action: note.nextAction, steps } : null,
    standing: reported && !sameStanding ? { works, halfDone, broken, date, by } : null,
  };
}

/** Whether the work was done before the latest session's day. */
export const isOlder = (date: string, last: JournalEntry | null, zone?: string): boolean => !!last && date < workDay(last, zone);

