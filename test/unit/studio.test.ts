import { describe, expect, it } from 'vitest';
import { checkLink, looksLikeLink, providerFor } from '../../shared/links';
import { buildHandoff, redactLocalPaths, PATH_PLACEHOLDER, type HandoffInput } from '../../shared/handoff';
import { decodeDataImage, parsePrototypeExport, planCounts, planPrototypeImport, stableId } from '../../shared/prototype';
import { TEMPLATES } from '../../shared/templates';
import { ID_RE } from '../../shared/ids';
import { PROJECT_TYPES, type Item, type Project, type Question, type Task } from '../../shared/types';

describe('links', () => {
  it('detects providers by host suffix', () => {
    expect(providerFor('www.dropbox.com')).toBe('Dropbox');
    expect(providerFor('gist.github.com')).toBe('GitHub');
    expect(providerFor('studio.suno.com')).toBe('Suno');
    expect(providerFor('notdropbox.com')).toBe('Website');
  });
  it('keeps query strings and fragments and refuses unsafe links', () => {
    const c = checkLink('https://suno.com/song/abc?sh=XYZ#t=30');
    expect(c).toMatchObject({ ok: true, url: 'https://suno.com/song/abc?sh=XYZ#t=30', provider: 'Suno' });
    expect(checkLink('javascript:alert(1)').ok).toBe(false);
    expect(checkLink('data:text/html,hi').ok).toBe(false);
    expect(checkLink('https://a:b@example.com').ok).toBe(false);
    expect(checkLink('https://' + 'a'.repeat(2050) + '.com').ok).toBe(false);
    expect(looksLikeLink('https://claude.ai/chat/1')).toBe(true);
    expect(looksLikeLink('see https://claude.ai/chat/1')).toBe(false);
  });
});

const project: Project = {
  id: 'p', name: 'Night Shift', type: 'Novel', color: '#7BF2BD', state: 'active', favorite: false, lastAction: null, nextAction: 'Revise chapter two', nextSteps: null, standing: null,
  createdAt: '', updatedAt: '', revision: 1, coverItemId: null, coverAssetId: null, logoItemId: null, logoAssetId: null,
  description: null, githubUrl: null, websiteUrl: null, templateKey: null, sessionStartedAt: null,
};
const item = (over: Partial<Item>): Item => ({
  id: Math.random().toString(36), projectId: 'p', kind: 'note', title: 't', body: '', approval: null, decidedBy: null, tags: [], link: null, asset: null,
  createdAt: '', updatedAt: '', revision: 1, ...over,
});

