import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { AiAccess, AI_SCHEMA, appAt } from '../../selfhost/src/aiAccess';
import { Studio } from '../../selfhost/src/server';
import { parseExport, restoreIds, restoreSteps } from '../../shared/exportFormat';

const root = mkdtempSync(join(tmpdir(), 'sas-ai-'));
const open: { close(): unknown }[] = [];
afterAll(async () => { for (const o of open) await o.close(); rmSync(root, { recursive: true, force: true }); });
const client = join(root, 'client');
mkdirSync(client, { recursive: true });
writeFileSync(join(client, 'index.html'), '<!doctype html><title>app</title>');

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(50);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const NOTE = (project: string, id: string, extra = '') => `## Studio summary
Project: ${project}
Studio ID: ${id}
Work date: 2026-12-23
AI: Claude
Commit: None
Done this session:
- Built the dock
Where it stands: The dock stands.
Works:
- Dock
Half done: None
Broken: None
Next action: Paint the dock
Steps: None
Tasks to add:
- [Test] Walk the dock
Tasks finished: None
Questions for the owner: None
Decisions by the owner: None
Decisions by AI: None
Ideas: None
${extra}`;

let n = 0;
async function studio() {
  const data = join(root, `data-${++n}`);
  const s = new Studio({ data, client, migrations: 'migrations' });
  open.push(s);
  await new Promise<void>((ok) => s.server.listen(0, '127.0.0.1', ok));
  const port = (s.server.address() as AddressInfo).port;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: Record<string, any>; text: string; body: any }>((ok, fail) => {
      const payload = body === undefined ? undefined : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      const r = httpRequest({ host: '127.0.0.1', port, method, path, headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}), ...headers } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d) => parts.push(d)).on('end', () => {
          const text = Buffer.concat(parts).toString();
          let parsed; try { parsed = JSON.parse(text); } catch { parsed = null; }
          ok({ status: res.statusCode!, headers: res.headers, text, body: parsed });
        });
      });
      r.on('error', fail);
      r.end(payload);
    });
  const made = await call('POST', '/api/auth/setup', { name: 'Robin', password: 'correct horse battery' });
  const cookie = String(made.headers['set-cookie']).split(';')[0]!;
  const ws = (await call('GET', '/api/session', undefined, { cookie })).body.workspaces[0].id as string;
  let k = 0;
  const owner = {
    get: async (p: string) => (await call('GET', `/api/w/${ws}${p}`, undefined, { cookie })).body,
    send: (m: string, p: string, body: unknown) => call(m, `/api/w/${ws}${p}`, body, { cookie, 'idempotency-key': `owner-key-${++k}` }),
    ai: (p: string, body?: unknown) => call(body === undefined ? 'GET' : 'POST', `/api/ai${p}`, body, { cookie }),
  };
  const project = async (name: string) => { const id = crypto.randomUUID(); expect((await owner.send('POST', '/projects', { id, name, type: 'Game' })).status).toBe(201); return id; };
  const enable = () => owner.ai('/enabled', { enabled: true, address: 'https://studio.example' });
  const rpc = (token: string, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { authorization: `Bearer ${token}`, ...headers });
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = (await rpc(token, 'tools/call', { name, arguments: args })).body.result;
    // Structured data would hide the text from Claude Code, and with it the whole update.
    expect(r.structuredContent).toBeUndefined();
    const text = r.content[0].text as string;
    return { text, error: !!r.isError, data: {
      session_id: /session_id: (\S+)/.exec(text)?.[1], studio_id: /Studio ID: ([0-9a-f-]{36})/.exec(text)?.[1], resumed: text.startsWith('Session continued'),
      projects: [...text.matchAll(/^- (.+) \(Studio ID: /gm)].map((m) => ({ name: m[1] })),
    } };
  };
  const key = async (name: string, projects: string[] | null = null, canSend = true) => (await owner.ai('/keys', { name, projects, canSend })).body.key as string;
  return { s, data, call, cookie, owner, project, enable, rpc, tool, key };
}

