// How the Projects page groups and orders projects: Favorites, then one
// section per status, each in the chosen order. Or all of them, A to Z.
import type { Project, ProjectState } from './types';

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

/** Every project from A to Z, favorites in their alphabetical place too. */
export function allProjects(list: Project[]): Project[] {
  return [...list].sort((a, b) => byName.compare(a.name, b.name) || lastUsed(b).localeCompare(lastUsed(a)) || a.id.localeCompare(b.id));
}

export type SectionKey = 'favorite' | ProjectState;
export interface ProjectSection { key: SectionKey; label: string; projects: Project[] }

const SECTIONS: { key: SectionKey; label: string }[] = [
  { key: 'favorite', label: 'Favorite projects' },
  { key: 'active', label: 'Active projects' },
  { key: 'planning', label: 'Planning' },
  { key: 'waiting', label: 'Waiting' },
  { key: 'idea', label: 'Idea' },
  { key: 'on_hold', label: 'On hold' },
  { key: 'completed', label: 'Completed' },
];

/** Each project belongs to one section: a favorite to Favorites whatever its status, any other to its status. */
export const sectionOf = (p: Project): SectionKey => (p.favorite ? 'favorite' : p.state);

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