describe('AI handoff', () => {
  const note = item({ id: 'n1', title: 'Outline', body: 'Draft lives in C:\\Users\\Robin\\Documents\\night.docx and \\\\nas\\share\\x' });
  const base: HandoffInput = {
    project, latestSession: null, openTasks: [], questions: [], selectedNoteIds: [], includePrivateLinks: false, includeOtherLinks: false,
    items: [
      note,
      item({ kind: 'decision', title: 'First person narrator', approval: 'approved' }),
      item({ kind: 'decision', title: 'Maybe a prologue', approval: 'proposed' }),
      item({ kind: 'link', title: 'Plot chat', link: { url: 'https://claude.ai/chat/1', host: 'claude.ai', provider: 'Claude', private: false } }),
      item({ kind: 'link', title: 'Private chat', link: { url: 'https://chatgpt.com/c/2', host: 'chatgpt.com', provider: 'ChatGPT', private: true } }),
      item({ kind: 'link', title: 'Repo', link: { url: 'https://github.com/x/y', host: 'github.com', provider: 'GitHub', private: false } }),
      item({ kind: 'artwork', title: 'Cover art' }),
    ],
  };

  it('includes approved decisions and conversation links, excluding private links, other links and attachments by default', () => {
    const md = buildHandoff(base, 'markdown');
    expect(md).toContain('# Night Shift');
    expect(md).toContain('Revise chapter two');
    expect(md).toContain('First person narrator');
    expect(md).not.toContain('Maybe a prologue');
    expect(md).toContain('[Plot chat](https://claude.ai/chat/1)');
    expect(md).not.toContain('Private chat');
    expect(md).not.toContain('github.com');
    expect(md).not.toContain('Cover art');
    expect(md).not.toContain('Outline'); // notes only when selected
  });

  it('includes steps, where things stand, task details and open questions', () => {
    const task = (over: Partial<Task>): Task => ({
      id: 't', projectId: 'p', title: 'T', dueDate: null, priority: 'normal', completedAt: null, createdAt: '', updatedAt: '', revision: 1,
      sourceItemId: null, type: 'todo', details: '', recurrence: null, nextDue: null, ...over,
    });
    const question = (over: Partial<Question>): Question => ({
      id: 'q', projectId: 'p', question: 'Q', status: 'open', answer: null, askedBy: null, answeredAt: null, createdAt: '', updatedAt: '', revision: 1, ...over,
    });
    const md = buildHandoff({
      ...base,
      project: { ...project, nextSteps: 'Read it aloud\n- Cut the prologue', standing: { works: 'Chapter one', halfDone: null, broken: 'The ending', date: '2026-12-20', by: 'Claude Code' } },
      openTasks: [task({ title: 'Print a proof', type: 'test', details: 'On A4.\nBoth sides.' })],
      questions: [question({ question: 'Which ending?' }), question({ question: 'Old one', status: 'dismissed' })],
    }, 'markdown');
    expect(md).toContain('- Revise chapter two\n  1. Read it aloud\n  2. Cut the prologue');
    expect(md).toContain('Reported 2026-12-20 by Claude Code.\n\n- Works:\n  - Chapter one\n- Broken:\n  - The ending');
    expect(md).not.toContain('Half done');
    expect(md).toContain('- [ ] [Test] Print a proof\n  On A4.\n  Both sides.');
    expect(md).toContain('- Which ending?');
    expect(md).not.toContain('Old one');
  });

  it('includes selected notes with local paths removed', () => {
    const md = buildHandoff({ ...base, selectedNoteIds: ['n1'], includePrivateLinks: true, includeOtherLinks: true }, 'claude');
    expect(md).toContain('## Outline');
    expect(md).not.toMatch(/Users\\Robin|nas\\share/);
    expect(md).toContain(PATH_PLACEHOLDER);
    expect(md).toContain('Private chat');
    expect(md).toContain('Working agreements');
  });

  it('uses the project next action, never one left on the last session', () => {
    const latestSession = { ...base.latestSession!, nextAction: 'Old step' };
    const md = buildHandoff({ ...base, project: { ...base.project, nextAction: 'Edited on the Overview' }, latestSession }, 'markdown');
    expect(md).toContain('- Edited on the Overview');
    expect(md).not.toContain('Old step');
    const cleared = buildHandoff({ ...base, project: { ...base.project, nextAction: null }, latestSession }, 'markdown');
    expect(cleared).toContain('No next action recorded yet.');
    expect(cleared).not.toContain('Old step');
  });

  it('produces plain text without Markdown headings', () => {
    const txt = buildHandoff(base, 'text');
    expect(txt.startsWith('NIGHT SHIFT')).toBe(true);
    expect(txt).not.toMatch(/^#/m);
  });

  it('redacts common local path forms but leaves web links alone', () => {
    expect(redactLocalPaths('open file:///C:/x.txt now')).toBe(`open ${PATH_PLACEHOLDER} now`);
    expect(redactLocalPaths('at ~/projects/x and /Users/me/a')).toBe(`at ${PATH_PLACEHOLDER} and ${PATH_PLACEHOLDER}`);
    expect(redactLocalPaths('https://claude.ai/chat/1')).toBe('https://claude.ai/chat/1');
  });
});

describe('prototype import plan', () => {
  const png = 'data:image/png;base64,' + btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 1, 2, 3));
  const data = {
    inbox: ['Walking lighthouse', 'Walking lighthouse'],
    projects: [{
      name: 'Paper Planes', type: 'Video game', cover: png,
      items: [
        { kind: 'Artwork', title: 'Sprite sheet', img: 4, pin: true },
        { kind: 'Artwork', title: 'Hangar', img: png, pin: true },
        { kind: 'Notes', title: 'Where I left off', body: 'Mission two', pin: true },
        { kind: 'Ideas', title: 'Escort route' },
        { kind: 'Tasks', title: 'Test the route', done: true },
        { kind: 'Links', title: 'Bad', url: 'javascript:alert(1)' },
      ],
    }],
  };

  it('accepts wrapped and raw exports and rejects other files', () => {
    expect(parsePrototypeExport({ format: 'story-architect-prototype-export', version: 1, data }).ok).toBe(true);
    expect(parsePrototypeExport(data).ok).toBe(true);
    expect(parsePrototypeExport({ hello: 1 }).ok).toBe(false);
    expect(parsePrototypeExport({ projects: [{ items: [] }] }).ok).toBe(false);
  });

  it('plans stable IDs, skips sample art and keeps user artwork', async () => {
    const plan = await planPrototypeImport(data);
    const again = await planPrototypeImport(data);
    expect(plan.items.map((i) => i.id)).toEqual(again.items.map((i) => i.id));
    expect(new Set(plan.items.map((i) => i.id)).size).toBe(plan.items.length); // duplicates inside one export stay distinct
    expect(plan.items.every((i) => ID_RE.test(i.id))).toBe(true);
    expect(plan.skippedSampleArt).toBe(1);
    expect(plan.skippedInvalid).toBe(1);
    expect(planCounts(plan)).toMatchObject({ projects: 1, inbox: 2, artwork: 1, notes: 1, ideas: 3, tasks: 1, links: 0 });
    const hangar = plan.items.find((i) => i.title === 'Hangar')!;
    expect(plan.projects[0]!.coverItemId).toBe(hangar.id);
    expect(decodeDataImage(hangar.image!).type).toBe('image/png');
    expect(ID_RE.test(await stableId('x'))).toBe(true);
  });
});

describe('templates', () => {
  it('cover every project type with at least one note and task', () => {
    for (const type of PROJECT_TYPES) expect(TEMPLATES.some((t) => t.type === type)).toBe(true);
    for (const t of TEMPLATES) {
      expect(t.notes.length).toBeGreaterThan(0);
      expect(t.tasks.length).toBeGreaterThan(0);
    }
  });
});
