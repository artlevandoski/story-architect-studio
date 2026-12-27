// The project update an AI reads at the start of a session, or the owner copies
// into a chat. Built from data already loaded: nothing here contacts an AI.
import { redactLocalPaths } from './localPaths';
import { listLines, splitNextAction } from './nextAction';
import { workDay } from './journal';
import type { Item, ProjectDetail, Question } from './types';

/** The block a note has to start with. shared/aiNote.ts reads it. */
export const noteTemplate = (projectName: string, projectId: string, today: string) => `## Studio summary
Project: ${projectName}
Studio ID: ${projectId}
Work date: ${today}
AI: (your product name)
Commit: (short Git commit ID, or None)
Done this session:
Where it stands: (one sentence)
Works:
Half done:
Broken:
Next action: (one sentence, starting with a verb)
Steps:
Tasks to add: (start each with [Test] or [To do])
Tasks finished: (the exact task names)
Questions for the owner:
Decisions by the owner:
Decisions by AI:
Ideas:`;

export const NOTE_RULES = `Keep every label, one list entry per line. Write "None" where there is nothing to say; it changes nothing. If Works, Half done or Broken has content, the three replace what is saved, so fill in all three. Under "Decisions by the owner" put only what the owner chose or approved. Never report work, tests or decisions that did not happen. Include no passwords, keys or private addresses. After the block, add a "## Details" section with anything worth keeping.`;

/** What an AI does to set up a new project from the work at hand. The owner only fills the gaps. */
export const kickoffGuide = (input: { today: string; types: readonly string[]; projects: string[] }) => `# Set up a new project

Nothing is created yet. You gather, the owner checks it in the studio, and only then does the project exist.

1. Use what you already have: this conversation and, if you can read files, the README, notes, plans and recent Git history of the folder you work in. Only read. Leave out passwords, keys, private addresses and anything about other people.
2. Check the list of projects below. If one of them is this work, ask the owner whether to start a session on it instead.
3. Ask the owner only what you could not find and what matters, in one message, five questions at most. Usually: the name, what it is for and for whom, where it stands today, and what comes next. If they want to skip a question, put it under "Questions for the owner".
4. Call propose_project. Mark guesses as guesses, or ask. Never invent progress, tasks or decisions.

Types: ${input.types.join(', ')}. A short type of your own is fine when none fits.

## Projects you may read

${input.projects.length ? input.projects.map((n) => `- ${line(n, 120)}`).join('\n') : 'None.'}

## The starting note

It has no Project or Studio ID line. "Done this session" is what exists so far. Do not repeat the next action or its steps under "Tasks to add": those are for other work.

${'```text'}
${noteTemplate('', '', input.today).split('\n').filter((l) => !/^(Project|Studio ID):/.test(l)).join('\n')}
${'```'}

