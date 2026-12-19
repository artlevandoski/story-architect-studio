import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';
import type { Project, ProjectDetail } from '../../shared/types';

describe('last action and next action', () => {
  it('saves both with their paragraphs, keeps them on other edits, and clears them', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Left Off', type: 'General' })).body as Project;
    expect(p.lastAction).toBeNull();
    const nextAction = 'First paragraph.\n\n' + 'More detail. '.repeat(300).trim();
    const r = await a.send('PATCH', `/projects/${p.id}`, { lastAction: 'Drew the zanzibar map\nand inked it', nextAction, revision: p.revision });
    expect(r.status).toBe(200);
    const fav = await a.send('PATCH', `/projects/${p.id}`, { favorite: true, revision: r.body.revision });
    const saved = ((await a.get(`/projects/${p.id}`)).body as ProjectDetail).project;
    expect(saved).toMatchObject({ lastAction: 'Drew the zanzibar map\nand inked it', nextAction, favorite: true });
    const hit = (await a.get('/search?q=zanzibar')).body.find((x: { id: string }) => x.id === p.id);
    expect(hit.snippet).toBe('Last: Drew the zanzibar map and inked it');
    expect((await a.send('PATCH', `/projects/${p.id}`, { nextAction: 'x'.repeat(5001), revision: fav.body.revision })).status).toBe(400);
    const cleared = await a.send('PATCH', `/projects/${p.id}`, { lastAction: '', nextAction: '', revision: fav.body.revision });
    expect(cleared.body).toMatchObject({ lastAction: null, nextAction: null });
  });

  it('follows the session that ended, and keeps the old text when a field is left blank', async () => {
    const a = await client('tester-a');
    const p = (await a.send('POST', '/projects', { id: uid(), name: 'Session Left Off', type: 'General' })).body as Project;
    const end = (body: string, nextAction: string) => a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'session', body, nextAction });
    const now = async () => ((await a.get(`/projects/${p.id}`)).body as ProjectDetail).project;
    await end('Built the level', 'Test the level');
    expect(await now()).toMatchObject({ lastAction: 'Built the level', nextAction: 'Test the level' });
    await end('', 'Fix the jump');
    expect(await now()).toMatchObject({ lastAction: 'Built the level', nextAction: 'Fix the jump' });
    // A plain journal entry is not a session and changes neither.
    await a.send('POST', `/projects/${p.id}/journal`, { id: uid(), kind: 'entry', body: 'Just a thought' });
    expect((await now()).lastAction).toBe('Built the level');
  });
});
