// Reads the "Studio summary" block at the top of a note an AI wrote. No screen,
// database or network here, so the paste form and a later AI connection can
// share it. It never guesses: text without the block gives null.
import { isValidLocalDate } from './dates';
import type { TaskType } from './types';

/** One list entry: its line, and any lines indented under it. */
export interface NoteItem { text: string; more: string }
export interface NoteTask extends NoteItem { type: TaskType }

/** Every value is null or empty when the note says "None", leaves it blank or lacks the label. */
export interface AiNote {
  project: string | null;
  studioId: string | null;
  /** YYYY-MM-DD, or null. workDateText is what the note says when that is not a date. */
  workDate: string | null;
  workDateText: string | null;
  aiName: string | null;
  commit: string | null;
  done: string | null;
  whereItStands: string | null;
  works: string | null;
  halfDone: string | null;
  broken: string | null;
  nextAction: string | null;
  steps: string | null;
  tasks: NoteTask[];
  finished: string[];
  questions: NoteItem[];
  ownerDecisions: NoteItem[];
  aiDecisions: NoteItem[];
  ideas: NoteItem[];
  /** Labels that are not in the block at all. */
  missing: string[];
}

type Key = 'project' | 'studioId' | 'workDate' | 'ai' | 'commit' | 'done' | 'where' | 'works' | 'halfDone' | 'broken'
  | 'next' | 'steps' | 'tasks' | 'finished' | 'questions' | 'ownerDecisions' | 'aiDecisions' | 'ideas';

const LABELS: [Key, string, RegExp][] = [
  ['project', 'Project', /^project$/],
  ['studioId', 'Studio ID', /^(story architect )?studio id$/],
  ['workDate', 'Work date', /^work date$/],
  ['ai', 'AI', /^ai$/],
  ['commit', 'Commit', /^commit$/],
  ['done', 'Done this session', /^done this session$/],
  ['where', 'Where it stands', /^where (it|things) stands?$/],
  ['works', 'Works', /^works$/],
  ['halfDone', 'Half done', /^half[ -]done$/],
  ['broken', 'Broken', /^broken$/],
  ['next', 'Next action', /^next action$/],
  ['steps', 'Steps', /^steps$/],
  ['tasks', 'Tasks to add', /^tasks to add$/],
  ['finished', 'Tasks finished', /^tasks finished$/],
  // Any name works here, so the owner's is not part of the format.
  ['questions', 'Questions', /^questions( for .{1,60})?$/],
  ['aiDecisions', 'Decisions by AI', /^decisions by (the )?ais?$/],
  ['ownerDecisions', 'Decisions by you', /^decisions by .{1,60}$/],
  ['ideas', 'Ideas', /^ideas$/],
];
const LISTS: ReadonlySet<Key> = new Set<Key>(['tasks', 'finished', 'questions', 'ownerDecisions', 'aiDecisions', 'ideas', 'steps']);

const keyOf = (label: string): Key | null => {
  const l = label.toLowerCase().replace(/\s+/g, ' ').trim();
  return LABELS.find(([, , re]) => re.test(l))?.[0] ?? null;
};

const LIST_MARK = /^(?:[-*+•]|\d{1,3}[.)])\s+/;
const indentOf = (line: string) => line.replace(/\t/g, '    ').search(/\S|$/);
const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const plain = (t: string) => t.replace(/\*\*|__/g, '').trim();
const isTitle = (line: string) => {
  const h = HEADING.exec(line);
  // "## Studio summary", or the same words alone in bold.
  if (!h && !/^\s*(\*\*|__)/.test(line)) return false;
  return /^studio summary:?$/i.test(plain(h ? h[1]! : line));
};

/** "Works: x", "**Works:** x" or "**Works**: x", when the words before the colon are a known label. */
function labelLine(line: string): { key: Key; rest: string } | null {
  const text = HEADING.exec(line)?.[1] ?? line.trim();
  const m = /^(\*\*|__)?([^:*]{1,80}?)\s*(?:\1)?\s*:\s*(.*)$/.exec(text);
  if (m) {
    const key = keyOf(m[2]!.replace(/^__|__$/g, ''));
    // The closing mark of "**Works:**" is left at the start of the value.
    if (key) return { key, rest: (m[1] && m[3]!.startsWith(m[1]) ? m[3]!.slice(m[1].length) : m[3]!).trim() };
  }
  // A heading, or bold words alone, may leave out the colon.
  const bare = HEADING.test(line) || /^(\*\*|__).+\1$/.test(text) ? keyOf(plain(text)) : null;
  return bare && { key: bare, rest: '' };
}

