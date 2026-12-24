import { describe, expect, it } from 'vitest';
import { parseAiNote } from '../../shared/aiNote';
import { alreadyThere, finishedMatches, isOlder, matchProject, newEntries, projectChanges } from '../../shared/noteReview';
import type { Item, JournalEntry, Project, Question, Task } from '../../shared/types';

const A = '692adc2a-3219-4b9a-a89d-28f47d1fa7e1', B = 'aa5a3aba-d795-468c-8b50-eb5bcc2ab595';
const project = (id: string, name: string, over: Partial<Project> = {}) => ({ id, name, lastAction: null, nextAction: null, nextSteps: null, standing: null, ...over }) as Project;
const here = project(A, 'Harbor Lights'), other = project(B, 'Older Project');
const task = (id: string, title: string, over: Partial<Task> = {}) => ({ id, title, completedAt: null, recurrence: null, ...over }) as Task;
const note = (body: string) => parseAiNote(`## Studio summary\n${body}`)!;

describe('which project a note is for', () => {
  it('goes by Studio ID first, then by name', () => {
    const all = [here, other];
    expect(matchProject(note(`Project: Older Project\nStudio ID: ${A}`), here, all)).toEqual({ kind: 'here', named: true });
    expect(matchProject(note(`Project: Harbor Lights\nStudio ID: ${B}`), here, all)).toEqual({ kind: 'other', project: other });
    expect(matchProject(note('Project: harbor lights'), here, all)).toEqual({ kind: 'here', named: true });
    expect(matchProject(note('Project: Older Project'), here, all)).toEqual({ kind: 'other', project: other });
    expect(matchProject(note('Project: Harbor'), here, all)).toEqual({ kind: 'unknown', name: 'Harbor' });
    expect(matchProject(note('Project: Twin'), here, [here, project('x', 'Twin'), project('y', 'Twin')])).toEqual({ kind: 'unknown', name: 'Twin' });
    expect(matchProject(note('Project: None\nIdeas: x'), here, all)).toEqual({ kind: 'here', named: false });
  });
});

describe('what a note adds', () => {
  const known = {
    tasks: [task('1', 'Fix the map flicker'), task('2', 'Write the store description', { completedAt: 'x' }), task('3', 'Water the plants', { recurrence: 'FREQ=DAILY' })],
    questions: [{ question: 'Feet or meters?', status: 'answered' } as Question],
    items: [{ kind: 'decision', title: 'Save maps per harbor' }, { kind: 'note', title: 'Harbor photos' }] as Item[],
  };
  it('marks what is already there, and lines written twice', () => {
    const list = newEntries(note(`Tasks to add:
- [Test] fix the map  flicker.
- [To do] Write the store description
- New one
- New one
Questions for Robin: Feet or meters?
Decisions by Robin: Save maps per harbor
Ideas: Harbor photos`));
    expect(list.map((e) => alreadyThere(e, known, list))).toEqual([
      'Already in your tasks', 'Already done in your tasks', null, 'Twice in this note', 'Already answered', 'Already in your decisions', null,
    ]);
    expect(list.find((e) => e.kind === 'decision')!.by).toBe('owner');
  });
  it('keeps every word of a very long line', () => {
    const long = 'word '.repeat(300).trim();
    const [e] = newEntries(note(`Ideas: ${long}`));
    expect(e!.text.length).toBeLessThan(200);
    expect(e!.more).toBe(long);
  });
  it('suggests finished tasks and only calls the same words exact', () => {
    const m = finishedMatches(note('Tasks finished:\n- Fix the map flicker\n- Write the store description\n- Water the plants\n- Something else'), known.tasks);
    expect(m.map((x) => [x.taskId, x.exact, x.done])).toEqual([['1', true, false], [null, false, true], [null, false, false], [null, false, false]]);
    expect(finishedMatches(note('Tasks finished: Fixed map flicker on phones'), known.tasks)[0]).toMatchObject({ taskId: '1', exact: false });
  });
});

describe('what a note changes', () => {
  const was = project(A, 'Harbor Lights', { lastAction: 'Before', nextAction: 'Ship it', nextSteps: 'Build\nTag', standing: { works: 'All', halfDone: 'Some', broken: 'One', date: '2026-12-01', by: null } });
  it('changes nothing when it says None', () => {
    expect(projectChanges(note('Works: None\nHalf done: None\nBroken:\nNext action: None\nSteps: None\nWhere it stands: None'), was, '2026-12-20')).toEqual({ lastAction: null, next: null, standing: null });
  });
  it('replaces all three parts when one has content', () => {
    expect(projectChanges(note('AI: Claude Code\nBroken: Two\nWorks: None'), was, '2026-12-20').standing).toEqual({ works: null, halfDone: null, broken: 'Two', date: '2026-12-20', by: 'Claude Code' });
  });
  it('keeps the steps when the same next action comes without any', () => {
    expect(projectChanges(note('Next action: Ship it.'), was, '2026-12-20').next).toBeNull();
    expect(projectChanges(note('Next action: Ship it\nSteps:\n- Build\n- Tag'), was, '2026-12-20').next).toBeNull();
    expect(projectChanges(note('Next action: Ship it\nSteps: Push'), was, '2026-12-20').next).toEqual({ action: 'Ship it', steps: 'Push' });
    expect(projectChanges(note('Next action: Rest'), was, '2026-12-20').next).toEqual({ action: 'Rest', steps: '' });
  });
  it('says which notes are older', () => {
    const last = { kind: 'session', workDate: '2026-12-10', createdAt: '2026-12-11T00:00:00Z' } as JournalEntry;
    expect([isOlder('2026-12-09', last), isOlder('2026-12-10', last), isOlder('2026-01-01', null)]).toEqual([true, false, false]);
  });
});
