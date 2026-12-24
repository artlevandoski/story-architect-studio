// The self-hosted edition: the shared API, the built web app, sign-in and the
// daily job in one Node process, with everything it keeps under one folder.
import { createReadStream, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import worker from '../../worker/src/index';
import { refuseCrossSite } from '../../worker/src/api';
import { runHealthCheck } from '../../worker/src/health';
import { errorResponse, HttpError, json, notFound, readJson } from '../../worker/src/http';
import type { Env } from '../../worker/src/identity';
import { OwnerSignIn } from './auth';
import { Backups } from './backup';
import { Database } from './database';
import { FileStore } from './files';
import { RateLimiter } from './limiter';
import { dailyCopy, migrate } from './migrate';
import { finishRestore } from './restore';
import { handleMcp } from './mcp';
import { daily } from './schedule';

export interface Options { data: string; client: string; migrations: string; backups?: string }

// Larger than the largest artwork original; the API checks each kind of request more tightly.
const MAX_BODY = 32 * 1024 * 1024;
const MAX_AUTH_BODY = 4000;
/** AI settings and an app's registration. A note itself may be longer. */
const MAX_AI_BODY = 40_000, MAX_MCP_BODY = 1_500_000;
/** Web apps that may name themselves as the Origin of an AI request. Others are refused; a server sends none. */
const AI_ORIGINS = new Set(['https://claude.ai', 'https://claude.com', 'https://chatgpt.com', 'https://gemini.google.com']);
const TYPES: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json',
};
const PAGE_HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
};

/** Every file of the built web app by its address. Only these are ever served. */
function webFiles(folder: string): Map<string, string> {
  const root = resolve(folder);
  const out = new Map<string, string>();
  for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || e.name.startsWith('.')) continue;
    const full = join(e.parentPath, e.name);
    out.set(full.slice(root.length).replaceAll('\\', '/'), full);
  }
  if (!out.has('/index.html')) throw new Error(`The web app is missing from ${root}.`);
  return out;
}

/**
 * The address the browser used. Behind an HTTPS proxy this process sees plain
 * HTTP, so the scheme comes from the proxy's header, or from the browser's own
 * Origin when it names this same host. A page on another site can set neither
 * the Host nor the Origin of a request, so the cross-site check still holds.
 */
export function requestUrl(headers: IncomingMessage['headers'], path: string): URL {
  const host = headers.host ?? 'localhost';
  let scheme = String(headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim() === 'https' ? 'https' : 'http';
  const origin = URL.parse(headers.origin ?? '');
  if (origin?.protocol === 'https:' && origin.host === host) scheme = 'https';
  // Joined as text: a path such as "//elsewhere" must not replace the host.
  return new URL(`${scheme}://${host}${path.startsWith('/') ? path : '/'}`);
}

async function readBody(req: IncomingMessage, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () => new HttpError(413, 'too_large', 'Request body is too large.');
  if (Number(req.headers['content-length'] ?? 0) > max) throw tooLarge();
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).byteLength;
    if (size > max) throw tooLarge();
    parts.push(part as Buffer);
  }
  return new Uint8Array(Buffer.concat(parts));
}

async function send(res: ServerResponse, response: Response, head: boolean, cookie: string | null) {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((v, k) => { if (k !== 'set-cookie') headers[k] = v; });
  const cookies = response.headers.getSetCookie();
  if (cookie && !cookies.length) cookies.push(cookie);
  if (cookies.length) headers['set-cookie'] = cookies;
  // Something large (a backup) is passed on as it is read. If that fails half way the
  // connection is cut, so the browser reports a failed download.
  if (response.body && headers['content-type'] === 'application/zip') {
    res.writeHead(response.status, headers);
    if (head) { await response.body.cancel(); res.end(); return; }
    await pipeline(Readable.fromWeb(response.body as never), res);
    return;
  }
  const body = Buffer.from(await response.arrayBuffer());
  headers['content-length'] = String(body.byteLength);
  res.writeHead(response.status, headers);
  res.end(head ? undefined : body);
}

export class Studio {
  readonly db: Database;
  readonly signIn: OwnerSignIn;
  readonly env: Env;
  readonly server: Server;
  readonly backups: Backups;
  private aiLimiter = new RateLimiter(120);
  private files: Map<string, string>;
  private copies: string;
  private stopDaily: () => void = () => undefined;

