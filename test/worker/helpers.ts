import { exports } from 'cloudflare:workers';

export const BASE = 'http://localhost';
let n = 0;
export const key = () => `test-key-${Date.now()}-${++n}`;
export const uid = () => crypto.randomUUID();

export interface Client {
  get<T = any>(path: string): Promise<{ status: number; body: T }>;
  send<T = any>(method: string, path: string, body?: unknown, idemKey?: string): Promise<{ status: number; body: T; replay: boolean }>;
  ws: string;
}

async function call(user: string, method: string, path: string, body?: unknown, idemKey?: string, host = BASE) {
  const headers: Record<string, string> = { 'x-test-user': user };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['idempotency-key'] = idemKey ?? key();
  const res = await (exports as any).default.fetch(new Request(host + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json(), replay: res.headers.get('idempotent-replay') === 'true' };
}

export const rawCall = call;

export async function client(user: 'tester-a' | 'tester-b'): Promise<Client> {
  const session = await call(user, 'GET', '/api/session');
  const ws = session.body.workspaces[0].id as string;
  return {
    ws,
    get: (p) => call(user, 'GET', `/api/w/${ws}${p}`) as any,
    send: (m, p, b, k) => call(user, m, `/api/w/${ws}${p}`, b, k) as any,
  };
}

/** Sends raw bytes (uploads) or reads a binary response. */
export async function bytesCall(user: string, method: string, path: string, body?: Uint8Array) {
  const res = await (exports as any).default.fetch(new Request(BASE + path, {
    method, headers: { 'x-test-user': user, 'content-type': 'application/octet-stream' }, body,
  }));
  const buf = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, bytes: buf, headers: res.headers, json: () => JSON.parse(new TextDecoder().decode(buf)) };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A buffer that starts with the PNG signature (the server checks magic bytes, not full decoding). */
export function fakePng(size = 64, seed = 1): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let i = 8; i < size; i++) b[i] = (i * 31 + seed * 7) & 0xff;
  return b;
}
