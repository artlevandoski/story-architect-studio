// Who may connect an AI to the studio. Off until the owner turns it on. An app
// such as Claude, ChatGPT or Gemini asks through OAuth (the owner signs in here
// and chooses the projects); a tool on the owner's computer can use a key.
// Kept beside the sign-in, so exports never hold it, and every key, code and
// token only as SHA-256. Backups leave all of it out.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError, badRequest, json, notFound } from '../../worker/src/http';
import { newId, ID_RE } from '../../shared/ids';
import type { AiAccessReport, AiConnection, AiConnectRequest } from '../../shared/types';

export const AI_TABLES = ['ai_settings', 'ai_apps', 'ai_codes', 'ai_tokens', 'ai_connections'] as const;
export const AI_SCHEMA = `
  CREATE TABLE IF NOT EXISTS ai_settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, address TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ai_apps (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, secret_hash TEXT, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS ai_connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, app_id TEXT, projects TEXT, can_send INTEGER NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER);
  CREATE TABLE IF NOT EXISTS ai_codes (hash TEXT PRIMARY KEY, app_id TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, name TEXT NOT NULL, projects TEXT, can_send INTEGER NOT NULL, expires_at INTEGER NOT NULL, connection_id TEXT);
  CREATE TABLE IF NOT EXISTS ai_tokens (hash TEXT PRIMARY KEY, connection_id TEXT NOT NULL, kind TEXT NOT NULL, expires_at INTEGER, replaced_at INTEGER);`;

const MINUTE = 60_000, DAY = 86400_000;
const CODE_LIFE = 5 * MINUTE, ACCESS_LIFE = 60 * MINUTE, REFRESH_LIFE = 90 * DAY, APP_UNUSED = DAY;
/** An app that lost the answer to a refresh may ask once more with the same token. */
const REFRESH_GRACE = MINUTE;
const MAX_APPS = 50, MAX_CONNECTIONS = 50, MAX_PROJECTS = 500;
const SCOPE = 'studio';

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const secret = (prefix: string) => prefix + randomBytes(32).toString('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

type Row = Record<string, unknown>;
export interface AiCaller { id: string; name: string; projects: string[] | null; canSend: boolean }

/** An OAuth error, in the form RFC 6749 asks for. */
const oauthError = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);

function redirectAllowed(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 500) return false;
  const u = URL.parse(v);
  return !!u && !u.hash && !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname)));
}
/** An app on this computer picks a new port each time; everything else must match exactly. */
function redirectMatches(wanted: string, registered: string[]): boolean {
  if (registered.includes(wanted)) return true;
  const w = URL.parse(wanted);
  if (!w || w.protocol !== 'http:' || !LOOPBACK.has(w.hostname)) return false;
  return registered.some((r) => { const u = URL.parse(r); return !!u && u.protocol === 'http:' && u.hostname === w.hostname && u.pathname === w.pathname && u.search === w.search; });
}

/** Where the sign-in goes back to, in words. The app's own name proves nothing; this address does. */
export function appAt(redirect: string): { host: string; known: string | null } {
  const u = new URL(redirect);
  const under = (d: string) => u.hostname === d || u.hostname.endsWith('.' + d);
  const known = u.protocol !== 'https:' ? null : under('claude.ai') || under('claude.com') ? 'Claude' : under('chatgpt.com') || under('openai.com') ? 'ChatGPT'
    : u.hostname === 'gemini.google.com' ? 'Gemini' : under('google.com') ? 'Google' : null;
  return { host: LOOPBACK.has(u.hostname) ? 'this computer' : u.hostname, known };
}

function nameField(v: unknown): string {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!t || t.length > 80) throw badRequest('Give the connection a name (up to 80 characters).');
  return t;
}
/** null means every project, also later ones. */
function projectsField(v: unknown): string | null {
  if (v === null) return null;
  if (!Array.isArray(v) || !v.length || v.length > MAX_PROJECTS || v.some((x) => typeof x !== 'string' || !ID_RE.test(x))) throw badRequest('Choose at least one project.');
  return JSON.stringify([...new Set(v)]);
}

export class AiAccess {
  constructor(private db: DatabaseSync, private now: () => number = Date.now) {}