describe('AI connections', () => {
  it('are closed until the owner opens them, and close again', async () => {
    const t = await studio();
    for (const p of ['/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server']) expect((await t.call('GET', p)).status).toBe(404);
    expect((await t.call('POST', '/oauth/register', { redirect_uris: [REDIRECT] })).status).toBe(404);
    expect((await t.call('GET', '/api/ai')).status).toBe(401);
    expect((await t.call('POST', '/api/ai/enabled', { enabled: true, address: 'https://studio.example' })).status).toBe(401);
    expect((await t.owner.ai('/keys', { name: 'x', projects: null })).status).toBe(400);

    await t.enable();
    const key = await t.key('Claude Code');
    expect((await t.rpc(key, 'ping')).status).toBe(200);
    const refused = await t.call('POST', '/mcp', {}, { cookie: t.cookie });
    expect(refused.status).toBe(401); // the owner's own sign-in does not open it
    expect(refused.headers['www-authenticate']).toContain('resource_metadata="https://studio.example/.well-known/oauth-protected-resource/mcp"');
    expect((await t.rpc(key, 'ping', {}, { origin: 'https://evil.example' })).status).toBe(403);
    // The other way round: a key opens nothing but /mcp.
    expect((await t.call('GET', '/api/session', undefined, { authorization: `Bearer ${key}` })).status).toBe(401);
    expect((await t.call('GET', '/api/ai', undefined, { authorization: `Bearer ${key}` })).status).toBe(401);
    // Another site cannot use the owner's cookie.
    expect((await t.call('POST', '/api/ai/keys', { name: 'x', projects: null }, { cookie: t.cookie, origin: 'https://evil.example' })).status).toBe(403);

    await t.owner.ai('/enabled', { enabled: false });
    expect((await t.rpc(key, 'ping')).status).toBe(404);
    const report = (await t.enable()).body;
    expect((await t.rpc(key, 'ping')).status).toBe(200);
    await t.owner.ai(`/connections/${report.connections[0].id}/remove`, {});
    expect((await t.rpc(key, 'ping')).status).toBe(401);
  });

  it('speaks the current and the earlier protocol', async () => {
    const t = await studio();
    await t.enable();
    const key = await t.key('Tool');
    const old = (await t.rpc(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })).body.result;
    expect(old).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    expect((await t.rpc(key, 'initialize', { protocolVersion: '1999-01-01' })).body.result.protocolVersion).toBe('2025-11-25');
    const note = await t.call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { authorization: `Bearer ${key}` });
    expect([note.status, note.text]).toEqual([202, '']);
    expect((await t.rpc(key, 'tools/list')).body.result.tools.map((x: any) => x.name)).toEqual(['list_projects', 'read_project', 'start_session', 'new_project_guide', 'propose_project', 'end_session']);

    const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
      t.rpc(key, method, { ...params, _meta: META }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...headers });
    expect((await modern('server/discover')).body.result).toMatchObject({ resultType: 'complete', supportedVersions: ['2026-07-28'] });
    expect((await modern('tools/call', { name: 'list_projects' }, { 'mcp-name': 'list_projects' })).body.result.resultType).toBe('complete');
    expect((await modern('tools/call', { name: 'list_projects' }, { 'mcp-name': 'other' })).body.error.code).toBe(-32020);
    expect((await modern('nope')).status).toBe(404);
    const wrong = await t.rpc(key, 'tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } });
    expect([wrong.status, wrong.body.error.code]).toEqual([400, -32022]);
    expect((await t.call('GET', '/mcp', undefined, { authorization: `Bearer ${key}` })).status).toBe(405);
    expect((await t.call('POST', '/mcp', '{oops', { authorization: `Bearer ${key}` })).body.error.code).toBe(-32700);
  });

  it('shows only the allowed projects, and a read-only connection cannot send', async () => {
    const t = await studio();
    await t.enable();
    const [a, b] = [await t.project('Harbor Lights'), await t.project('Secret Plan')];
    const key = await t.key('Reader', [a], false);
    expect((await t.tool(key, 'list_projects')).data.projects.map((p: any) => p.name)).toEqual(['Harbor Lights']);
    for (const wanted of [b, 'Secret Plan']) {
      const r = await t.tool(key, 'read_project', { project: wanted });
      expect(r.error).toBe(true);
      expect(r.text).not.toContain(wanted === b ? 'Secret Plan' : b);
    }
    expect((await t.tool(key, 'read_project', { project: 'harbor lights' })).text).toContain(`Studio ID: ${a}`);
    expect((await t.tool(key, 'start_session', { project: a })).error).toBe(true);
    expect((await t.tool(key, 'end_session', { note: NOTE('Harbor Lights', a) })).error).toBe(true);
    expect(await t.owner.get('/ai-sessions')).toEqual([]);
  });

  it('tells the AI what the owner decided since its last session', async () => {
    const t = await studio();
    await t.enable();
    const a = await t.project('Harbor Lights');
    const key = await t.key('Claude Code');
    const first = await t.tool(key, 'start_session', { project: a });
    expect(first.text).not.toContain('**New**');
    await t.tool(key, 'end_session', { session_id: first.data.session_id, note: NOTE('Harbor Lights', a) });
    await new Promise((ok) => setTimeout(ok, 5));

    await t.owner.send('POST', '/items', { id: crypto.randomUUID(), kind: 'decision', title: 'Use brass lamps', approval: 'approved', projectId: a });
    await t.owner.send('POST', '/items', { id: crypto.randomUUID(), kind: 'decision', title: 'Add a whale', approval: 'proposed', projectId: a });
    const second = (await t.tool(key, 'start_session', { project: a })).text;
    expect(second).toContain('without a name mean Harbor Lights');
    expect(second).toContain('**New:** Use brass lamps');
    expect(second.indexOf('Add a whale')).toBeGreaterThan(second.indexOf('## Decisions not approved yet'));
    // Another connection has its own memory of what it saw.
    expect((await t.tool(await t.key('Codex'), 'start_session', { project: a })).text).not.toContain('**New:**');
  });

  it('keeps several sessions apart, and notes wait for the owner', async () => {
    const t = await studio();
    await t.enable();
    const [a, b] = [await t.project('Harbor Lights'), await t.project('Night Market')];
    const key = await t.key('Claude Code');
    // A page from before 0.1.9 may still have a timer running. Without a project the AI is told to ask, whatever runs.
    await t.owner.send('POST', `/projects/${a}/session`, { action: 'start' });
    const asked = await t.tool(key, 'start_session');
    expect(asked).toMatchObject({ error: true, text: expect.stringContaining('ask the owner') });
    expect(asked.text).toContain('Harbor Lights');
    expect(await t.owner.get('/ai-sessions')).toEqual([]);
    const sa = await t.tool(key, 'start_session', { project: a });
    expect(sa.data).toMatchObject({ studio_id: a, resumed: false });
    await t.owner.send('POST', `/projects/${b}/session`, { action: 'start' });
    const sb = await t.tool(key, 'start_session', { project: b });
    expect((await t.tool(key, 'start_session', { project: a })).data).toMatchObject({ session_id: sa.data.session_id, resumed: true });
    expect(await t.owner.get('/ai-sessions')).toHaveLength(2);

    const mixed = await t.tool(key, 'end_session', { session_id: sb.data.session_id, note: NOTE('Harbor Lights', a) });
    expect(mixed).toMatchObject({ error: true, text: expect.stringContaining('names another project') });
    expect((await t.tool(key, 'end_session', { session_id: sa.data.session_id, note: 'We did things.' })).error).toBe(true);
    expect((await t.tool(key, 'end_session', { session_id: sa.data.session_id, note: NOTE('Harbor Lights', a, 'password = hunter2hunter2') })).error).toBe(true);
    const other = await t.key('Codex');
    expect((await t.tool(other, 'end_session', { session_id: sa.data.session_id, note: NOTE('Harbor Lights', a) })).error).toBe(true);

    expect((await t.tool(key, 'end_session', { session_id: sa.data.session_id, note: NOTE('Harbor Lights', a) })).text).toContain("waiting for the owner's review");
    const list = await t.owner.get('/ai-sessions');
    expect(list.map((x: any) => [x.projectName, x.status])).toEqual([['Harbor Lights', 'waiting'], ['Night Market', 'open']]);
    const before = await t.owner.get(`/projects/${a}`);
    expect([before.journal.length, before.tasks.length, before.project.nextAction]).toEqual([0, 0, null]);

    // Adding it from the review ends the timed session; Undo brings both back.
    const waiting = await t.owner.get(`/ai-sessions/${sa.data.session_id}`);
    const check = (await t.owner.send('POST', `/projects/${a}/notes/check`, { note: waiting.note })).body;
    const save = (time = {}) => t.owner.send('POST', `/projects/${a}/notes`, {
      ...time, id: entry, aiSessionId: waiting.id, version: check.version, kind: 'session', workDate: '2026-12-23', body: '- Built the dock', aiName: 'Claude', note: waiting.note, tasks: [], questions: [], decisions: [], ideas: [], finished: [] });
    const entry = crypto.randomUUID();
    const saved = await save();
    expect(saved.status).toBe(201);
    let now = await t.owner.get(`/projects/${a}`);
    expect(now.project.sessionStartedAt).toBeNull();
    expect((await t.owner.get(`/projects/${b}`)).project.sessionStartedAt).not.toBeNull();
    expect(now.journal[0].durationMin).toBe(0);
    expect((await t.owner.send('POST', `/projects/${a}/notes/undo`, saved.body)).status).toBe(200);
    now = await t.owner.get(`/projects/${a}`);
    expect(now.project.sessionStartedAt).toBe(before.project.sessionStartedAt);
    expect((await t.owner.get('/ai-sessions'))[0].status).toBe('waiting');

    // The review sends the time as corrected there, or none.
    for (const durationMin of [45, null]) {
      const again = await save({ id: entry, durationMin });
      expect(again.status).toBe(201);
      expect((await t.owner.get(`/projects/${a}`)).journal[0].durationMin).toBe(durationMin);
      expect((await t.owner.send('POST', `/projects/${a}/notes/undo`, again.body)).status).toBe(200);
    }
    expect((await save({ durationMin: 1441 })).status).toBe(400);

    expect((await t.owner.send('POST', `/ai-sessions/${waiting.id}/discard`, {})).body.status).toBe('discarded');
    expect((await t.owner.send('POST', `/ai-sessions/${waiting.id}/discard`, { undo: true })).body.status).toBe('waiting');
  });

  it('exports a waiting note and brings it back in another studio', async () => {
    const [t, other] = [await studio(), await studio()];
    await t.enable();
    const a = await t.project('Harbor Lights');
    const key = await t.key('Claude Code');
    await t.tool(key, 'end_session', { note: NOTE('Harbor Lights', a) });
    const d = parseExport(await t.owner.get('/export'));
    expect(d.aiNotes).toMatchObject([{ projectId: a, aiName: 'Claude Code', note: NOTE('Harbor Lights', a) }]);
    for (const step of restoreSteps(d)) expect((await other.owner.send('POST', '/restore/commit', step)).status).toBe(200);
    expect(parseExport(await other.owner.get('/export')).aiNotes).toEqual(d.aiNotes);
    expect((await other.owner.send('POST', '/restore/check', restoreIds(d))).body.aiNotes.live).toHaveLength(1);
    expect((await other.owner.get('/ai-sessions'))[0].status).toBe('waiting');
  });

  it('proposes a new project that exists only once the owner creates it', async () => {
    const [t, other] = [await studio(), await studio()];
    await t.enable();
    const a = await t.project('Harbor Lights');
    const key = await t.key('Claude Code');
    const note = NOTE('', '').replace(/^(Project|Studio ID):.*\n/gm, '');
    const idea = { name: 'Paper Moon', type: 'Novel', description: 'A quiet mystery.', note };
    const idOf = (text: string) => /proposal_id: (\S+)/.exec(text)![1]!;

    const guide = (await t.tool(key, 'new_project_guide')).text;
    expect(guide).toContain('- Harbor Lights');
    expect(guide).not.toMatch(/^(Project|Studio ID):/m);
    expect((await t.tool(await t.key('Reader', null, false), 'new_project_guide')).error).toBe(true);
    // Refused: no name, no block, a key inside, a name the studio has.
    for (const bad of [{ name: ' ' }, { note: 'Hello' }, { description: 'password = hunter2hunter2' }, { description: 'x'.repeat(1001) }, { type: 'x'.repeat(41) }, { name: 'harbor lights' }]) {
      expect((await t.tool(key, 'propose_project', { ...idea, ...bad })).error, JSON.stringify(bad).slice(0, 50)).toBe(true);
    }
    const pid = idOf((await t.tool(key, 'propose_project', { ...idea, name: 'Paper' })).text);
    expect((await t.tool(key, 'propose_project', { ...idea, proposal_id: pid })).text).toContain('replaced');
    // Another connection can neither replace nor find it.
    const codex = await t.key('Codex', [a]);
    expect((await t.tool(codex, 'propose_project', { ...idea, proposal_id: pid })).error).toBe(true);
    expect((await t.tool(codex, 'start_session', { project: pid })).text).not.toContain('Paper Moon');

    expect(await t.owner.get('/projects')).toHaveLength(1);
    expect(await t.owner.get('/ai-proposals')).toMatchObject([{ id: pid, name: 'Paper Moon', status: 'waiting' }]);
    expect(await t.tool(key, 'start_session', { project: pid })).toMatchObject({ error: true, text: expect.stringContaining('has not created') });

    // Undecided, it travels with an export.
    const d = parseExport(await t.owner.get('/export'));
    expect(d.aiProposals).toMatchObject([{ id: pid, ...idea }]);
    for (const step of restoreSteps(d)) expect((await other.owner.send('POST', '/restore/commit', step)).status).toBe(200);
    expect(parseExport(await other.owner.get('/export')).aiProposals).toEqual(d.aiProposals);
    expect((await other.owner.send('POST', '/restore/check', restoreIds(d))).body.aiProposals.live).toEqual([pid]);

    // Set aside and back, then created under another name.
    expect((await t.owner.send('POST', `/ai-proposals/${pid}/discard`, {})).status).toBe(200);
    expect((await t.tool(key, 'start_session', { project: pid })).text).toContain('aside');
    expect((await t.owner.send('POST', `/ai-proposals/${pid}/accept`, { projectId: crypto.randomUUID(), name: 'X' })).status).toBe(409);
    await t.owner.send('POST', `/ai-proposals/${pid}/discard`, { undo: true });
    const made = crypto.randomUUID();
    const accept = (projectId: string) => t.owner.send('POST', `/ai-proposals/${pid}/accept`, { projectId, name: 'Paper Sun', type: 'Novel', state: 'active', description: 'A quiet mystery.' });
    expect((await accept(made)).body).toMatchObject({ id: made, name: 'Paper Sun', type: 'Novel', state: 'active', description: 'A quiet mystery.' });
    expect((await accept(crypto.randomUUID())).status).toBe(409);
    expect(await t.owner.get('/projects')).toHaveLength(2);
    expect(await t.owner.get('/ai-proposals')).toEqual([]);
    expect((await t.owner.get(`/projects/${made}`)).tasks).toEqual([]);
    expect(await t.owner.get(`/ai-sessions/${pid}`)).toMatchObject({ projectId: made, status: 'waiting', note });

    // The chat keeps working with the ID it was given.
    const s = await t.tool(key, 'start_session', { project: pid });
    expect(s.data).toMatchObject({ studio_id: made });
    await t.tool(key, 'end_session', { session_id: s.data.session_id, note });
    expect((await t.owner.get('/ai-sessions')).map((x: any) => x.status)).toEqual(['waiting', 'waiting']);

    // A limited connection is told the owner has to allow the new project.
    const limited = await t.tool(codex, 'propose_project', { ...idea, name: 'Tin Star' });
    expect(limited.text).toContain('may only read chosen projects');
    await t.owner.send('POST', `/ai-proposals/${idOf(limited.text)}/accept`, { projectId: crypto.randomUUID(), name: 'Tin Star', type: 'Novel' });
    expect(await t.tool(codex, 'start_session', { project: idOf(limited.text) })).toMatchObject({ error: true, text: expect.stringContaining('may not read it') });
  });

  it('lets an app connect after the owner approves it, and closes a copied sign-in', async () => {
    const t = await studio();
    await t.enable();
    const a = await t.project('Harbor Lights');
    expect((await t.call('GET', '/.well-known/oauth-protected-resource/mcp')).body).toMatchObject({ resource: 'https://studio.example/mcp', authorization_servers: ['https://studio.example'] });
    expect((await t.call('GET', '/.well-known/oauth-authorization-server')).body).toMatchObject({ issuer: 'https://studio.example', code_challenge_methods_supported: ['S256'] });
    for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'https://a@b.example/', 'https://b.example/#x']) expect((await t.call('POST', '/oauth/register', { redirect_uris: [bad] })).status).toBe(400);
    const app = (await t.call('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })).body;

    const query = (over: Record<string, string> = {}) => new URLSearchParams({ response_type: 'code', client_id: app.client_id, redirect_uri: REDIRECT,
      code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 'st', resource: 'https://studio.example/mcp', ...over }).toString();
    expect((await t.owner.ai(`/connect?${query()}`)).body).toEqual({ name: 'Claude', host: 'claude.ai', known: 'Claude' });
    for (const over of [{ redirect_uri: 'https://evil.example/cb' }, { code_challenge_method: 'plain' }, { resource: 'https://other.example/mcp' }, { client_id: 'x' }] as Record<string, string>[]) {
      expect((await t.owner.ai(`/connect?${query(over)}`)).status).toBe(400);
      expect((await t.owner.ai('/connect', { query: query(over), allow: true, name: 'x', projects: null })).status).toBe(400);
    }
    expect((await t.call('POST', '/api/ai/connect', { query: query(), allow: true, name: 'x', projects: null })).status).toBe(401);
    expect(new URL((await t.owner.ai('/connect', { query: query(), allow: false })).body.location).searchParams.get('error')).toBe('access_denied');

    const approve = async () => {
      const to = new URL((await t.owner.ai('/connect', { query: query(), allow: true, name: 'Claude', projects: [a], canSend: true })).body.location);
      expect([to.origin + to.pathname, to.searchParams.get('state'), to.searchParams.get('iss')]).toEqual([REDIRECT, 'st', 'https://studio.example']);
      return to.searchParams.get('code')!;
    };
    const token = (form: Record<string, string>) => t.call('POST', '/oauth/token', new URLSearchParams({ client_id: app.client_id, ...form }).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
    const grant = (code: string, over: Record<string, string> = {}) => token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: VERIFIER, resource: 'https://studio.example/mcp', ...over });

    expect((await grant(await approve(), { code_verifier: 'w'.repeat(50) })).body.error).toBe('invalid_grant');
    const code = await approve();
    const first = (await grant(code)).body;
    expect(first).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });
    expect((await t.tool(first.access_token, 'list_projects')).data.projects).toHaveLength(1);
    expect((await t.rpc(first.refresh_token, 'ping')).status).toBe(401); // only good for a new access token
    const second = (await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).body;
    expect((await t.rpc(second.access_token, 'ping')).status).toBe(200);
    // The same code again means somebody else had it.
    expect((await grant(code)).body.error).toBe('invalid_grant');
    expect((await t.rpc(second.access_token, 'ping')).status).toBe(401);
  });

  it('keeps no key readable, and none in a backup', async () => {
    const t = await studio();
    await t.enable();
    const key = await t.key('Claude Code');
    const files = ['sign-in.sqlite', 'sign-in.sqlite-wal'].map((f) => join(t.data, f)).filter(existsSync);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f).includes(key)).toBe(false);
    const copy = join(root, 'copy.sqlite');
    (t.s as any).signIn.copyTo(copy);
    const db = new DatabaseSync(copy);
    for (const table of ['ai_settings', 'ai_connections', 'ai_tokens', 'ai_apps', 'ai_codes']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    db.close();
  });
});

