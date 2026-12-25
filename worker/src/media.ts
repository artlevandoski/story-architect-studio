// Artwork: immutable asset versions in private R2 storage.
//
// 1. POST /artwork (or POST /items/:id/versions) records the item and a pending
//    asset with the declared type, size and SHA-256 of the original and thumbnail.
// 2. PUT /assets/:id/original and /assets/:id/thumb upload the bytes. Each is
//    checked against the declaration (size, magic bytes, digest) before it is
//    stored. Re-sending identical bytes is harmless.
// 3. When both objects are stored the asset becomes ready and, if it is the
//    newest version, the artwork item shows it.
// Reads always check workspace membership and the asset's workspace first.
import { HttpError, badRequest, json, notFound, sha256Bytes } from './http';
import {
  id, int, itemOrThrow, now, on, oneOf, projectOrThrow, revision, str, tagList, tagStatements, toAsset,
  write, type Ctx, type Row,
} from './api';
import { newId } from '../../shared/ids';
import {
  ART_ROLES, ARTWORK_LABELS, IMAGE_TYPES, MAX_ORIGINAL_BYTES, MAX_THUMB_BYTES, THUMB_TYPES,
  type AssetInfo, type Item,
} from '../../shared/types';

const HEX64 = /^[0-9a-f]{64}$/;

interface Declared {
  contentType: string; bytes: number; digest: string; width: number | null; height: number | null;
  thumbType: string; thumbBytes: number; thumbDigest: string;
}

function declared(body: Row): Declared {
  const digest = str(body, 'digest', { max: 64, required: true })!;
  const thumbDigest = str(body, 'thumbDigest', { max: 64, required: true })!;
  if (!HEX64.test(digest) || !HEX64.test(thumbDigest)) throw badRequest('Digests must be SHA-256 hex.');
  const contentType = oneOf(body, 'contentType', IMAGE_TYPES);
  const thumbType = oneOf(body, 'thumbType', THUMB_TYPES);
  if (!contentType || !thumbType) throw badRequest('Choose a PNG, JPEG, WebP or GIF image.');
  return {
    contentType, thumbType, digest, thumbDigest,
    bytes: int(body, 'bytes', 1, MAX_ORIGINAL_BYTES)!,
    thumbBytes: int(body, 'thumbBytes', 1, MAX_THUMB_BYTES)!,
    width: int(body, 'width', 1, 50_000, false), height: int(body, 'height', 1, 50_000, false),
  };
}

const objectKey = (ws: string, assetId: string, part: 'original' | 'thumb') => `w/${ws}/assets/${assetId}/${part}`;