  private row(sql: string, ...binds: (string | number | null)[]) { return this.db.prepare(sql).get(...binds) as Row | undefined; }
  private settings() {
    const r = this.row('SELECT enabled, address FROM ai_settings WHERE id = 1');
    return { enabled: !!r?.enabled, address: r ? String(r.address) : null };
  }
  /** The studio's address as the owner opened it, or null while connections are off. */
  get address() { const s = this.settings(); return s.enabled ? s.address : null; }

  private connections(): AiConnection[] {
    return (this.db.prepare('SELECT * FROM ai_connections ORDER BY created_at DESC').all() as Row[]).map((r) => ({
      id: String(r.id), name: String(r.name), kind: r.app_id ? 'app' : 'key', projects: r.projects === null ? null : JSON.parse(String(r.projects)) as string[],
      canSend: !!r.can_send, createdAt: new Date(Number(r.created_at)).toISOString(), usedAt: r.used_at ? new Date(Number(r.used_at)).toISOString() : null,
    }));
  }
  private report(): AiAccessReport { return { ...this.settings(), connections: this.connections() }; }

  private addConnection(name: string, appId: string | null, projects: string | null, canSend: boolean): string {
    if (Number(this.row('SELECT COUNT(*) AS n FROM ai_connections')!.n) >= MAX_CONNECTIONS) throw badRequest('Remove a connection you no longer use first.');
    const id = newId();
    this.db.prepare('INSERT INTO ai_connections (id, name, app_id, projects, can_send, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, name, appId, projects, canSend ? 1 : 0, this.now());
    return id;
  }
  private token(connectionId: string, kind: 'key' | 'access' | 'refresh', life: number | null): string {
    const t = secret(`sas_${kind}_`);
    this.db.prepare('INSERT INTO ai_tokens (hash, connection_id, kind, expires_at) VALUES (?, ?, ?, ?)').run(hash(t), connectionId, kind, life && this.now() + life);
    return t;
  }
  private remove(id: string) {
    this.db.prepare('DELETE FROM ai_tokens WHERE connection_id = ?').run(id);
    this.db.prepare('DELETE FROM ai_codes WHERE connection_id = ?').run(id);
    return this.db.prepare('DELETE FROM ai_connections WHERE id = ?').run(id).changes;
  }
  private tidy() {
    const t = this.now();
    this.db.prepare('DELETE FROM ai_codes WHERE expires_at < ?').run(t - DAY);
    this.db.prepare('DELETE FROM ai_tokens WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM ai_apps WHERE created_at < ? AND id NOT IN (SELECT app_id FROM ai_connections WHERE app_id IS NOT NULL)').run(t - APP_UNUSED);
  }

  /** The connection a request belongs to, or null. The only thing that opens /mcp. */
  identify(authorization: string | undefined): AiCaller | null {
    const t = /^Bearer +(sas_(?:key|access)_[A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
    if (!t || !this.address) return null;
    const r = this.row(`SELECT c.* FROM ai_tokens t JOIN ai_connections c ON c.id = t.connection_id
      WHERE t.hash = ? AND t.kind IN ('key', 'access') AND (t.expires_at IS NULL OR t.expires_at > ?)`, hash(t), this.now());
    if (!r) return null;
    if (this.now() - Number(r.used_at ?? 0) > MINUTE) this.db.prepare('UPDATE ai_connections SET used_at = ? WHERE id = ?').run(this.now(), String(r.id));
    return { id: String(r.id), name: String(r.name), projects: r.projects === null ? null : JSON.parse(String(r.projects)) as string[], canSend: !!r.can_send };
  }

  // ---------- the owner's own settings: /api/ai/*, signed in and same-site only ----------

  manage(method: string, path: string, body: Row, query: URLSearchParams): Response {
    const route = `${method} ${path}`;
    if (route === 'GET /api/ai') return json(this.report());

    if (route === 'POST /api/ai/enabled') {
      if (body.enabled === true) {
        const u = URL.parse(String(body.address ?? ''));
        if (!u || !['http:', 'https:'].includes(u.protocol)) throw badRequest('The studio address is not valid.');
        this.db.prepare('INSERT INTO ai_settings (id, enabled, address) VALUES (1, 1, ?) ON CONFLICT (id) DO UPDATE SET enabled = 1, address = excluded.address').run(u.origin);
      } else {
        this.db.prepare('UPDATE ai_settings SET enabled = 0 WHERE id = 1').run();
      }
      return json(this.report());
    }

    if (route === 'POST /api/ai/keys') {
      if (!this.address) throw badRequest('Turn on AI connections first.');
      const id = this.addConnection(nameField(body.name), null, projectsField(body.projects), body.canSend === true);
      return json({ key: this.token(id, 'key', null), report: this.report() }, 201);
    }

    const one = /^\/api\/ai\/connections\/([0-9a-f-]{36})(\/remove)?$/.exec(path);
    if (method === 'POST' && one) {
      if (one[2]) {
        if (!this.remove(one[1]!)) throw notFound();
      } else if (!this.db.prepare('UPDATE ai_connections SET projects = ?, can_send = ? WHERE id = ?').run(projectsField(body.projects), body.canSend === true ? 1 : 0, one[1]!).changes) throw notFound();
      return json(this.report());
    }

    if (route === 'GET /api/ai/connect') {
      const r = this.request(query);
      return json({ name: r.appName, ...appAt(r.redirect) } satisfies AiConnectRequest);
    }
    if (route === 'POST /api/ai/connect') {
      const r = this.request(new URLSearchParams(String(body.query ?? '')));
      const back = new URL(r.redirect);
      if (r.state !== null) back.searchParams.set('state', r.state);
      back.searchParams.set('iss', this.address!);
      if (body.allow !== true) {
        back.searchParams.set('error', 'access_denied');
      } else {
        const code = secret('sas_code_');
        this.tidy();
        this.db.prepare('INSERT INTO ai_codes (hash, app_id, redirect, challenge, name, projects, can_send, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(hash(code), r.appId, r.redirect, r.challenge, nameField(body.name), projectsField(body.projects), body.canSend === true ? 1 : 0, this.now() + CODE_LIFE);
        back.searchParams.set('code', code);
      }
      return json({ location: back.href });
    }
    throw notFound();
  }

  /** Checks an app's request to connect. Until app and address are known to belong together, nothing is sent back to that address. */
  private request(q: URLSearchParams) {
    if (!this.address) throw new HttpError(403, 'ai_off', 'AI connections are turned off. Turn them on in Settings, then connect again.');
    const app = this.row('SELECT * FROM ai_apps WHERE id = ?', q.get('client_id') ?? '');
    const redirect = q.get('redirect_uri') ?? '';
    if (!app || !redirectMatches(redirect, JSON.parse(String(app.redirects)) as string[])) throw badRequest('This app is not known here. Start again from the app: remove the connector there and add it once more.');
    const challenge = q.get('code_challenge') ?? '';
    if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw badRequest('This app asked in a way the studio does not support.');
    if (!this.forHere(q.get('resource'))) throw badRequest('This app asked for a different address than this studio.');
    return { appId: String(app.id), appName: String(app.name), redirect, challenge, state: q.get('state') };
  }
  /** The resource an app names must be this studio (RFC 8707). */
  private forHere(resource: string | null): boolean {
    return resource === null || [this.address!, `${this.address}/mcp`].includes(resource.replace(/\/$/, ''));
  }

  // ---------- for the apps: metadata, registration and tokens ----------

  metadata(path: string): Response | null {
    const at = this.address;
    if (!at) return null;
    if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') {
      return json({ resource: `${at}/mcp`, authorization_servers: [at], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Story Architect Studio' });
    }
    if (path === '/.well-known/oauth-authorization-server') {
      return json({
        issuer: at, authorization_endpoint: `${at}/connect-ai`, token_endpoint: `${at}/oauth/token`, registration_endpoint: `${at}/oauth/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'], scopes_supported: [SCOPE, 'offline_access'],
        authorization_response_iss_parameter_supported: true,
      });
    }
    return null;
  }

  /** An app introduces itself (RFC 7591). That alone gives it nothing: the owner still has to approve it. */
  register(body: Row): Response {
    const redirects = body.redirect_uris;
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10 || !redirects.every(redirectAllowed)) return oauthError('invalid_redirect_uri', 'Every redirect URI must use https, or http on this computer.');
    this.tidy();
    if (Number(this.row('SELECT COUNT(*) AS n FROM ai_apps')!.n) >= MAX_APPS) return oauthError('temporarily_unavailable', 'Too many apps have asked to connect. Try again tomorrow.', 503);
    const method = ['client_secret_post', 'client_secret_basic'].includes(String(body.token_endpoint_auth_method)) ? String(body.token_endpoint_auth_method) : 'none';
    const clientSecret = method === 'none' ? null : secret('sas_app_');
    const name = (typeof body.client_name === 'string' ? body.client_name.replace(/\s+/g, ' ').trim().slice(0, 80) : '') || 'Unnamed app';
    const id = newId();
    this.db.prepare('INSERT INTO ai_apps (id, name, redirects, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, JSON.stringify(redirects), clientSecret && hash(clientSecret), this.now());
    return json({
      client_id: id, client_id_issued_at: Math.floor(this.now() / 1000), client_name: name, redirect_uris: redirects, grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: method, scope: SCOPE, ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    }, 201);
  }

  exchange(form: URLSearchParams, authorization: string | undefined): Response {
    let clientId = form.get('client_id'), clientSecret = form.get('client_secret');
    const basic = /^Basic +([A-Za-z0-9+/=]+)$/i.exec(authorization ?? '')?.[1];
    if (basic) {
      const [i, ...rest] = Buffer.from(basic, 'base64').toString().split(':');
      try { clientId = decodeURIComponent(i!); clientSecret = decodeURIComponent(rest.join(':')); } catch { /* refused below */ }
    }
    const app = this.row('SELECT * FROM ai_apps WHERE id = ?', clientId ?? '');
    if (!app || (app.secret_hash && !same(String(app.secret_hash), hash(clientSecret ?? '')))) return oauthError('invalid_client', 'This app is not known here.', 401);
    if (!this.forHere(form.get('resource'))) return oauthError('invalid_target', 'That is not this studio.');
    const t = this.now();

    if (form.get('grant_type') === 'authorization_code') {
      const h = hash(form.get('code') ?? '');
      const code = this.row('SELECT * FROM ai_codes WHERE hash = ? AND app_id = ?', h, String(app.id));
      const bad = () => oauthError('invalid_grant', 'The code is not valid or has expired.');
      if (!code) return bad();
      // Used twice: someone else may have seen it, so what it opened is closed.
      if (code.connection_id) { this.remove(String(code.connection_id)); return bad(); }
      const verifier = form.get('code_verifier') ?? '';
      if (Number(code.expires_at) < t || code.redirect !== form.get('redirect_uri')
        || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !same(createHash('sha256').update(verifier).digest('base64url'), String(code.challenge))) {
        this.db.prepare('DELETE FROM ai_codes WHERE hash = ?').run(h);
        return bad();
      }
      const id = this.addConnection(String(code.name), String(app.id), code.projects === null ? null : String(code.projects), !!code.can_send);
      this.db.prepare('UPDATE ai_codes SET connection_id = ? WHERE hash = ?').run(id, h);
      return this.tokens(id);
    }

    if (form.get('grant_type') === 'refresh_token') {
      const h = hash(form.get('refresh_token') ?? '');
      const old = this.row(`SELECT t.* FROM ai_tokens t JOIN ai_connections c ON c.id = t.connection_id WHERE t.hash = ? AND t.kind = 'refresh' AND c.app_id = ?`, h, String(app.id));
      if (!old || Number(old.expires_at) < t) return oauthError('invalid_grant', 'Connect again from the app.');
      if (old.replaced_at && t - Number(old.replaced_at) > REFRESH_GRACE) {
        this.remove(String(old.connection_id));
        return oauthError('invalid_grant', 'This connection was closed because an old token was used again. Connect again from the app.');
      }
      if (!old.replaced_at) this.db.prepare('UPDATE ai_tokens SET replaced_at = ? WHERE hash = ?').run(t, h);
      this.tidy();
      return this.tokens(String(old.connection_id));
    }
    return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }

  private tokens(connectionId: string): Response {
    return json({
      access_token: this.token(connectionId, 'access', ACCESS_LIFE), token_type: 'Bearer', expires_in: ACCESS_LIFE / 1000,
      refresh_token: this.token(connectionId, 'refresh', REFRESH_LIFE), scope: SCOPE,
    }, 200, { pragma: 'no-cache' });
  }
}