describe('AI sign-in over time', () => {
  it('ends access after an hour and closes the connection when an old refresh token returns', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(AI_SCHEMA);
    let at = Date.parse('2026-12-24T00:00:00Z');
    const ai = new AiAccess(db, () => at);
    ai.manage('POST', '/api/ai/enabled', { enabled: true, address: 'https://studio.example' }, new URLSearchParams());
    const app = await ai.register({ redirect_uris: ['http://localhost/callback'] }).json() as any;
    const q = { response_type: 'code', client_id: app.client_id, redirect_uri: 'http://localhost:5123/callback', code_challenge: CHALLENGE, code_challenge_method: 'S256' };
    const to = (await ai.manage('POST', '/api/ai/connect', { query: new URLSearchParams(q).toString(), allow: true, name: 'CLI', projects: null }, new URLSearchParams()).json() as any).location;
    const form = (f: Record<string, string>) => new URLSearchParams({ client_id: app.client_id, ...f });
    const refresh = async (t: string) => { const r = ai.exchange(form({ grant_type: 'refresh_token', refresh_token: t }), undefined); return { status: r.status, ...(await r.json() as any) }; };
    const first = await ai.exchange(form({ grant_type: 'authorization_code', code: new URL(to).searchParams.get('code')!, redirect_uri: q.redirect_uri, code_verifier: VERIFIER }), undefined).json() as any;
    expect(ai.identify(`Bearer ${first.access_token}`)).toMatchObject({ name: 'CLI', canSend: false });
    at += 61 * 60_000;
    expect(ai.identify(`Bearer ${first.access_token}`)).toBeNull();
    const second = await refresh(first.refresh_token);
    expect((await refresh(first.refresh_token)).status).toBe(200); // a lost answer, asked again at once
    at += 2 * 60_000;
    expect(ai.identify(`Bearer ${second.access_token}`)).not.toBeNull();
    expect((await refresh(first.refresh_token)).error).toBe('invalid_grant');
    expect(ai.identify(`Bearer ${second.access_token}`)).toBeNull();
    db.close();
  });

  it('names only addresses it knows', () => {
    expect(appAt('https://claude.ai/x').known).toBe('Claude');
    expect(appAt('https://chatgpt.com/connector/oauth/1').known).toBe('ChatGPT');
    expect(appAt('https://claude.ai.evil.example/x')).toEqual({ host: 'claude.ai.evil.example', known: null });
    expect(appAt('http://127.0.0.1:99/x')).toEqual({ host: 'this computer', known: null });
  });
});