/** "None", "N/A", a lone dash, or the template's own hint. */
const isNone = (t: string) => {
  const v = plain(t).replace(/^`|`$/g, '').trim();
  return !v || /^[-–—]+$/.test(v) || /^\(?(none|n\/a|nothing)( (known|yet|so far|right now|this session|to report))?\)?[.!]?$/i.test(v)
    || /^\(one sentence(, starting with a verb)?\)$/i.test(v) || /^yyyy-mm-dd$/i.test(v);
};

/** The lines of the summary block, without its title or fence. Null when there is none. */
function blockLines(text: string): string[] | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]!)?.[1];
    if (f) { fence = !fence ? f : f[0] === fence[0] && f.length >= fence.length ? null : fence; continue; }
    if (!isTitle(lines[i]!)) continue;
    let from = i + 1;
    if (!fence) {
      // The title may stand above the fence instead of inside it.
      let n = from;
      while (n < lines.length && !lines[n]!.trim()) n++;
      const below = FENCE.exec(lines[n] ?? '')?.[1];
      if (below) { fence = below; from = n + 1; }
    }
    const out: string[] = [];
    let inner = false;
    for (const line of lines.slice(from)) {
      const g = FENCE.exec(line)?.[1];
      if (g && fence && g[0] === fence[0] && g.length >= fence.length) break;
      if (g) { inner = !inner; continue; }
      if (!inner && ((HEADING.test(line) && !labelLine(line)) || /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line))) break;
      out.push(line);
    }
    if (out.some((l) => labelLine(l.trim().replace(LIST_MARK, '')))) return out;
    fence = null;
  }
  return null;
}

/** Splits lines into entries. Deeper list lines become details; other indented lines continue the entry. */
function items(lines: string[]): NoteItem[] {
  const filled = lines.filter((l) => l.trim());
  const marked = filled.filter((l) => LIST_MARK.test(l.trim()));
  const top = marked.length ? Math.min(...marked.map(indentOf)) : -1;
  const out: { text: string; more: string[] }[] = [];
  for (const line of filled) {
    const t = line.trim();
    const at = indentOf(line);
    const last = out[out.length - 1];
    if (top < 0 || !last || (LIST_MARK.test(t) && at <= top)) out.push({ text: t.replace(LIST_MARK, ''), more: [] });
    else if (LIST_MARK.test(t) || last.more.length) last.more.push(t.replace(LIST_MARK, ''));
    else last.text += ' ' + t;
  }
  return out.map((i) => ({ text: i.text.trim(), more: i.more.join('\n') })).filter((i) => !isNone(i.text));
}

const TAG = /^(?:\[[ xX]?\]\s*)?(?:\*\*|__|`)?\[\s*(test|to[ -]?do)\s*\](?:\*\*|__|`)?\s*:?\s*/i;
const CHECKBOX = /^\[[ xX]?\]\s*/;

