// A project's next action: one line to do, with separate steps.
//
// Text saved before steps existed stays as it is in the database: its first line
// is shown as the action and the lines after it as the steps.
import type { Project } from './types';

export interface NextAction { action: string; steps: string[] }

/** A line without its list mark ("- ", "* ", "2. ", "[ ] "). */
const unmarked = (line: string) => line.trim().replace(/^(?:[-*•]\s+|\d{1,3}[.)]\s+)?(?:\[[ xX]\]\s+)?/, '').trim();

/** Each non-empty line of a text, without list marks. */
export const listLines = (text: string | null | undefined): string[] => (text ?? '').split(/\r?\n/).map(unmarked).filter(Boolean);

/** The action and its steps, or null when there is no next action. */
export function splitNextAction(p: Pick<Project, 'nextAction'> & { nextSteps?: string | null }): NextAction | null {
  if (!p.nextAction?.trim()) return null;
  if (p.nextSteps) return { action: p.nextAction.trim(), steps: listLines(p.nextSteps) };
  const [action = p.nextAction.trim(), ...steps] = listLines(p.nextAction);
  return { action, steps };
}

/** Both parts as one text, the way a session keeps them in the journal. */
export const joinNextAction = (action: string, steps: string | null | undefined): string =>
  [action.trim(), (steps ?? '').trim()].filter(Boolean).join('\n');

/** The first line of a longer text, for one-line places. */
export const firstLine = (text: string | null | undefined): string => (text ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
