import { HttpError } from './http';
import { newId } from '../../shared/ids';
import type { BackupEntry, BackupReport } from '../../shared/types';
import { AccessError, accessConfig, accessToken, allowedEmails, teamKeys, verifyAccessToken } from './access';

export interface Env {
  DB: D1Database;
  /** Private artwork storage. Emulated locally; never public. */
  MEDIA: R2Bucket;
  APP_ENV?: string;
  LOCAL_TEST_IDENTITY?: string;
  /** Cloudflare Access team domain, e.g. https://<team>.cloudflareaccess.com (hosted builds). */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access application audience tag (hosted builds). */
  ACCESS_AUD?: string;
  /** Comma-separated emails allowed to use the studio. Public sign-up is blocked. */
  OWNER_EMAILS?: string;
  /** The self-hosted edition's own sign-in (selfhost/src/auth.ts). When set, it is the only way in. */
  SIGN_IN?: { identify(request: Request): Promise<{ subject: string; displayName: string } | null> };
  /** Automatic backups, in the self-hosted edition only (selfhost/src/backup.ts). */
  BACKUPS?: {
    report(): Promise<BackupReport>; run(trigger: 'manual', useFolder?: boolean): Promise<void>;
    list(): Promise<BackupEntry[]>; download(name: string): Promise<Response>; remove(name: string): Promise<void>;
  };
  /** Optional Workers rate limiter, keyed per user. */
  API_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

export interface Identity { userId: string; displayName: string; email: string | null; kind: 'local-test' | 'access' | 'owner' }

/** Local test users. Selected with the X-Test-User header; default is tester-a. */
export const TEST_USERS: Record<string, string> = {
  'tester-a': 'Test Creator A',
  'tester-b': 'Test Creator B',
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The local test identity works only when BOTH hold:
 *   1. LOCAL_TEST_IDENTITY=enabled, which lives in the git-ignored .dev.vars file
 *      (never in wrangler.jsonc, so it is not part of a deployed build), and
 *   2. the request was made to a loopback host.
 * A deployed Worker is reached through a real hostname, so it always refuses.
 * Hosted builds sign in through Cloudflare Access instead (see access.ts).
 */
export function localTestIdentityAllowed(env: Env, url: URL): boolean {
  return env.LOCAL_TEST_IDENTITY === 'enabled' && (env.APP_ENV ?? 'local') === 'local' && LOCAL_HOSTS.has(url.hostname);
}

/**
 * Who is calling. The self-hosted edition asks its own sign-in and nothing else. Otherwise, in order:
 *   1. A Cloudflare Access token, when Access is configured. It must verify, and
 *      the email must be on OWNER_EMAILS. A bad token is refused outright, never
 *      downgraded to a test identity.
 *   2. The local test identity (loopback, local build, .dev.vars only).
 *   3. Otherwise 401. A hosted build without Access settings refuses everyone.
 */
export async function resolveIdentity(request: Request, env: Env): Promise<Identity> {
  if (env.SIGN_IN) {
    const owner = await env.SIGN_IN.identify(request);
    if (!owner) throw new HttpError(401, 'unauthenticated', 'Sign in to use the studio.');
    return ensureUser(env.DB, 'self-hosted', owner.subject, owner.displayName, null, 'owner');
  }
  const url = new URL(request.url);
  let config;
  try {
    config = accessConfig(env);
  } catch {
    throw new HttpError(503, 'misconfigured', 'Sign-in is not configured correctly.');
  }
  const token = accessToken(request);
  if (config && token) {
    let claims;
    try {
      claims = await verifyAccessToken(token, config, teamKeys(config));
    } catch (e) {
      // Log the reason class only, never the token.
      console.warn('access_denied', e instanceof AccessError ? e.message : 'error');
      throw new HttpError(401, 'unauthenticated', 'Your sign-in could not be verified. Sign in again.');
    }
    if (!allowedEmails(env).has(claims.email)) {
      throw new HttpError(403, 'not_invited', 'This studio is private. Your account has not been invited.');
    }
    const name = claims.email.split('@')[0]!;
    return ensureUser(env.DB, 'cf-access', claims.sub, name, claims.email, 'access');
  }
  if (localTestIdentityAllowed(env, url)) {
    const subject = request.headers.get('x-test-user') ?? 'tester-a';
    const displayName = TEST_USERS[subject];
    if (!displayName) throw new HttpError(401, 'unauthenticated', 'Unknown test identity.');
    return ensureUser(env.DB, 'local-test', subject, displayName, null, 'local-test');
  }
  throw new HttpError(401, 'unauthenticated', 'Sign in to use the studio.');
}

/** Creates the user and an empty personal workspace on first sign-in. No sample content. */
async function ensureUser(
  db: D1Database, idp: string, subject: string, displayName: string, email: string | null, kind: Identity['kind'],
): Promise<Identity> {
  const existing = await db
    .prepare('SELECT id, display_name, email FROM users WHERE idp = ? AND subject = ?')
    .bind(idp, subject)
    .first<{ id: string; display_name: string; email: string | null }>();
  if (existing) {
    if (email && existing.email !== email) {
      await db.prepare('UPDATE users SET email = ? WHERE id = ?').bind(email, existing.id).run();
    }
    return { userId: existing.id, displayName: existing.display_name, email: email ?? existing.email, kind };
  }

  const now = new Date().toISOString();
  const userId = newId();
  const workspaceId = newId();
  try {
    await db.batch([
      db.prepare('INSERT INTO users (id, idp, subject, display_name, email, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(userId, idp, subject, displayName, email, now),
      db.prepare('INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .bind(workspaceId, `${displayName} studio`, now, now),
      db.prepare("INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)")
        .bind(workspaceId, userId, now),
    ]);
    return { userId, displayName, email, kind };
  } catch {
    // A concurrent first request created the user; use that one.
    const row = await db
      .prepare('SELECT id, display_name FROM users WHERE idp = ? AND subject = ?')
      .bind(idp, subject)
      .first<{ id: string; display_name: string }>();
    if (!row) throw new HttpError(500, 'internal', 'Could not create the account.');
    return { userId: row.id, displayName: row.display_name, email, kind };
  }
}

/** Authorizes membership on every workspace request. Non-members get the same 404 as a missing workspace. */
export async function requireMembership(db: D1Database, workspaceId: string, userId: string, write: boolean): Promise<string> {
  const row = await db
    .prepare(
      `SELECT m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.workspace_id = ? AND m.user_id = ? AND w.deleted_at IS NULL`,
    )
    .bind(workspaceId, userId)
    .first<{ role: string }>();
  if (!row) throw new HttpError(404, 'not_found', 'Not found.');
  if (write && row.role === 'viewer') throw new HttpError(403, 'forbidden', 'This workspace is read-only for you.');
  return row.role;
}