function insertAsset(c: Ctx, assetId: string, itemId: string, version: number, d: Declared, t: string) {
  return c.env.DB.prepare(
    `INSERT INTO assets (workspace_id, id, item_id, version, content_type, bytes, digest, width, height, original_key,
       thumb_type, thumb_bytes, thumb_digest, thumb_key, author_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(c.ws, assetId, itemId, version, d.contentType, d.bytes, d.digest, d.width, d.height, objectKey(c.ws, assetId, 'original'),
    d.thumbType, d.thumbBytes, d.thumbDigest, objectKey(c.ws, assetId, 'thumb'), c.userId, t, t);
}

const uploadPaths = (assetId: string) => ({ original: `/assets/${assetId}/original`, thumb: `/assets/${assetId}/thumb` });

/** Creates an artwork item with its first (pending) version. Optionally pins it or makes it the cover. */
on('POST', '/artwork', (c) => write(c, 'artwork.create', async () => {
  const db = c.env.DB;
  const itemId = id(c.body, 'id')!;
  const assetId = id(c.body, 'assetId')!;
  const projectId = id(c.body, 'projectId', false) ?? null;
  if (projectId) await projectOrThrow(db, c.ws, projectId);
  const title = str(c.body, 'title', { max: 500, required: true })!;
  const caption = str(c.body, 'caption', { max: 5000, allowEmpty: true }) ?? '';
  const label = oneOf(c.body, 'label', ARTWORK_LABELS) ?? 'concept';
  const tags = tagList(c.body) ?? [];
  const d = declared(c.body);
  const pinId = id(c.body, 'pinId', false);
  const cover = c.body.cover === true;
  const logo = c.body.logo === true;
  const artRole = oneOf(c.body, 'artRole', ART_ROLES) ?? null;
  if ((pinId || cover || logo || artRole) && !projectId) throw badRequest('Choose a project to pin artwork or use it as a cover or logo.');
  const t = now();
  const item: Item = {
    id: itemId, projectId, kind: 'artwork', title, body: caption, approval: label, decidedBy: null, artRole, tags, link: null, asset: null,
    createdAt: t, updatedAt: t, revision: 1,
  };
  const asset: AssetInfo = {
    id: assetId, itemId, version: 1, status: 'pending', contentType: d.contentType, bytes: d.bytes,
    width: d.width, height: d.height, createdAt: t,
  };
  const statements = [
    db.prepare(
      "INSERT INTO items (workspace_id, id, project_id, kind, title, body, approval_state, art_role, created_at, updated_at) VALUES (?, ?, ?, 'artwork', ?, ?, ?, ?, ?, ?)",
    ).bind(c.ws, itemId, projectId, title, caption, label, artRole, t, t),
    insertAsset(c, assetId, itemId, 1, d, t),
    ...tagStatements(db, c.ws, itemId, tags, t, null),
  ];
  if (pinId) {
    statements.push(db.prepare(
      `INSERT INTO pins (workspace_id, id, project_id, item_id, position, created_at, updated_at)
       SELECT ?, ?, ?, ?, COALESCE(MAX(position), 0) + 1, ?, ? FROM pins WHERE workspace_id = ? AND project_id = ? AND deleted_at IS NULL`,
    ).bind(c.ws, pinId, projectId, itemId, t, t, c.ws, projectId));
  }
  if (cover) {
    statements.push(db.prepare(
      'UPDATE projects SET cover_item_id = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?',
    ).bind(itemId, t, c.ws, projectId));
  }
  if (logo) {
    statements.push(db.prepare(
      'UPDATE projects SET logo_item_id = ?, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?',
    ).bind(itemId, t, c.ws, projectId));
  }
  return { statements, status: 201, body: { item, asset, upload: uploadPaths(assetId) } };
}));

/** Replaces artwork with a new version. Earlier versions stay and can be restored. */
on('POST', '/items/:id/versions', (c) => write(c, 'artwork.version', async () => {
  const item = await itemOrThrow(c.env.DB, c.ws, c.params[0]!);
  if (item.kind !== 'artwork') throw badRequest('Only artwork has versions.');
  const assetId = id(c.body, 'assetId')!;
  const d = declared(c.body);
  const max = await c.env.DB.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM assets WHERE workspace_id = ? AND item_id = ?')
    .bind(c.ws, item.id).first<{ v: number }>();
  const version = (max?.v ?? 0) + 1;
  const t = now();
  const asset: AssetInfo = {
    id: assetId, itemId: item.id, version, status: 'pending', contentType: d.contentType, bytes: d.bytes,
    width: d.width, height: d.height, createdAt: t,
  };
  return { statements: [insertAsset(c, assetId, item.id, version, d, t)], status: 201, body: { asset, upload: uploadPaths(assetId) } };
}));

on('GET', '/items/:id/versions', async (c) => {
  const item = await itemOrThrow(c.env.DB, c.ws, c.params[0]!);
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM assets WHERE workspace_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY version DESC',
  ).bind(c.ws, item.id).all<Row>();
  return json(results.map((r) => toAsset(r)));
});

/** Shows an earlier ready version again. Nothing is deleted; the item records a new revision. */
on('POST', '/items/:id/show-version', (c) => write(c, 'artwork.show_version', async () => {
  const db = c.env.DB;
  const item = await itemOrThrow(db, c.ws, c.params[0]!);
  const rev = revision(c.body);
  if (rev !== item.revision) throw new HttpError(409, 'conflict', 'This artwork changed elsewhere.', item);
  const assetId = id(c.body, 'assetId')!;
  const a = await db.prepare("SELECT * FROM assets WHERE workspace_id = ? AND id = ? AND item_id = ? AND status = 'ready' AND deleted_at IS NULL")
    .bind(c.ws, assetId, item.id).first<Row>();
  if (!a) throw notFound();
  const t = now();
  const next: Item = { ...item, asset: toAsset(a), updatedAt: t, revision: rev + 1 };
  return {
    statements: [db.prepare(
      'UPDATE items SET asset_id = ?, updated_at = ?, revision = ? WHERE workspace_id = ? AND id = ? AND revision = ?',
    ).bind(assetId, t, rev + 1, c.ws, item.id, rev)],
    status: 200, body: next,
    guard: { index: 0, onStale: async () => new HttpError(409, 'conflict', 'This artwork changed elsewhere.', await itemOrThrow(db, c.ws, item.id)) },
  };
}));

// ---------- bytes ----------

function sniff(bytes: Uint8Array): string | null {
  const b = (i: number) => bytes[i] ?? -1;
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38) return 'image/gif';
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return 'image/webp';
  return null;
}

async function upload(c: Ctx, part: 'original' | 'thumb'): Promise<Response> {
  const db = c.env.DB;
  const assetId = c.params[0]!;
  const a = await db.prepare('SELECT * FROM assets WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL').bind(c.ws, assetId).first<Row>();
  if (!a) throw notFound();
  const expect = part === 'original'
    ? { type: String(a.content_type), bytes: Number(a.bytes), digest: String(a.digest), key: String(a.original_key), done: a.original_ok === 1 }
    : { type: String(a.thumb_type), bytes: Number(a.thumb_bytes), digest: String(a.thumb_digest), key: String(a.thumb_key), done: a.thumb_ok === 1 };
  const limit = part === 'original' ? MAX_ORIGINAL_BYTES : MAX_THUMB_BYTES;
  const declaredLength = Number(c.request.headers.get('content-length') ?? 0);
  if (declaredLength > limit) throw new HttpError(413, 'too_large', 'This image is too large.');
  const bytes = new Uint8Array(await c.request.arrayBuffer());
  if (bytes.byteLength > limit) throw new HttpError(413, 'too_large', 'This image is too large.');
  if (bytes.byteLength !== expect.bytes) throw badRequest('The upload size does not match.');
  if (sniff(bytes) !== expect.type) throw badRequest('The file is not the declared image type.');
  if ((await sha256Bytes(bytes)) !== expect.digest) throw badRequest('The upload was damaged in transit. Try again.');

  if (!expect.done) {
    // Objects are written once under a key unique to this asset version; never overwritten.
    const existing = await c.env.MEDIA.head(expect.key);
    if (!existing) {
      await c.env.MEDIA.put(expect.key, bytes, {
        httpMetadata: { contentType: expect.type },
        sha256: expect.digest,
        customMetadata: { workspace: c.ws, asset: assetId },
      });
    }
    const t = now();
    await db.batch([
      db.prepare(`UPDATE assets SET ${part === 'original' ? 'original_ok' : 'thumb_ok'} = 1, updated_at = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?`)
        .bind(t, c.ws, assetId),
      db.prepare("UPDATE assets SET status = 'ready' WHERE workspace_id = ? AND id = ? AND original_ok = 1 AND thumb_ok = 1")
        .bind(c.ws, assetId),
      // Show the newest ready version on its artwork item.
      db.prepare(
        `UPDATE items SET asset_id = ?, updated_at = ?, revision = revision + 1
         WHERE workspace_id = ? AND id = ?
           AND EXISTS (SELECT 1 FROM assets WHERE workspace_id = ? AND id = ? AND status = 'ready')
           AND (asset_id IS NULL OR (SELECT version FROM assets WHERE workspace_id = ? AND id = items.asset_id) < ?)`,
      ).bind(assetId, t, c.ws, String(a.item_id), c.ws, assetId, c.ws, Number(a.version)),
    ]);
  }
  const fresh = await db.prepare('SELECT * FROM assets WHERE workspace_id = ? AND id = ?').bind(c.ws, assetId).first<Row>();
  return json(toAsset(fresh!));
}

on('PUT', '/assets/:id/original', (c) => upload(c, 'original'), { raw: true });
on('PUT', '/assets/:id/thumb', (c) => upload(c, 'thumb'), { raw: true });

async function serve(c: Ctx, part: 'original' | 'thumb'): Promise<Response> {
  const a = await c.env.DB.prepare("SELECT * FROM assets WHERE workspace_id = ? AND id = ? AND status = 'ready' AND deleted_at IS NULL")
    .bind(c.ws, c.params[0]!).first<Row>();
  if (!a) throw notFound();
  const obj = await c.env.MEDIA.get(String(part === 'original' ? a.original_key : a.thumb_key));
  if (!obj) throw notFound();
  return new Response(obj.body, {
    headers: {
      'content-type': String(part === 'original' ? a.content_type : a.thumb_type),
      'content-length': String(obj.size),
      // Versions are immutable, so the browser may keep them; private keeps shared caches out.
      'cache-control': 'private, max-age=31536000, immutable',
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}

on('GET', '/assets/:id/original', (c) => serve(c, 'original'));
on('GET', '/assets/:id/thumb', (c) => serve(c, 'thumb'));