export function parseAiNote(text: string): AiNote | null {
  const lines = blockLines(text);
  if (!lines) return null;

  // Some notes make every label a list line ("- Works: ..."). Only then are list lines read as labels.
  const first = lines.find((l) => labelLine(l.trim().replace(LIST_MARK, '')))!;
  const listed = !labelLine(first);
  const depth = indentOf(first);
  const values = new Map<Key, string[]>();
  let open: Key | null = null;
  let gap = false;
  for (const line of lines) {
    if (!line.trim()) { gap = true; if (open) values.get(open)!.push(''); continue; }
    const isLabelPlace = indentOf(line) <= depth && LIST_MARK.test(line.trim()) === listed;
    const label = isLabelPlace ? labelLine(listed ? line.trim().replace(LIST_MARK, '') : line) : null;
    if (label) {
      open = label.key;
      // A label written twice adds to its first value.
      const v = values.get(open) ?? [];
      if (label.rest) v.push(label.rest);
      values.set(open, v);
    } else if (open) {
      const v = values.get(open)!;
      // Text after a finished list is no longer part of the block's value.
      const after = gap && LISTS.has(open) && v.some((l) => l.trim()) && indentOf(line) <= depth && !LIST_MARK.test(line.trim());
      if (after) open = null;
      else v.push(line);
    }
    gap = false;
  }

  const list = (k: Key) => items(values.get(k) ?? []);
  const block = (k: Key): string | null => {
    const v = (values.get(k) ?? []).map((l) => l.trimEnd());
    const kept = v.filter((l) => !isNone(l.trim().replace(LIST_MARK, '')) || !l.trim());
    const shift = Math.min(...kept.filter((l) => l.trim()).map(indentOf));
    return kept.map((l) => l.replace(/\t/g, '    ').slice(shift)).join('\n').replace(/\n{3,}/g, '\n\n').trim() || null;
  };
  const oneLine = (k: Key): string | null => list(k).map((i) => [i.text, i.more].filter(Boolean).join(' ')).join(' ').trim() || null;
  const bare = (k: Key) => oneLine(k)?.replace(/^[`<*"“]+|[`>*"”]+$/g, '').trim() || null;

  const date = bare('workDate');
  const found = date && /\d{4}-\d{2}-\d{2}/.exec(date)?.[0];
  const workDate = found && isValidLocalDate(found) ? found : null;
  // Extra lines under the next action are its steps.
  const [next, ...under] = list('next');
  const steps = [next?.more, ...under.flatMap((i) => [i.text, i.more]), ...list('steps').flatMap((i) => [i.text, i.more])].filter(Boolean).join('\n');

  return {
    project: bare('project'), studioId: bare('studioId')?.toLowerCase() ?? null,
    workDate, workDateText: workDate ? null : date,
    aiName: bare('ai'), commit: bare('commit'),
    done: block('done'), whereItStands: oneLine('where'),
    works: block('works'), halfDone: block('halfDone'), broken: block('broken'),
    nextAction: next?.text ?? null, steps: steps || null,
    tasks: list('tasks').flatMap((i) => {
      const tag = TAG.exec(i.text);
      const text = i.text.replace(tag ? TAG : CHECKBOX, '').trim();
      return isNone(text) ? [] : [{ text, more: i.more, type: tag && /^test$/i.test(tag[1]!) ? 'test' as const : 'todo' as const }];
    }),
    finished: list('finished').map((i) => i.text.replace(TAG.test(i.text) ? TAG : CHECKBOX, '').trim()).filter((t) => !isNone(t)),
    questions: list('questions'), ownerDecisions: list('ownerDecisions'), aiDecisions: list('aiDecisions'), ideas: list('ideas'),
    missing: LABELS.filter(([k]) => !values.has(k)).map(([, name]) => name),
  };
}

// ---------- possible passwords and keys ----------

export interface PossibleSecret { line: number; what: string; shown: string }

const SECRETS: [string, RegExp][] = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an access key', /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_(?:pat)_[A-Za-z0-9_]{20,}|\bglpat-[A-Za-z0-9_-]{16,}|\bA(?:KIA|SIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{30,}|\bxox[abeprs]-[A-Za-z0-9-]{10,}/],
  ['a sign-in token', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|\bBearer\s+[A-Za-z0-9._~+/-]{20,}/],
  ['a password in a web address', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{3,}@/i],
  ['a password or key', /\b(?:password|passwd|passphrase|pwd|secret|api[ _-]?key|access[ _-]?key|(?:auth|access|api)[ _-]?token|client[ _-]?secret)\b["'`*]*\s*(?:is\s+|[:=]\s*)["'`*]*([^\s"'`*,;]{6,})/i],
];
const HARMLESS = /^(?:[<[({$%*•x.]|your|none|not|same|stored|saved|changed|removed|redacted|hidden|example|placeholder|required|process\.|env\.|n\/a|https?:)/i;

/** Lines that look like they hold a password or key. A warning for the person, never a guarantee. */
export function possibleSecrets(text: string): PossibleSecret[] {
  return text.split(/\r\n|\r|\n/).flatMap((line, n) => {
    for (const [what, re] of SECRETS) {
      const m = re.exec(line);
      if (!m) continue;
      const value = m[1] ?? m[0];
      // An ordinary word after "password is" is not a password.
      if (m[1] && (HARMLESS.test(value) || (/\bis\s+["'`*]*$/i.test(line.slice(0, m.index + m[0].length - value.length)) && /^[a-z]+[.!]?$/.test(value)))) continue;
      return [{ line: n + 1, what, shown: what === 'a private key' ? value : value.slice(0, 4) + '…' }];
    }
    return [];
  });
}

/** For comparing titles: letter case, spacing, marks and a final full stop do not matter. */
export const sameText = (t: string) => t.toLowerCase().replace(/[`*]|__/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
