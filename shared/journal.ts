// The order of the journal: by the day the work was done, then by the time of
// saving. Older entries have no work date and count as the day they were saved.
import { localDateOf } from './dates';
import type { JournalEntry } from './types';

type Dated = Pick<JournalEntry, 'createdAt' | 'workDate'>;

/** The local day an entry belongs to, in the given IANA zone (defaults to the runtime zone). */
export const workDay = (j: Dated, zone?: string): string => j.workDate || localDateOf(new Date(j.createdAt), zone);

/** Newest first. */
export const byWorkDay = (zone?: string) => (a: Dated, b: Dated): number =>
  workDay(b, zone).localeCompare(workDay(a, zone)) || b.createdAt.localeCompare(a.createdAt);

/** The session worked on last, or null. */
export function latestSession<T extends Dated & Pick<JournalEntry, 'kind'>>(entries: T[], zone?: string): T | null {
  return entries.filter((j) => j.kind === 'session').sort(byWorkDay(zone))[0] ?? null;
}
