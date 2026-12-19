import { describe, expect, it } from 'vitest';
import { accessConfig, accessToken, allowedEmails, verifyAccessToken, type AccessConfig } from '../../worker/src/access';

const config: AccessConfig = { teamDomain: 'https://studio-test.cloudflareaccess.com', audience: 'aud-123' };
const now = 1_800_000_000;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

async function keyPair() {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { pair, jwk };
}

async function sign(privateKey: CryptoKey, header: object, claims: object) {
  const body = `${enc(header)}.${enc(claims)}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(body)));
  return `${body}.${b64url(sig)}`;
}

const good = { iss: config.teamDomain, aud: [config.audience], sub: 'user-1', email: 'Owner@Example.com', exp: now + 600, nbf: now - 5 };

describe('Cloudflare Access token verification', async () => {
  const { pair, jwk } = await keyPair();
  const other = await keyPair();
  const keys = async () => [{ kid: 'k1', kty: 'RSA', n: jwk.n!, e: jwk.e! }];
  const header = { alg: 'RS256', kid: 'k1', typ: 'JWT' };

  it('accepts a valid token and lowercases the email', async () => {
    const t = await sign(pair.privateKey, header, good);
    expect(await verifyAccessToken(t, config, keys, now)).toEqual({ sub: 'user-1', email: 'owner@example.com', exp: now + 600 });
  });

  it('refuses a wrong signature, audience, issuer or expired token', async () => {
    const forged = await sign(other.pair.privateKey, header, good);
    await expect(verifyAccessToken(forged, config, keys, now)).rejects.toThrow('Bad signature');
    const wrongAud = await sign(pair.privateKey, header, { ...good, aud: ['someone-else'] });
    await expect(verifyAccessToken(wrongAud, config, keys, now)).rejects.toThrow('Wrong audience');
    const wrongIss = await sign(pair.privateKey, header, { ...good, iss: 'https://evil.cloudflareaccess.com' });
    await expect(verifyAccessToken(wrongIss, config, keys, now)).rejects.toThrow('Wrong issuer');
    const expired = await sign(pair.privateKey, header, { ...good, exp: now - 120 });
    await expect(verifyAccessToken(expired, config, keys, now)).rejects.toThrow('expired');
    const early = await sign(pair.privateKey, header, { ...good, nbf: now + 600 });
    await expect(verifyAccessToken(early, config, keys, now)).rejects.toThrow('not yet valid');
  });

  it('refuses other algorithms, unknown keys, service tokens and junk', async () => {
    const none = `${enc({ alg: 'none', kid: 'k1' })}.${enc(good)}.`;
    await expect(verifyAccessToken(none, config, keys, now)).rejects.toThrow('algorithm');
    const hs = await sign(pair.privateKey, { alg: 'HS256', kid: 'k1' }, good);
    await expect(verifyAccessToken(hs, config, keys, now)).rejects.toThrow('algorithm');
    const unknown = await sign(pair.privateKey, { ...header, kid: 'k9' }, good);
    await expect(verifyAccessToken(unknown, config, keys, now)).rejects.toThrow('Unknown signing key');
    const service = await sign(pair.privateKey, header, { ...good, email: undefined });
    await expect(verifyAccessToken(service, config, keys, now)).rejects.toThrow('no user');
    await expect(verifyAccessToken('a.b', config, keys, now)).rejects.toThrow('Malformed');
    await expect(verifyAccessToken('a.b!.c', config, keys, now)).rejects.toThrow('Malformed');
  });

  it('reloads keys once when a token names a new key (rotation)', async () => {
    const rotated = await keyPair();
    let calls = 0;
    const source = async (refresh: boolean) => {
      calls++;
      return refresh ? [{ kid: 'k2', kty: 'RSA', n: rotated.jwk.n!, e: rotated.jwk.e! }] : [];
    };
    const t = await sign(rotated.pair.privateKey, { ...header, kid: 'k2' }, good);
    expect((await verifyAccessToken(t, config, source, now)).sub).toBe('user-1');
    expect(calls).toBe(2);
  });
});

describe('Access settings', () => {
  it('needs both settings and a real team domain', () => {
    expect(accessConfig({})).toBeNull();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: 'https://a.cloudflareaccess.com' })).toBeNull();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: 'https://a.cloudflareaccess.com/', ACCESS_AUD: 'x' })).toEqual({ teamDomain: 'https://a.cloudflareaccess.com', audience: 'x' });
    expect(() => accessConfig({ ACCESS_TEAM_DOMAIN: 'https://evil.example.com', ACCESS_AUD: 'x' })).toThrow();
  });

  it('reads the token from the header or the cookie, and the owner list', () => {
    expect(accessToken(new Request('https://x', { headers: { 'cf-access-jwt-assertion': 'h.p.s' } }))).toBe('h.p.s');
    expect(accessToken(new Request('https://x', { headers: { cookie: 'a=1; CF_Authorization=c.p.s; b=2' } }))).toBe('c.p.s');
    expect(accessToken(new Request('https://x'))).toBeNull();
    expect([...allowedEmails({ OWNER_EMAILS: ' Owner@Example.com, ,second@example.com' })]).toEqual(['owner@example.com', 'second@example.com']);
  });
});
