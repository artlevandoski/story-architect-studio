import { describe, expect, it } from 'vitest';
import { buildBrief } from '../../shared/aiBrief';
import { PATH_PLACEHOLDER } from '../../shared/localPaths';
import type { Item, ProjectDetail, Question, Task } from '../../shared/types';

const brief = (body: string) => buildBrief({
  detail: {
    project: { id: 'p', name: 'Harbor', type: 'Novel', description: null, nextAction: null, nextSteps: null, standing: null },
    items: [], pins: [], tasks: [], journal: [], questions: [],
    lastSession: { id: 'j', kind: 'session', body, blockers: null, commit: 'abc1234', aiName: 'Claude Code', authorName: 'Robin', workDate: '2026-12-25', createdAt: '2026-12-25T10:00:00.000Z' },
  } as unknown as ProjectDetail,
  since: null, today: '2026-12-25', ending: 'paste',
});

describe('the last session in the update for an AI', () => {
  it('keeps a list as a list, one point per line', () => {
    expect(brief('- Wrote chapter one\n- Fixed the map')).toContain('by Claude Code.\n\n- Wrote chapter one\n- Fixed the map\n- Commit: abc1234\n');
  });
  it('keeps a single text as one point', () => {
    expect(brief('Wrote chapter one')).toContain('\n\n- Wrote chapter one\n- Commit: abc1234\n');
    expect(brief('- Wrote chapter one')).not.toContain('- - ');
  });
});

describe('the brief', () => {
  const item = (over: Partial<Item>): Item => ({
    id: Math.random().toString(36), projectId: 'p', kind: 'note', title: 't', body: '', approval: null, decidedBy: null, tags: [], link: null, asset: null,
    createdAt: '', updatedAt: '', revision: 1, ...over,
  });
  const outline = item({ title: 'Outline', body: 'Part one\n\nDraft in C:\\Users\\Robin\\night.docx and \\\\nas\\share\\x' });
  const chat = item({ kind: 'link', title: 'Plot chat', body: 'The long one', link: { url: 'https://claude.ai/chat/1', host: 'claude.ai', provider: 'Claude', private: true } });
  const make = (project: object, chosen?: Item[], more: object = {}) => buildBrief({
    detail: {
      project: { id: 'p', name: 'Harbor', type: 'Novel', description: null, nextAction: null, nextSteps: null, standing: null, ...project },
      items: [outline, chat, item({ kind: 'decision', title: 'First person', approval: 'approved' }), item({ kind: 'decision', title: 'A prologue', approval: 'proposed' }), item({ kind: 'artwork', title: 'Cover art' })],
      pins: [], tasks: [], journal: [], questions: [], lastSession: null, ...more,
    } as unknown as ProjectDetail,
    since: null, today: '2026-12-25', ending: 'paste', ...(chosen && { chosen }),
  });

  it('leaves out notes, links and artwork unless they are chosen', () => {
    const text = make({});
    for (const t of ['Outline', 'Plot chat', 'claude.ai', 'Cover art']) expect(text).not.toContain(t);
  });
  it('adds chosen notes in full and chosen links, without local paths, before the note format', () => {
    const text = make({}, [chat, outline]);
    expect(text).toContain(`## Notes from the owner\n\n### Outline\n\nPart one\n\nDraft in ${PATH_PLACEHOLDER} and ${PATH_PLACEHOLDER}\n`);
    expect(text).toContain('## Links from the owner\n\n- Plot chat (Claude): https://claude.ai/chat/1\n  The long one\n');
    expect(text).not.toMatch(/Robin|nas/);
    expect(text.indexOf('Plot chat')).toBeLessThan(text.indexOf('## Ending the session'));
  });
  it('never cuts the choice short', () => {
    const many = Array.from({ length: 45 }, (_, n) => item({ title: `Note ${n + 1}.`, body: 'x' }));
    expect(make({}, many)).toContain('### Note 45.');
  });
  it('tells approved decisions from proposed ones', () => {
    const text = make({});
    expect(text).toMatch(/## Approved decisions\n\n[^#]*- First person/);
    expect(text).toMatch(/## Decisions not approved yet\n\n[^#]*- A prologue/);
  });
  it('includes the steps, where things stand, tasks and questions', () => {
    const text = make({ nextAction: 'Revise chapter two', nextSteps: 'Read it aloud\n- Cut the prologue', standing: { works: 'Chapter one', halfDone: null, broken: 'The ending', date: '2026-12-20', by: 'Claude Code' } }, [], {
      tasks: [{ id: 't', title: 'Print a proof', type: 'test', details: 'On A4.', completedAt: null, createdAt: '', dueDate: null }] as unknown as Task[],
      questions: [{ id: 'q', question: 'Which ending?', status: 'open', updatedAt: '' }, { id: 'r', question: 'Old one', status: 'dismissed', updatedAt: '' }] as unknown as Question[],
    });
    expect(text).toContain('Revise chapter two\n1. Read it aloud\n2. Cut the prologue');
    expect(text).toContain('Reported 2026-12-20 by Claude Code.\n\n- Works:\n  - Chapter one\n- Broken:\n  - The ending');
    expect(text).toContain('- [Test] Print a proof\n  On A4.');
    expect(text).toContain('## Questions still waiting for the owner\n\n- Which ending?');
    expect(text).toMatch(/dismissed\n\nDo not ask these again\.\n\n- Old one/);
  });
  it('never brings back a next action left on the last session', () => {
    const text = make({}, [], { lastSession: { id: 'j', kind: 'session', body: 'Wrote', nextAction: 'Old step', blockers: null, commit: null, aiName: null, authorName: 'Robin', workDate: '2026-12-25', createdAt: '2026-12-25T10:00:00.000Z' } });
    expect(text).toContain('None recorded.');
    expect(text).not.toContain('Old step');
  });
});
