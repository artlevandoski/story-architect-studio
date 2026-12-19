/**
 * Cloudflare Access sign-in.
 *
 * Access sits in front of the hosted Worker and signs every request it lets
 * through with a JWT (header Cf-Access-Jwt-Assertion, cookie CF_Authorization).
 * The Worker never trusts that a request came through Access: it verifies the
 * token's RS256 signature against the team's published keys and checks issuer,
 * audience, expiry and subject. The app stores no passwords.
 */

export interface AccessConfig {
  /** https://<team>.cloudflareaccess.com */
  teamDomain: string;
  /** The Access application's audience (AUD) tag. */
  audience: string;
}

export interface AccessClaims { sub: string; email: string; exp: number }

export class AccessError extends Error {}

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }
export type KeySource = (refresh: boolean) => Promise<Jwk[]>;

const SKEW_S = 60;
const TEAM_RE = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;

export function accessConfig(env: { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }): AccessConfig | null {
  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim().replace(/\/$/, '');
  const audience = env.ACCESS_AUD?.trim();
  if (!teamDomain || !audience) return null;
  if (!TEAM_RE.test(teamDomain)) throw new AccessError('ACCESS_TEAM_DOMAIN must look like https://<team>.cloudflareaccess.com');
  return { teamDomain, audience };
}

/** The token Access attached to this request, if any. */
export function accessToken(request: Request): string | null {
  const header = request.headers.get('cf-access-jwt-assertion');
  if (header) return header;
  const cookie = request.headers.get('cookie') ?? '';
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie);
  return m ? m[1]! : null;
}

function b64urlBytes(part: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw new AccessError('Malformed token.');
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(part: string): Record<string, unknown> {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64urlBytes(part)));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new AccessError('Malformed token.');
  }
}

/** Verifies an Access token and returns its claims. Throws AccessError on any problem. */
export async function verifyAccessToken(
  token: string, config: AccessConfig, keys: KeySource, nowS = Math.floor(Date.now() / 1000),
): Promise<AccessClaims> {
  if (token.length > 8192) throw new AccessError('Token too long.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new AccessError('Malformed token.');
  const [h, p, s] = parts as [string, string, string];
  const header = b64urlJson(h);
  if (header.alg !== 'RS256') throw new AccessError('Unexpected signing algorithm.');
  const kid = typeof header.kid === 'string' ? header.kid : '';

  let key = (await keys(false)).find((k) => k.kid === kid);
  if (!key) key = (await keys(true)).find((k) => k.kid === kid); // keys rotate
  if (!key || key.kty !== 'RSA') throw new AccessError('Unknown signing key.');

  const cryptoKey = await crypto.subtle.importKey(
    'jwk', { kty: 'RSA', n: key.n, e: key.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'],
  );
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new AccessError('Bad signature.');

  const claims = b64urlJson(p);
  if (claims.iss !== config.teamDomain) throw new AccessError('Wrong issuer.');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.audience)) throw new AccessError('Wrong audience.');
  const exp = Number(claims.exp);
  if (!Number.isFinite(exp) || exp + SKEW_S < nowS) throw new AccessError('Token expired.');
  if (claims.nbf !== undefined && Number(claims.nbf) - SKEW_S > nowS) throw new AccessError('Token not yet valid.');
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
  // Service tokens have no user email; only people may use the studio.
  if (!sub || !email || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new AccessError('Token has no user.');
  return { sub, email, exp };
}

// Keys are cached per Worker isolate. A refresh (unknown key ID) is allowed at
// most once a minute so a flood of bad tokens cannot hammer the key endpoint.
let cache: { team: string; keys: Jwk[]; at: number } | null = null;
let lastRefresh = 0;

export function teamKeys(config: AccessConfig): KeySource {
  return async (refresh) => {
    const now = Date.now();
    const fresh = cache && cache.team === config.teamDomain && now - cache.at < 10 * 60_000;
    if (fresh && !(refresh && now - lastRefresh > 60_000)) return cache!.keys;
    if (refresh) lastRefresh = now;
    const res = await fetch(`${config.teamDomain}/cdn-cgi/access/certs`);
    if (!res.ok) throw new AccessError('Could not load sign-in keys.');
    const body = (await res.json()) as { keys?: Jwk[] };
    const keys = (body.keys ?? []).filter((k) => k && typeof k.kid === 'string' && k.kty === 'RSA');
    cache = { team: config.teamDomain, keys, at: now };
    return keys;
  };
}

/** Comma-separated owner emails. Anyone else who gets past Access is still refused. */
export function allowedEmails(env: { OWNER_EMAILS?: string }): Set<string> {
  return new Set((env.OWNER_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));
}
