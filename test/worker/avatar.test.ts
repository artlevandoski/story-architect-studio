import { describe, expect, it } from 'vitest';
import { bytesCall, client, fakePng } from './helpers';
import type { SessionInfo } from '../../shared/types';

const session = async (user: 'tester-a' | 'tester-b') => { await client(user); return (await bytesCall(user, 'GET', '/api/session')).json() as SessionInfo; };

describe('profile picture', () => {
  it('saves, serves, replaces and removes a picture for the signed-in person only', async () => {
    expect((await bytesCall('tester-a', 'GET', '/api/me/avatar')).status).toBe(404);
    const png = fakePng(300, 3);
    const put = await bytesCall('tester-a', 'PUT', '/api/me/avatar', png);
    expect(put.status).toBe(200);
    const first = (await session('tester-a')).user.avatarVersion;
    expect(first).toBe(put.json().avatarVersion);

    const got = await bytesCall('tester-a', 'GET', '/api/me/avatar?v=1');
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('cache-control')).toContain('private');
    expect([...got.bytes]).toEqual([...png]);

    // Another person neither sees nor gets this picture.
    expect((await session('tester-b')).user.avatarVersion ?? null).toBeNull();
    expect((await bytesCall('tester-b', 'GET', '/api/me/avatar')).status).toBe(404);

    await new Promise((r) => setTimeout(r, 5));
    await bytesCall('tester-a', 'PUT', '/api/me/avatar', fakePng(200, 9));
    expect((await session('tester-a')).user.avatarVersion! > first!).toBe(true);

    expect((await bytesCall('tester-a', 'DELETE', '/api/me/avatar')).status).toBe(200);
    expect((await session('tester-a')).user.avatarVersion).toBeNull();
    expect((await bytesCall('tester-a', 'GET', '/api/me/avatar')).status).toBe(404);
  });

  it('refuses files that are not PNG, JPEG or WebP, and pictures over 256 KB', async () => {
    const gif = new TextEncoder().encode('GIF89a not really');
    expect((await bytesCall('tester-a', 'PUT', '/api/me/avatar', gif)).status).toBe(400);
    expect((await bytesCall('tester-a', 'PUT', '/api/me/avatar', new Uint8Array(0))).status).toBe(400);
    expect((await bytesCall('tester-a', 'PUT', '/api/me/avatar', fakePng(256 * 1024 + 1))).status).toBe(413);
  });
});
