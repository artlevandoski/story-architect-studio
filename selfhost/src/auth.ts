// Sign-in for the self-hosted edition: one owner, a password chosen on first
// use, and sessions in an HttpOnly cookie. Kept in its own small database file,
// apart from the studio's data, so exports and studio copies never hold it.
// Passwords are stored only as scrypt hashes and session tokens only as SHA-256.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { HttpError, badRequest, json, readJson } from '../../worker/src/http';
import { AI_SCHEMA, AI_TABLES, AiAccess } from './aiAccess';

const COOKIE = 'sas_session';
const COOKIE_RE = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`);
const SESSION_DAYS = 30;
const DAY = 86400_000;
const SETUP_WINDOW = 60 * 60_000;
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60_000;
export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;
const N = 1 << 16, R = 8, P = 1;

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const scrypt = (password: string, salt: Buffer, n: number, r: number, p: number) => new Promise<Buffer>((ok, fail) => {
  scryptCb(password.normalize('NFKC'), salt, 32, { N: n, r, p, maxmem: 256 * 1024 * 1024 }, (e, key) => (e ? fail(e) : ok(key)));
});

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return ['scrypt', N, R, P, salt.toString('base64'), (await scrypt(password, salt, N, R, P)).toString('base64')].join('$');
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [, n, r, p, salt, hash] = stored.split('$');
  const want = Buffer.from(hash!, 'base64');
  return timingSafeEqual(await scrypt(password, Buffer.from(salt!, 'base64'), Number(n), Number(r), Number(p)), want);
}

function newPassword(v: unknown): string {
  if (typeof v !== 'string' || v.length < MIN_PASSWORD) throw badRequest(`Use a password of at least ${MIN_PASSWORD} characters.`);
  if (v.length > MAX_PASSWORD) throw badRequest(`Use a password of at most ${MAX_PASSWORD} characters.`);
  return v;
}

interface Owner { name: string; password: string }

export class OwnerSignIn {
  private db: DatabaseSync;
  /** AI connections share this file: they are ways in too. */
  readonly ai: AiAccess;
  private failures = new Map<string, { count: number; since: number }>();
  /** Password work runs one at a time, so a burst of guesses cannot use up the server's memory. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(path: string, private now: () => number = Date.now) {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, password TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS setup (id INTEGER PRIMARY KEY CHECK (id = 1), open_until INTEGER NOT NULL);${AI_SCHEMA}`);
    this.ai = new AiAccess(this.db, now);
  }

  close() { this.db.close(); }

  /** For backups: the password hash without any session or AI connection, so a restored studio starts signed out everywhere. */
  copyTo(path: string) {
    this.db.prepare('VACUUM INTO ?').run(path);
    const copy = new DatabaseSync(path);
    try { copy.exec(`DELETE FROM sessions; DELETE FROM setup; ${AI_TABLES.map((t) => `DELETE FROM ${t};`).join(' ')} VACUUM;`); } finally { copy.close(); }
  }

  private owner(): Owner | null {
    return (this.db.prepare('SELECT name, password FROM owner WHERE id = 1').get() as unknown as Owner | undefined) ?? null;
  }

  /** The owner, for reads a connected AI makes on their behalf. */
  get ownerName(): string | null { return this.owner()?.name ?? null; }

  get needsSetup() { return !this.owner(); }

  /** The first password can be chosen only for an hour after a start, so a forgotten new install does not stay claimable. */
  openSetup() {
    this.db.prepare('INSERT INTO setup (id, open_until) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET open_until = excluded.open_until')
      .run(this.now() + SETUP_WINDOW);
  }

  private get setupOpen() {
    const r = this.db.prepare('SELECT open_until FROM setup WHERE id = 1').get();
    return !!r && Number(r.open_until) > this.now();
  }

  /** Recovery, run by someone with access to the server itself. Studio data is not touched. */
  reset() {
    this.db.exec(`BEGIN IMMEDIATE; DELETE FROM owner; DELETE FROM sessions; ${AI_TABLES.map((t) => `DELETE FROM ${t};`).join(' ')} COMMIT;`);
    this.openSetup();
  }

  private token(request: Request): string | null {
    return COOKIE_RE.exec(request.headers.get('cookie') ?? '')?.[1] ?? null;
  }

  private cookie(request: Request, value: string, maxAge: number) {
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  }

  /** Who is signed in, for the shared server code (Env.SIGN_IN). */
  async identify(request: Request): Promise<{ subject: string; displayName: string } | null> {
    const token = this.token(request);
    if (!token) return null;
    const s = this.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').get(hashToken(token), this.now());
    const owner = s ? this.owner() : null;
    return owner ? { subject: 'owner', displayName: owner.name } : null;
  }

  /** A fresh cookie about once a day for a session in use, so regular use never signs out. */
  renewal(request: Request): string | null {
    const token = this.token(request);
    if (!token) return null;
    const now = this.now();
    const expires = now + SESSION_DAYS * DAY;
    const r = this.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND expires_at > ? AND expires_at < ?')
      .run(expires, hashToken(token), now, expires - DAY);
    return r.changes ? this.cookie(request, token, SESSION_DAYS * 86400) : null;
  }

  private startSession(request: Request): Response {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').run(hashToken(token), now, now + SESSION_DAYS * DAY);
    return json({ ok: true }, 200, { 'set-cookie': this.cookie(request, token, SESSION_DAYS * 86400) });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Checks the password, counting wrong ones per address. Queued, so simultaneous guesses are counted too. */
  private async verify(password: unknown, address: string): Promise<void> {
    if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD) throw badRequest('Enter your password.');
    await this.inTurn(async () => {
      const now = this.now();
      for (const [k, v] of this.failures) if (now - v.since > FAILURE_WINDOW) this.failures.delete(k);
      const f = this.failures.get(address) ?? { count: 0, since: now };
      if (f.count >= MAX_FAILURES) throw new HttpError(429, 'too_many_attempts', 'Too many wrong passwords. Wait 15 minutes and try again.');
      const owner = this.owner();
      if (!owner) throw new HttpError(409, 'needs_setup', 'Choose a password first.');
      if (await passwordMatches(password, owner.password)) { this.failures.delete(address); return; }
      this.failures.set(address, { ...f, count: f.count + 1 });
      throw new HttpError(403, 'wrong_password', 'That password is not right.');
    });
  }

  /** /api/auth/*. Cross-site writes are refused before this is called. */
  async handle(request: Request, address: string): Promise<Response> {
    const route = `${request.method} ${new URL(request.url).pathname}`;

    if (route === 'GET /api/auth/status') {
      return json({ signIn: 'owner', setup: this.needsSetup, setupOpen: this.setupOpen, minPassword: MIN_PASSWORD });
    }

    if (route === 'POST /api/auth/setup') {
      const body = await readJson(request, 4000);
      const taken = () => new HttpError(409, 'already_set_up', 'This studio already has an owner. Sign in instead.');
      if (!this.needsSetup) throw taken();
      if (!this.setupOpen) throw new HttpError(403, 'setup_closed', 'Setup closes an hour after the studio starts. Restart it, then choose your password.');
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80) throw badRequest('Enter your name (up to 80 characters).');
      const chosen = newPassword(body.password);
      const password = await this.inTurn(() => hashPassword(chosen));
      const made = this.db.prepare('INSERT INTO owner (id, name, password, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
        .run(name, password, new Date(this.now()).toISOString());
      if (!made.changes) throw taken();
      return this.startSession(request);
    }

    if (route === 'POST /api/auth/sign-in') {
      const body = await readJson(request, 4000);
      await this.verify(body.password, address);
      return this.startSession(request);
    }

    if (route === 'POST /api/auth/sign-out') {
      const token = this.token(request);
      if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      return json({ ok: true }, 200, { 'set-cookie': this.cookie(request, '', 0) });
    }

    if (route === 'POST /api/auth/password') {
      if (!(await this.identify(request))) throw new HttpError(401, 'unauthenticated', 'Sign in to use the studio.');
      const body = await readJson(request, 4000);
      const next = newPassword(body.next);
      await this.verify(body.current, address);
      const password = await this.inTurn(() => hashPassword(next));
      // Every other device is signed out; this one carries on with a new session.
      this.db.prepare('UPDATE owner SET password = ?, updated_at = ? WHERE id = 1').run(password, new Date(this.now()).toISOString());
      this.db.exec('DELETE FROM sessions');
      return this.startSession(request);
    }

    throw new HttpError(404, 'not_found', 'Not found.');
  }
}
