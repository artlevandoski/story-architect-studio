import { sha256Hex } from '../../shared/sha256';
import { useEffect, useState } from 'react';
import { api, ApiFailure } from './api';
import { useStudio } from './data';
import { newId } from '../../shared/ids';
import { IMAGE_TYPES, MAX_ORIGINAL_BYTES, MAX_THUMB_BYTES, type ArtRole, type Item } from '../../shared/types';

// Artwork on the device: validate, measure, make a thumbnail, hash, then upload
// through the authorized API. Originals are never altered.

const THUMB_MAX = 800;

export interface PreparedImage {
  original: Blob; contentType: string; bytes: number; digest: string; width: number | null; height: number | null;
  thumb: Blob; thumbType: string; thumbBytes: number; thumbDigest: string;
}

export function checkImageFile(file: File): string | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return 'Choose a PNG, JPEG, WebP or GIF image.';
  if (file.size > MAX_ORIGINAL_BYTES) return 'Images can be up to 20 MB.';
  if (file.size === 0) return 'This file is empty.';
  return null;
}

export async function digestOf(blob: Blob): Promise<string> {
  return sha256Hex(new Uint8Array(await blob.arrayBuffer()));
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareImage(original: Blob): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(original).catch(() => null);
  if (!bitmap) throw new Error('This image could not be read. Try a PNG or JPEG.');
  const scale = Math.min(1, THUMB_MAX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // WebP where the browser can encode it. Elsewhere (Safari) a format that may
  // carry transparency, such as a logo, becomes PNG when that stays within the
  // thumbnail limit; everything else becomes JPEG.
  let thumb = await canvasBlob(canvas, 'image/webp', 0.82);
  if (!thumb || thumb.type !== 'image/webp') {
    thumb = null;
    if (original.type !== 'image/jpeg') {
      const png = await canvasBlob(canvas, 'image/png');
      if (png && png.type === 'image/png' && png.size <= MAX_THUMB_BYTES) thumb = png;
    }
    thumb ??= await canvasBlob(canvas, 'image/jpeg', 0.85);
  }
  if (!thumb) throw new Error('A preview could not be made for this image.');
  const result: PreparedImage = {
    original, contentType: original.type, bytes: original.size, digest: await digestOf(original),
    width: bitmap.width, height: bitmap.height,
    thumb, thumbType: thumb.type, thumbBytes: thumb.size, thumbDigest: await digestOf(thumb),
  };
  bitmap.close();
  return result;
}

const declaration = (p: PreparedImage) => ({
  contentType: p.contentType, bytes: p.bytes, digest: p.digest, width: p.width, height: p.height,
  thumbType: p.thumbType, thumbBytes: p.thumbBytes, thumbDigest: p.thumbDigest,
});

type Upload = { original: string; thumb: string };

export interface NewArtwork {
  id?: string; projectId: string | null; title: string; caption?: string; label?: 'concept' | 'approved';
  tags?: string[]; pin?: boolean; cover?: boolean; logo?: boolean;
  /** Uploaded as the logo or cover itself: kept out of the Artwork tab. */
  role?: ArtRole;
}

/**
 * A resumable upload. The record is created once (same body and idempotency key
 * on every retry), then the original and thumbnail are sent. Calling run() again
 * after a failure continues where it stopped.
 */
export class ArtworkUpload {
  private created: { item?: Item; upload: Upload } | null = null;
  private sent = { original: false, thumb: false };
  private readonly key = newId();
  readonly itemId: string;
  private readonly createPath: string;
  private readonly body: Record<string, unknown>;

  constructor(private ws: string, private prepared: PreparedImage, target: { art: NewArtwork } | { replaceItemId: string }) {
    if ('art' in target) {
      const art = target.art;
      this.itemId = art.id ?? newId();
      this.createPath = `/api/w/${ws}/artwork`;
      this.body = {
        id: this.itemId, assetId: newId(), projectId: art.projectId, title: art.title, caption: art.caption ?? '',
        label: art.label ?? 'concept', tags: art.tags ?? [], pinId: art.pin ? newId() : undefined, cover: art.cover === true,
        logo: art.logo === true, artRole: art.role,
        ...declaration(prepared),
      };
    } else {
      this.itemId = target.replaceItemId;
      this.createPath = `/api/w/${ws}/items/${target.replaceItemId}/versions`;
      this.body = { assetId: newId(), ...declaration(prepared) };
    }
  }

  async run(): Promise<void> {
    if (!this.created) this.created = await api.write<{ item?: Item; upload: Upload }>('POST', this.createPath, this.body, this.key);
    if (!this.sent.original) {
      await api.putBytes(`/api/w/${this.ws}${this.created.upload.original}`, this.prepared.original);
      this.sent.original = true;
    }
    if (!this.sent.thumb) {
      await api.putBytes(`/api/w/${this.ws}${this.created.upload.thumb}`, this.prepared.thumb);
      this.sent.thumb = true;
    }
  }
}

// ---------- display ----------

const urlCache = new Map<string, Promise<string>>();

/** Object URL for a private asset. Versions are immutable, so one fetch per version per session. */
export function useAssetUrl(assetId: string | null | undefined, part: 'thumb' | 'original' = 'thumb') {
  const { ws } = useStudio();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setUrl(null);
    setFailed(false);
    if (!assetId) return;
    const key = `${ws}/${assetId}/${part}`;
    let p = urlCache.get(key);
    if (!p) {
      p = api.getBlob(`/api/w/${ws}/assets/${assetId}/${part}`).then((b) => URL.createObjectURL(b));
      urlCache.set(key, p);
      p.catch(() => urlCache.delete(key));
    }
    let live = true;
    p.then((u) => live && setUrl(u), () => live && setFailed(true));
    return () => { live = false; };
  }, [ws, assetId, part]);
  return { url, failed };
}

export function AssetImage({ assetId, alt, part = 'thumb', className = '' }: { assetId: string | null | undefined; alt: string; part?: 'thumb' | 'original'; className?: string }) {
  const { url, failed } = useAssetUrl(assetId, part);
  if (!assetId) return <div className={'asset-img missing ' + className}><span className="small muted">Upload not finished</span></div>;
  if (failed) return <div className={'asset-img missing ' + className}><span className="small muted">Image unavailable</span></div>;
  if (!url) return <div className={'asset-img loading ' + className} aria-busy="true" />;
  return <img src={url} alt={alt} className={'asset-img ' + className} loading="lazy" decoding="async" />;
}

/** Saves a file from the browser under the given name. */
export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export const uploadErrorText = (e: unknown) =>
  e instanceof ApiFailure ? e.message : e instanceof Error ? e.message : 'The upload failed.';