  constructor(opts: Options) {
    this.files = webFiles(opts.client);
    mkdirSync(opts.data, { recursive: true });
    const replaced = finishRestore(opts.data);
    if (replaced) console.log(`The backup was restored. What was here before is in ${replaced}.`);
    this.copies = join(opts.data, 'copies');
    this.db = new Database(join(opts.data, 'studio.sqlite'));
    const { applied, copy } = migrate(this.db, opts.migrations, this.copies);
    if (copy) console.log(`Copied the studio database to ${copy} before updating it.`);
    if (applied.length) console.log(`Database updated: ${applied.join(', ')}`);
    this.signIn = new OwnerSignIn(join(opts.data, 'sign-in.sqlite'));
    if (this.signIn.needsSetup) {
      this.signIn.openSetup();
      console.log('No owner yet: open the studio in a browser within the next hour and choose your password.');
    }
    this.backups = new Backups({ data: opts.data, folder: opts.backups, db: this.db, signIn: this.signIn });
    // Listed one by one on purpose: no environment variable can switch on the test identity here.
    this.env = {
      DB: this.db.binding, MEDIA: new FileStore(join(opts.data, 'media')).binding,
      APP_ENV: 'self-hosted', SIGN_IN: this.signIn, BACKUPS: this.backups, API_LIMITER: new RateLimiter(),
    };
    this.server = createServer((req, res) => { void this.respond(req, res); });
  }

  async dailyJob() {
    await runHealthCheck(this.env, 'schedule');
    dailyCopy(this.db, this.copies);
  }

  /** The 03:17 run. A problem with one half does not stop the other. */
  async nightly() {
    try { await this.dailyJob(); } finally { await this.backups.run('schedule'); }
  }

  /** Every day at 03:17, and at the start when the last run is over a day old (a server that is off at night). */
  async startSchedule() {
    const last = this.db.sqlite.prepare("SELECT MAX(ran_at) AS at FROM health_checks WHERE trigger = 'schedule'").get()?.at as string | null;
    this.stopDaily = daily(() => this.nightly());
    if (!last || Date.now() - Date.parse(last) > 86400_000) await this.dailyJob();
    // Not waited for: the studio is usable while its backup is made.
    if (await this.backups.due()) void this.backups.run('schedule');
  }

  private async respond(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = requestUrl(req.headers, req.url ?? '/');
      if (url.pathname === '/healthz') {
        this.db.sqlite.prepare('SELECT 1').get();
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
        return;
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await this.api(req, res, url);
      if (url.pathname === '/mcp' || url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/oauth-') || url.pathname === '/.well-known/openid-configuration') return await this.ai(req, res, url.pathname);
      this.page(req, res, url.pathname);
    } catch (e) {
      if (!(e instanceof HttpError) && !res.destroyed) console.error('request_failed', e instanceof Error ? e.name : 'unknown');
      if (res.headersSent) { res.destroy(); return; }
      const error = e instanceof HttpError ? e : new HttpError(400, 'invalid_request', 'The request could not be read.');
      res.setHeader('connection', 'close'); // the rest of a refused body may still be arriving
      await send(res, errorResponse(error), false, null);
    }
  }

  private async api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const method = req.method ?? 'GET';
    const isWrite = method !== 'GET' && method !== 'HEAD';
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const auth = url.pathname.startsWith('/api/auth/');
    const ai = url.pathname === '/api/ai' || url.pathname.startsWith('/api/ai/');
    // Without a sign-in nobody gets to send a large body.
    if (isWrite && !auth && !(await this.signIn.identify(new Request(url, { headers })))) {
      throw new HttpError(401, 'unauthenticated', 'Sign in to use the studio.');
    }
    const body = isWrite ? await readBody(req, auth ? MAX_AUTH_BODY : ai ? MAX_AI_BODY : MAX_BODY) : undefined;
    const request = new Request(url, { method, headers, body });
    if (auth) {
      if (isWrite) refuseCrossSite(request, url);
      return send(res, await this.signIn.handle(request, req.socket.remoteAddress ?? ''), false, null);
    }
    if (ai) {
      if (isWrite) refuseCrossSite(request, url);
      else if (!(await this.signIn.identify(request))) throw new HttpError(401, 'unauthenticated', 'Sign in to use the studio.');
      return send(res, this.signIn.ai.manage(method, url.pathname, isWrite ? await readJson(request, MAX_AI_BODY) : {}, url.searchParams), false, null);
    }
    return send(res, await worker.fetch(request, this.env), method === 'HEAD', this.signIn.renewal(request));
  }

