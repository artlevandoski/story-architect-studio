// How the Projects page orders and groups projects: favorites pinned first,
// then the chosen sort; completed projects in their own section at the end.
import type { Project } from './types';

export type ProjectSort = 'recent' | 'name';
export const PROJECT_SORTS: { value: ProjectSort; label: string }[] = [
  { value: 'recent', label: 'Last used' },
  { value: 'name', label: 'A–Z' },
];

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const lastUsed = (p: Project) => p.lastUsedAt ?? p.updatedAt;

export function sortProjects(list: Project[], sort: ProjectSort): Project[] {
  return [...list].sort((a, b) =>
    Number(b.favorite) - Number(a.favorite)
    || (sort === 'name'
      ? byName.compare(a.name, b.name) || lastUsed(b).localeCompare(lastUsed(a))
      : lastUsed(b).localeCompare(lastUsed(a)) || byName.compare(a.name, b.name))
    || a.id.localeCompare(b.id));
}

/** Splits into the main list and the Completed section, each sorted. */
export function groupProjects(list: Project[], sort: ProjectSort): { current: Project[]; completed: Project[] } {
  return {
    current: sortProjects(list.filter((p) => p.state !== 'completed'), sort),
    completed: sortProjects(list.filter((p) => p.state === 'completed'), sort),
  };
}

/** The dashboard's "Resume where you left off": the unfinished project used most recently. */
export function resumeProject(list: Project[]): Project | undefined {
  return list
    .filter((p) => p.state !== 'completed')
    .reduce<Project | undefined>((best, p) => (!best || lastUsed(p) > lastUsed(best) ? p : best), undefined);
}
