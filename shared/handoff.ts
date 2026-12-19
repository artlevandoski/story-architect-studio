import type { Item, JournalEntry, Project, Task } from './types';
import { CONVERSATION_PROVIDERS } from './links';

// AI Workspace handoff. Built entirely on the device from data already loaded:
// no model call, no subscription and nothing sent anywhere. The result is shown
// in an editable preview before the user copies it.

export const HANDOFF_FORMATS = ['markdown', 'text', 'claude', 'agents'] as const;
export type HandoffFormat = (typeof HANDOFF_FORMATS)[number];
export const HANDOFF_FORMAT_LABELS: Record<HandoffFormat, string> = {
  markdown: 'Markdown', text: 'Plain text', claude: 'CLAUDE.md', agents: 'AGENTS.md',
};

export interface HandoffInput {
  project: Project;
  latestSession: JournalEntry | null;
  openTasks: Task[];
  items: Item[];
  /** IDs of notes the user selected. Nothing else from notes is included. */
  selectedNoteIds: string[];
  includePrivateLinks: boolean;
  includeOtherLinks: boolean;
}

export const PATH_PLACEHOLDER = '[local path removed]';

// Each pattern captures the text to keep before the path in group 1.
const LOCAL_PATH_PATTERNS = [
  /()\bfile:\/\/\S+/gi,
  /()\b[A-Za-z]:[\\/][^\s"'<>|]*/g, // C:\Users\... or C:/Users/...
  /()\\\\[^\s"'<>|]+/g, // \\server\share
  /(^|\s)~\/[^\s"'<>|]*/gm,
  /(^|\s)\/(?:Users|home|Volumes|mnt)\/[^\s"'<>|]*/gm,
];

/** Removes local file paths so device details never leave the device in a handoff. */
export function redactLocalPaths(text: string): string {
  return LOCAL_PATH_PATTERNS.reduce((out, re) => out.replace(re, `$1${PATH_PLACEHOLDER}`), text);
}

/** Links that go into a handoff: AI conversations by default, never private ones unless asked. */
export function handoffLinks(input: Pick<HandoffInput, 'items' | 'includePrivateLinks' | 'includeOtherLinks'>): Item[] {
  return input.items.filter((i) =>
    i.kind === 'link' && i.link &&
    (input.includePrivateLinks || !i.link.private) &&
    (input.includeOtherLinks || CONVERSATION_PROVIDERS.has(i.link.provider)));
}

export function buildHandoff(input: HandoffInput, format: HandoffFormat): string {
  const { project } = input;
  const decisions = input.items.filter((i) => i.kind === 'decision' && i.approval === 'approved');
  const notes = input.items.filter((i) => i.kind === 'note' && input.selectedNoteIds.includes(i.id));
  const links = handoffLinks(input);
  const focus = input.latestSession?.nextAction || project.nextAction;

  const md = format !== 'text';
  const h1 = (t: string) => (md ? `# ${t}` : t.toUpperCase());
  const h2 = (t: string) => (md ? `## ${t}` : `${t}\n${'-'.repeat(t.length)}`);
  const li = (t: string) => `- ${t}`;
  const lines: string[] = [];

  if (format === 'claude') {
    lines.push(h1(`${project.name} | Project context for Claude`), '',
      'Read this file before working on the project. It was written by the project owner in Story Architect Studio.', '');
  } else if (format === 'agents') {
    lines.push(h1(`${project.name} | AGENTS.md`), '',
      'Context and working agreements for coding and writing agents on this project.', '');
  } else {
    lines.push(h1(project.name), '');
  }
  lines.push(`${project.type} project. Status: ${statusLabel(project.state)}.`, '');

  lines.push(h2('Current focus'), '');
  // A longer next action keeps its paragraphs instead of being squeezed into one bullet.
  if (focus?.includes('\n')) lines.push(focus.trim(), '');
  else lines.push(li(focus || 'No next action recorded yet.'));
  if (input.latestSession) {
    const s = input.latestSession;
    if (s.body) lines.push(li(`Last session: ${oneLine(s.body)}`));
    if (s.blockers) lines.push(li(`Blockers: ${oneLine(s.blockers)}`));
    if (s.refs) lines.push(li(`References: ${oneLine(s.refs)}`));
  }
  lines.push('');

  if (input.openTasks.length) {
    lines.push(h2('Open tasks'), '');
    for (const t of input.openTasks) lines.push(md ? `- [ ] ${t.title}${t.dueDate ? ` (due ${t.dueDate})` : ''}` : li(`${t.title}${t.dueDate ? ` (due ${t.dueDate})` : ''}`));
    lines.push('');
  }

  if (decisions.length) {
    lines.push(h2('Approved decisions'), '');
    for (const d of decisions) lines.push(li(d.body ? `${d.title}: ${oneLine(d.body)}` : d.title));
    lines.push('');
  }

  for (const n of notes) {
    lines.push(h2(n.title), '', n.body.trim() || '(empty note)', '');
  }

  if (links.length) {
    lines.push(h2(links.every((l) => CONVERSATION_PROVIDERS.has(l.link!.provider)) ? 'Saved conversations' : 'Saved links'), '');
    for (const l of links) lines.push(md ? `- [${l.title}](${l.link!.url}) (${l.link!.provider})` : li(`${l.title} (${l.link!.provider}): ${l.link!.url}`));
    lines.push('');
  }

  if (format === 'claude' || format === 'agents') {
    lines.push(h2('Working agreements'), '',
      li('Treat the approved decisions above as settled unless the owner reopens them.'),
      li('Ask before changing scope, spending money or touching live services.'),
      li('Do not invent assets, links or facts that are not listed here.'), '');
  }

  return redactLocalPaths(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n');
}

function oneLine(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

function statusLabel(state: Project['state']) {
  return ({ idea: 'Idea', planning: 'Planning', active: 'Active', waiting: 'Waiting', on_hold: 'On hold', completed: 'Completed' } as const)[state];
}
