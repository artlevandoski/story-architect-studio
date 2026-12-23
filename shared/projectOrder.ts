// How the Projects page groups and orders projects: Favorite, Active, On hold
// and Completed sections, each in the chosen order.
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

export type SectionKey = 'favorite' | 'active' | 'on_hold' | 'completed';
export interface ProjectSection { key: SectionKey; label: string; projects: Project[] }

const SECTIONS: { key: SectionKey; label: string }[] = [
  { key: 'favorite', label: 'Favorite projects' },
  { key: 'active', label: 'Active projects' },
  { key: 'on_hold', label: 'On hold projects' },
  { key: 'completed', label: 'Completed projects' },
];

/** Each project belongs to one section: a favorite to Favorites whatever its status; ideas, planned and waiting ones to Active. */
export const sectionOf = (p: Project): SectionKey =>
  p.favorite ? 'favorite' : p.state === 'on_hold' || p.state === 'completed' ? p.state : 'active';

/** The sections that have projects, in order, each sorted. */
export function projectSections(list: Project[], sort: ProjectSort): ProjectSection[] {
  const sorted = sortProjects(list, sort);
  return SECTIONS.map((s) => ({ ...s, projects: sorted.filter((p) => sectionOf(p) === s.key) })).filter((s) => s.projects.length);
}

/** The dashboard's "Resume where you left off": the unfinished project used most recently. */
export function resumeProject(list: Project[]): Project | undefined {
  return list
    .filter((p) => p.state !== 'completed')
    .reduce<Project | undefined>((best, p) => (!best || lastUsed(p) > lastUsed(best) ? p : best), undefined);
}
