import { describe, expect, it } from 'vitest';
import { groupProjects, resumeProject, sortProjects } from '../../shared/projectOrder';
import type { Project } from '../../shared/types';

const p = (id: string, name: string, over: Partial<Project> = {}): Project => ({
  id, name, type: 'General', color: '#7BF2BD', state: 'active', favorite: false, lastAction: null, nextAction: null,
  createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z', revision: 1,
  coverItemId: null, coverAssetId: null, logoItemId: null, logoAssetId: null, description: null, githubUrl: null, websiteUrl: null,
  templateKey: null, sessionStartedAt: null, ...over,
});

const list = [
  p('1', 'banana', { lastUsedAt: '2027-03-01T00:00:00.000Z' }),
  p('2', 'Apple', { lastUsedAt: '2027-01-05T00:00:00.000Z' }),
  p('3', 'cherry', { favorite: true, lastUsedAt: '2027-01-02T00:00:00.000Z' }),
  p('4', 'Date', { state: 'completed', lastUsedAt: '2027-04-01T00:00:00.000Z' }),
  p('5', 'Avocado', { favorite: true, state: 'completed', lastUsedAt: '2027-01-01T00:00:00.000Z' }),
  p('6', 'Chapter 10', { updatedAt: '2027-02-01T00:00:00.000Z' }),
  p('7', 'Chapter 9', { updatedAt: '2027-02-02T00:00:00.000Z' }),
];
const names = (l: Project[]) => l.map((x) => x.name);

describe('projects page order', () => {
  it('pins favorites first, then the most recently used', () => {
    const { current } = groupProjects(list, 'recent');
    expect(names(current)).toEqual(['cherry', 'banana', 'Chapter 9', 'Chapter 10', 'Apple']);
  });
  it('sorts A to Z ignoring case and reading numbers as numbers, favorites still first', () => {
    expect(names(sortProjects(list.filter((x) => x.state !== 'completed'), 'name')))
      .toEqual(['cherry', 'Apple', 'banana', 'Chapter 9', 'Chapter 10']);
  });
  it('keeps completed projects in their own section, favorites first there too', () => {
    const { completed } = groupProjects(list, 'name');
    expect(names(completed)).toEqual(['Avocado', 'Date']);
    expect(names(groupProjects(list, 'recent').completed)).toEqual(['Avocado', 'Date']);
  });

  it('resumes the unfinished project used most recently, favorite or not', () => {
    expect(resumeProject(list)?.name).toBe('banana');
    expect(resumeProject(list.filter((x) => x.name !== 'banana'))?.name).toBe('Chapter 9');
    expect(resumeProject(list.filter((x) => x.state === 'completed'))).toBeUndefined();
  });
});
