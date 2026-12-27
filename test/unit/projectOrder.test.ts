import { describe, expect, it } from 'vitest';
import { allProjects, projectSections, resumeProject, sortProjects } from '../../shared/projectOrder';
import { artworkFileName } from '../../shared/exportFormat';
import type { Project } from '../../shared/types';

const p = (id: string, name: string, over: Partial<Project> = {}): Project => ({
  id, name, type: 'General', color: '#7BF2BD', state: 'active', favorite: false, lastAction: null, nextAction: null, nextSteps: null, standing: null,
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
  const grouped = (l: Project[], sort: 'recent' | 'name' = 'recent') => projectSections(l, sort).map((x) => [x.key, names(x.projects)]);
  it('puts each project in one section, favorites first whatever their status', () => {
    const more = [...list, p('8', 'Egg', { state: 'on_hold' }), p('9', 'Fig', { state: 'on_hold', favorite: true }), p('10', 'Grape', { state: 'waiting' }),
      p('11', 'Hazel', { state: 'idea' }), p('12', 'Iris', { state: 'planning' }), p('13', 'Jam', { state: 'idea', favorite: true })];
    expect(grouped(more, 'name')).toEqual([
      ['favorite', ['Avocado', 'cherry', 'Fig', 'Jam']],
      ['active', ['Apple', 'banana', 'Chapter 9', 'Chapter 10']],
      ['planning', ['Iris']],
      ['waiting', ['Grape']],
      ['idea', ['Hazel']],
      ['on_hold', ['Egg']],
      ['completed', ['Date']],
    ]);
  });
  it('sorts by last use and leaves out empty sections', () => {
    expect(grouped(list)).toEqual([['favorite', ['cherry', 'Avocado']], ['active', ['banana', 'Chapter 9', 'Chapter 10', 'Apple']], ['completed', ['Date']]]);
    expect(grouped([])).toEqual([]);
  });
  it('sorts A to Z ignoring case and reading numbers as numbers, favorites still first', () => {
    expect(names(sortProjects(list.filter((x) => x.state !== 'completed'), 'name')))
      .toEqual(['cherry', 'Apple', 'banana', 'Chapter 9', 'Chapter 10']);
  });
  it('lists every project A to Z, favorites and completed ones in their place', () => {
    expect(names(allProjects(list))).toEqual(['Apple', 'Avocado', 'banana', 'Chapter 9', 'Chapter 10', 'cherry', 'Date']);
  });
  it('resumes the unfinished project used most recently, favorite or not', () => {
    expect(resumeProject(list)?.name).toBe('banana');
    expect(resumeProject(list.filter((x) => x.name !== 'banana'))?.name).toBe('Chapter 9');
    expect(resumeProject(list.filter((x) => x.state === 'completed'))).toBeUndefined();
  });
});

describe('downloaded image names', () => {
  it('uses the title and version, without what file systems refuse', () => {
    expect(artworkFileName('Cover art', 2, 'image/jpeg')).toBe('Cover art-v2.jpg');
    expect(artworkFileName('scan.PNG', 1, 'image/png')).toBe('scan-v1.png');
    expect(artworkFileName('../a: "b" / c?', 1, 'image/webp')).toBe('a b c-v1.webp');
    expect(artworkFileName('Été 🌙', 1, 'image/gif')).toBe('Été 🌙-v1.gif');
    expect(artworkFileName('...', 1, 'image/png')).toBe('artwork-v1.png');
  });
});
