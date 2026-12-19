// The signed-in person's profile picture: GET to read it, PUT raw image bytes to
// set it, DELETE to remove it. Stored on the users row (migration 0008).
import { HttpError, badRequest, json, notFound } from './http';
import type { Env } from './identity';

export const MAX_AVATAR_BYTES = 256 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

function sniff(b: Uint8Array): (typeof TYPES)[number] | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

export async function profilePicture(request: Request, env: Env, userId: string): Promise<Response> {
  const db = env.DB;
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT avatar, avatar_type FROM users WHERE id = ? AND avatar IS NOT NULL')
      .bind(userId).first<{ avatar: ArrayBuffer | number[]; avatar_type: string }>();
    if (!row) throw notFound();
    const bytes = row.avatar instanceof ArrayBuffer ? new Uint8Array(row.avatar) : new Uint8Array(row.avatar);
    return new Response(bytes, {
      headers: {
        'content-type': row.avatar_type, 'x-content-type-options': 'nosniff',
        // Private to this person; the session's avatarVersion changes the address when the picture changes.
        'cache-control': 'private, max-age=86400',
      },
    });
  }
  if (request.method === 'PUT') {
    if (Number(request.headers.get('content-length') ?? 0) > MAX_AVATAR_BYTES) throw new HttpError(413, 'too_large', 'This picture is too large.');
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.byteLength) throw badRequest('No picture was sent.');
    if (bytes.byteLength > MAX_AVATAR_BYTES) throw new HttpError(413, 'too_large', 'This picture is too large.');
    const type = sniff(bytes);
    if (!type) throw badRequest('The picture must be a PNG, JPEG or WebP image.');
    const t = new Date().toISOString();
    await db.prepare('UPDATE users SET avatar = ?, avatar_type = ?, avatar_updated_at = ? WHERE id = ?').bind(bytes, type, t, userId).run();
    return json({ avatarVersion: t });
  }
  if (request.method === 'DELETE') {
    await db.prepare('UPDATE users SET avatar = NULL, avatar_type = NULL, avatar_updated_at = NULL WHERE id = ?').bind(userId).run();
    return json({ avatarVersion: null });
  }
  throw new HttpError(405, 'method_not_allowed', 'Use GET, PUT or DELETE.');
}