  /**
   * Everything a connected AI or its app can reach. The owner's cookie means
   * nothing here, and while AI connections are off all of it is "not found".
   */
  private async ai(req: IncomingMessage, res: ServerResponse, path: string) {
    const access = this.signIn.ai;
    const address = access.address;
    if (!address) throw notFound();
    const { origin } = req.headers;
    if (origin && origin !== address && !AI_ORIGINS.has(origin)) throw new HttpError(403, 'forbidden_origin', 'This address may not use the studio.');
    const reply = (r: Response) => send(res, r, req.method === 'HEAD', null);
    const limit = async (key: string) => {
      if (!(await this.aiLimiter.limit({ key })).success) throw new HttpError(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');
    };

    if (path === '/mcp') {
      const who = access.identify(req.headers.authorization);
      if (!who) {
        res.setHeader('connection', 'close');
        return reply(json({ error: 'invalid_token' }, 401, { 'www-authenticate': `Bearer resource_metadata="${address}/.well-known/oauth-protected-resource/mcp", scope="studio"` }));
      }
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }).end(); return; }
      await limit(who.id);
      let message: unknown;
      try { message = JSON.parse(new TextDecoder().decode(await readBody(req, MAX_MCP_BODY))); } catch (e) {
        if (e instanceof HttpError) throw e;
        return reply(json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400));
      }
      return reply(await handleMcp(message, new Headers(Object.entries(req.headers).filter((h): h is [string, string] => typeof h[1] === 'string')), who, await this.asOwner()));
    }

    await limit(`oauth ${req.socket.remoteAddress}`);
    if (req.method === 'GET' || req.method === 'HEAD') {
      const found = access.metadata(path);
      if (!found) throw notFound();
      return reply(found);
    }
    if (req.method !== 'POST' || !['/oauth/register', '/oauth/token'].includes(path)) throw notFound();
    const body = new TextDecoder().decode(await readBody(req, MAX_AI_BODY));
    if (path === '/oauth/token') return reply(access.exchange(new URLSearchParams(body), req.headers.authorization));
    let app: unknown;
    try { app = JSON.parse(body); } catch { app = null; }
    return reply(access.register(app && typeof app === 'object' ? app as Record<string, unknown> : {}));
  }

  /** Reads for a connected AI go through the same API as the owner's own screens. */
  private async asOwner() {
    const displayName = this.signIn.ownerName;
    if (!displayName) throw new HttpError(503, 'needs_setup', 'The studio has no owner yet.');
    const env: Env = { ...this.env, SIGN_IN: { identify: async () => ({ subject: 'owner', displayName }) } };
    const get = async <T>(path: string): Promise<T | null> => {
      const r = await worker.fetch(new Request(`http://studio.internal${path}`, { headers: { 'x-time-zone': Intl.DateTimeFormat().resolvedOptions().timeZone } }), env);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`read ${r.status}`);
      return await r.json() as T;
    };
    const ws = (await get<{ workspaces: { id: string }[] }>('/api/session'))!.workspaces[0]!.id;
    return { db: this.env.DB, ws, read: <T>(path: string) => get<T>(`/api/w/${ws}${path}`) };
  }

  private page(req: IncomingMessage, res: ServerResponse, path: string) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }).end(); return; }
    const known = this.files.get(path);
    // Any other address is a page of the app, except a missing build file, which must not answer with HTML.
    if (!known && path.startsWith('/assets/')) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
    const file = known ?? this.files.get('/index.html')!;
    res.writeHead(200, {
      ...PAGE_HEADERS, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size,
      'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  async close() {
    this.stopDaily();
    if (this.server.listening) {
      await new Promise<void>((done) => {
        this.server.close(() => done());
        this.server.closeIdleConnections();
        setTimeout(() => this.server.closeAllConnections(), 5000).unref();
      });
    }
    await this.backups.stop();
    this.db.close();
    this.signIn.close();
  }
}
