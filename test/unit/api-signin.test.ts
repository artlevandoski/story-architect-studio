import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The API client reads the local test identity from localStorage.
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
});

const { api, connection, isSignInRedirect, ApiFailure } = await import('../../web/src/api');

/** The ApiFailure a call ends with (the test fails if it succeeds). */
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected the call to fail'); }, (e: unknown) => e as InstanceType<typeof ApiFailure>);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** What fetch returns for a redirect when redirect: 'manual' is used in a browser. */
const opaqueRedirect = () => {
  const r = new Response(null, { status: 200 });
  Object.defineProperty(r, 'type', { value: 'opaqueredirect' });
  Object.defineProperty(r, 'status', { value: 0 });
  Object.defineProperty(r, 'ok', { value: false });
  return r;
};

describe('expired Access sign-in', () => {
  let calls: RequestInit[] = [];
  const answer = (res: () => Response | Promise<Response>) => vi.stubGlobal('fetch', vi.fn(async (_p: string, init: RequestInit) => { calls.push(init); return res(); }));

  beforeEach(() => { calls = []; connection.set(true); });
  afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} }); });

  it('never follows redirects for studio requests', async () => {
    answer(() => json(200, { ok: true }));
    await api.get('/api/session');
    expect(calls[0]!.redirect).toBe('manual');
    expect(calls[0]!.credentials).toBe('same-origin');
  });

  it('reports a redirect to the Access login as signed out, not offline', async () => {
    answer(opaqueRedirect);
    const err = await failure(api.write('POST', '/api/w/ws/items', { id: 'x' }, 'key-1'));
    expect(err).toBeInstanceOf(ApiFailure);
    expect(err.status).toBe(401);
    expect(err.retryable).toBe(false);
    expect(connection.reachable).toBe(true);
    expect(connection.signedOut).toBe(true);
  });

  it('treats a 401 from the Worker as signed out, and clears it once requests succeed', async () => {
    answer(() => json(401, { error: { code: 'unauthenticated', message: 'Sign in to use the studio.' } }));
    await api.get('/api/session').catch(() => undefined);
    expect(connection.signedOut).toBe(true);
    answer(() => json(200, { ok: true }));
    await api.get('/api/session');
    expect(connection.signedOut).toBe(false);
  });

  it('still reports a real network failure as offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const err = await failure(api.get('/api/session', { fresh: true }));
    expect(err.status).toBe(0);
    expect(connection.reachable).toBe(false);
    expect(connection.signedOut).toBe(false);
  });

  it('recognises the shapes a sign-in answer can take', () => {
    expect(isSignInRedirect(opaqueRedirect())).toBe(true);
    expect(isSignInRedirect(new Response(null, { status: 302, headers: { location: 'https://team.cloudflareaccess.com/' } }))).toBe(true);
    expect(isSignInRedirect(new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }))).toBe(true);
    expect(isSignInRedirect(json(200, {}))).toBe(false);
    expect(isSignInRedirect(json(409, {}))).toBe(false);
  });
});