${NOTE_RULES}
`;

export interface BriefInput {
  detail: ProjectDetail;
  /** When this AI last read the project. Null: never, so nothing is marked as new. */
  since: string | null;
  today: string;
  zone?: string;
  /** How the note goes back: a connected AI calls a tool, otherwise the owner pastes it. */
  ending: 'tool' | 'paste';
  /** Notes and links the owner ticked for this one brief. Never added by themselves. */
  chosen?: Item[];
}

const LIMIT = 40;
const line = (t: string, max = 600) => {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 2) + ' …' : one;
};

export function buildBrief({ detail, since, today, zone, ending, chosen = [] }: BriefInput): string {
  const { project } = detail;
  const out: string[] = [];
  const isNew = (at: string | null | undefined) => !!since && !!at && at > since;
  const mark = (at: string | null | undefined) => (isNew(at) ? '**New:** ' : '');
  const section = (title: string, rows: string[], intro?: string) => {
    if (!rows.length) return;
    out.push(`## ${title}`, '', ...(intro ? [intro, ''] : []), ...rows.slice(0, LIMIT));
    // Never cut without a word.
    if (rows.length > LIMIT) out.push(`- (${rows.length - LIMIT} more are only in the studio)`);
    out.push('');
  };
  const newest = <T extends { updatedAt: string }>(list: T[]) => [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  out.push(`# ${project.name}`, '', `Project update from Story Architect Studio, ${today}. ${project.type} project.`, `Studio ID: ${project.id}`, '');
  if (project.description) out.push(line(project.description, 2000), '');
  if (since) out.push('Entries marked **New** were added, answered or changed since you last read this project.', '');

  const next = splitNextAction(project);
  out.push('## Next action', '', next ? next.action : 'None recorded.', ...(next?.steps ?? []).map((s, n) => `${n + 1}. ${s}`), '');

  if (project.standing) {
    const { works, halfDone, broken, date, by } = project.standing;
    section('Where things stand', [['Works', works], ['Half done', halfDone], ['Broken', broken]].flatMap(([label, text]) =>
      (text ? [`- ${label}:`, ...listLines(text).map((l) => `  - ${line(l)}`)] : [])), `Reported ${date}${by ? ` by ${by}` : ''}.`);
  }

  const q = newest(detail.questions);
  const answered = (x: Question) => `- ${mark(x.answeredAt ?? x.updatedAt)}${line(x.question)}\n  Answer: ${line(x.answer ?? '', 2000)}`;
  section("The owner's answers", q.filter((x) => x.status === 'answered').map(answered), 'These are settled. Do not ask them again.');
  section('Questions still waiting for the owner', q.filter((x) => x.status === 'open').map((x) => `- ${line(x.question)}`));
  section('Questions the owner dismissed', q.filter((x) => x.status === 'dismissed').map((x) => `- ${mark(x.updatedAt)}${line(x.question)}`), 'Do not ask these again.');

  const decisions = newest(detail.items.filter((i) => i.kind === 'decision'));
  const decided = (state: string) => decisions.filter((d) => d.approval === state)
    .map((d) => `- ${mark(d.updatedAt)}${line(d.title)}${d.body ? `: ${line(d.body)}` : ''}${d.decidedBy ? ` (${d.decidedBy})` : ''}`);
  section('Approved decisions', decided('approved'), 'Settled unless the owner reopens them.');
  section('Decisions not approved yet', decided('proposed'), 'Suggestions only. The owner has not agreed to these, so do not rely on them.');
  section('Decisions no longer in force', decided('superseded'), 'Do not follow these.');

  const open = detail.tasks.filter((t) => !t.completedAt);
  if (!open.length) out.push('## Open tasks', '', 'None in the studio.', '');
  section('Open tasks', open.map((t) => `- ${mark(t.createdAt)}${t.type === 'test' ? '[Test] ' : ''}${line(t.title)}${t.dueDate ? ` (due ${t.dueDate})` : ''}${t.details ? `\n  ${line(t.details)}` : ''}`));
  section('Finished tasks', [...detail.tasks].filter((t) => t.completedAt).sort((a, b) => b.completedAt!.localeCompare(a.completedAt!))
    .slice(0, LIMIT).map((t) => `- ${mark(t.completedAt)}${line(t.title)}`), 'The latest ones.');

  const s = detail.lastSession;
  if (s) {
    section('Last session', [
      // A session from a note keeps its list, one point per line.
      ...listLines(s.body).map((l) => `- ${line(l, 3000)}`), ...(s.blockers ? [`- Blocked by: ${line(s.blockers)}`] : []), ...(s.commit ? [`- Commit: ${line(s.commit)}`] : []),
    ], `${workDay(s, zone)}, by ${s.aiName || s.authorName}.`);
  }

  // Picked one by one, so all of them go in, notes in full.
  const notes = chosen.filter((i) => i.kind === 'note');
  if (notes.length) out.push('## Notes from the owner', '', ...notes.flatMap((n) => [`### ${line(n.title)}`, '', n.body.trim() || '(empty note)', '']));
  const links = chosen.filter((i) => i.kind === 'link' && i.link);
  if (links.length) out.push('## Links from the owner', '', ...links.map((l) => `- ${line(l.title)} (${l.link!.provider}): ${l.link!.url}${l.body ? `\n  ${line(l.body)}` : ''}`), '');

  // The project's own text ends here; local folders in it stay private.
  const body = redactLocalPaths(out.join('\n'));
  const end = ending === 'tool'
    ? ['When the owner says the session is over, call end_session with a note that starts with this block. The owner reviews it before anything is saved.']
    : ['When I say the session is over, write one note that starts with this block, in a single code block I can copy.'];
  return `${body.trim()}\n\n## Ending the session\n\n${end.join('\n')}\n\n${'```text'}\n${noteTemplate(project.name, project.id, today)}\n${'```'}\n\n${NOTE_RULES}\n`;
}
