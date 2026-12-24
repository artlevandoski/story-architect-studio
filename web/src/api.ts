import type { SessionInfo } from '../../shared/types';

export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const TEST_USER_KEY = 'sas.localTestUser';

/** Local test identity (local development only; the server refuses it elsewhere). */
export function getTestUser(): string {
  return localStorage.getItem(TEST_USER_KEY) ?? 'tester-a';
}
export function setTestUser(user: string) {
  localStorage.setItem(TEST_USER_KEY, user);
}

export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string, public current?: unknown) {
    super(message);
  }
  /** Network failures and server errors may succeed on retry with the same key. */
  get retryable() {
    return this.status === 0 || this.status >= 500;
  }
}

// ---------- connection state and saved copies ----------

export interface ReadCache {
  get(key: string): Promise<{ data: unknown; at: number } | undefined>;
  put(key: string, data: unknown): Promise<void>;
}
let readCache: ReadCache | null = null;
/** Personal devices keep a copy of each read so the studio opens offline. */
export function setReadCache(cache: ReadCache | null) {
  readCache = cache;
}

/**
 * Whether the studio was reachable on the last attempt, the oldest saved copy
 * shown since, and whether the sign-in has expired (the studio answered, but
 * Access wants a new sign-in first).
 */
export const connection = {
  reachable: true,
  showingSavedSince: null as number | null,
  signedOut: false,
  listeners: new Set<() => void>(),
  set(reachable: boolean, savedAt?: number, signedOut = false) {
    const showing = reachable ? null : savedAt !== undefined ? Math.min(savedAt, this.showingSavedSince ?? savedAt) : this.showingSavedSince;
    const out = reachable && signedOut;
    if (reachable === this.reachable && showing === this.showingSavedSince && out === this.signedOut) return;
    this.reachable = reachable;
    this.showingSavedSince = showing;
    this.signedOut = out;
    for (const fn of this.listeners) fn();
  },
};

const SIGNED_OUT = 'Your sign-in has expired. Sign in again to keep working.';

/**
 * Fetch for the studio's own API. Redirects are never followed: the API does
 * not redirect, so a redirect means Cloudflare Access is sending an expired
 * sign-in to its login page. Followed, that cross-site redirect would fail
 * like a lost connection and the studio would wrongly say "Offline".
 */
function studioFetch(path: string, init: RequestInit): Promise<Response> {
  return fetch(path, { ...init, redirect: 'manual', credentials: 'same-origin' });
}

/** True when the response is Access asking for a new sign-in rather than the studio answering. */
export function isSignInRedirect(res: Response): boolean {
  return res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400) || res.redirected
    || (res.ok && !(res.headers.get('content-type') ?? '').includes('application/json'));
}

async function request<T>(method: string, path: string, body?: unknown, idempotencyKey?: string, fresh = false): Promise<T> {
  // The zone tells the studio which day a session was saved on. A header, so saved copies keep their address.
  const headers: Record<string, string> = { 'x-test-user': getTestUser(), 'x-time-zone': deviceZone() };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  // Saved copies are per local test identity too, so switching testers never mixes data.
  const cacheKey = `${getTestUser()}|${path}`;
  let res: Response;
  try {
    res = await studioFetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    if (method === 'GET' && readCache && !fresh) {
      const saved = await readCache.get(cacheKey).catch(() => undefined);
      if (saved) {
        connection.set(false, saved.at);
        return saved.data as T;
      }
    }
    connection.set(false);
    throw new ApiFailure(0, 'offline', 'Could not reach the studio. Check the connection and retry.');
  }
  if (isSignInRedirect(res)) {
    connection.set(true, undefined, true);
    throw new ApiFailure(401, 'unauthenticated', SIGNED_OUT);
  }
  const data = await res.json().catch(() => null);
  // The Worker itself says 401 when no valid sign-in reached it.
  connection.set(true, undefined, res.status === 401);
  if (res.ok && method === 'GET' && readCache && !fresh) readCache.put(cacheKey, data).catch(() => undefined);
  if (!res.ok) {
    throw new ApiFailure(res.status, data?.error?.code ?? 'error', data?.error?.message ?? 'The request failed.', data?.error?.current);
  }
  return data as T;
}

/** Uploads raw bytes (artwork). Safe to repeat: the server checks the digest and stores each version once. */
async function putBytes<T>(path: string, data: Blob): Promise<T> {
  let res: Response;
  try {
    res = await studioFetch(path, { method: 'PUT', headers: { 'x-test-user': getTestUser(), 'content-type': 'application/octet-stream' }, body: data });
  } catch {
    throw new ApiFailure(0, 'offline', 'Could not reach the studio. Check the connection and retry.');
  }
  if (isSignInRedirect(res)) {
    connection.set(true, undefined, true);
    throw new ApiFailure(401, 'unauthenticated', SIGNED_OUT);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiFailure(res.status, body?.error?.code ?? 'error', body?.error?.message ?? 'The upload failed.');
  return body as T;
}

/** Reads a private media file. Media always goes through the authorized API, never a public URL. */
async function getBlob(path: string): Promise<Blob> {
  let res: Response;
  try {
    res = await studioFetch(path, { headers: { 'x-test-user': getTestUser() } });
  } catch {
    throw new ApiFailure(0, 'offline', 'Could not reach the studio.');
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    connection.set(true, undefined, true);
    throw new ApiFailure(401, 'unauthenticated', SIGNED_OUT);
  }
  if (!res.ok) throw new ApiFailure(res.status, 'error', 'The image could not be loaded.');
  return res.blob();
}

export const api = {
  session: () => request<SessionInfo>('GET', '/api/session'),
  /** fresh: never use or keep a saved copy (the change feed, for example). */
  get: <T>(path: string, opts: { fresh?: boolean } = {}) => request<T>('GET', path, undefined, undefined, opts.fresh),
  write: <T>(method: string, path: string, body: unknown, key: string) => request<T>(method, path, body, key),
  /** A POST that only reads; no idempotency key. */
  query: <T>(path: string, body: unknown) => request<T>('POST', path, body),
  putBytes,
  getBlob,
  /** Removes the profile picture. Needs a connection; never queued. */
  removeAvatar: () => request<{ avatarVersion: null }>('DELETE', '/api/me/avatar', undefined, undefined, true),
};
