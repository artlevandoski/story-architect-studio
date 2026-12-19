// The profile picture: shown in the circle by the person's name, set in Settings.
import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from './api';
import { useStudio } from './data';
import { checkImageFile } from './media';

const SIZE = 256;
const MAX_BYTES = 256 * 1024;
const PATH = '/api/me/avatar';

const urls = new Map<string, Promise<string>>();

/** The picture for this session, or null while loading, when there is none, or when it cannot be read. */
function useAvatarUrl(): string | null {
  const { session } = useStudio();
  const v = session.user.avatarVersion ?? null;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!v) return;
    const key = `${session.user.id}/${v}`;
    let p = urls.get(key);
    if (!p) {
      p = api.getBlob(`${PATH}?v=${encodeURIComponent(v)}`).then((b) => URL.createObjectURL(b));
      urls.set(key, p);
      p.catch(() => urls.delete(key));
    }
    let live = true;
    p.then((u) => live && setUrl(u), () => undefined);
    return () => { live = false; };
  }, [session.user.id, v]);
  return url;
}

/** The round picture, or the name's last character when there is no picture. Decorative: the name is always shown beside it. */
export function Avatar({ large = false }: { large?: boolean }) {
  const { session } = useStudio();
  const url = useAvatarUrl();
  return (
    <span className={'avatar' + (large ? ' large' : '') + (url ? ' has-picture' : '')} aria-hidden="true">
      {url ? <img src={url} alt="" /> : session.identity === 'local-test' ? session.user.displayName.slice(-1) : session.user.displayName.slice(0, 1).toUpperCase()}
    </span>
  );
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** Crops the middle square, scales it to 256 pixels and encodes it small: WebP, else JPEG. */
export async function makeAvatar(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('This image could not be read. Try a PNG or JPEG.');
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(SIZE, side);
  const canvas = document.createElement('canvas');
  canvas.width = out;
  canvas.height = out;
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
  bitmap.close();
  let blob = await canvasBlob(canvas, 'image/webp', 0.85);
  if (!blob || blob.type !== 'image/webp') blob = await canvasBlob(canvas, 'image/jpeg', 0.88);
  if (!blob) throw new Error('The picture could not be prepared.');
  if (blob.size > MAX_BYTES) throw new Error('The picture is still too large after shrinking. Try another image.');
  return blob;
}

const errorText = (e: unknown) => (e instanceof ApiFailure || e instanceof Error ? e.message : 'The picture could not be saved.');

export function ProfilePictureSettings() {
  const { session, refreshSession, toast } = useStudio();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const has = !!session.user.avatarVersion;

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setProblem('');
    const bad = checkImageFile(file);
    if (bad) { setProblem(bad); return; }
    setBusy(true);
    try {
      await api.putBytes(PATH, await makeAvatar(file));
      await refreshSession();
      toast('Profile picture saved');
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async () => {
    setProblem('');
    setBusy(true);
    try {
      await api.removeAvatar();
      await refreshSession();
      toast('Profile picture removed');
      // The Remove button is gone now; keep keyboard focus in this section.
      setTimeout(() => input.current?.focus(), 0);
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack" aria-labelledby="profile-picture-h">
      <h2 id="profile-picture-h">Profile picture</h2>
      <div className="profile-picture">
        <Avatar large />
        <div className="stack">
          <p className="muted small">Shown in the circle by your name. The middle of the image is cropped to a square. PNG, JPEG, WebP or GIF.</p>
          <div className="row-wrap">
            <label className="btn file-btn" aria-disabled={busy}>
              {has ? 'Change picture' : 'Choose picture'}
              <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy}
                onChange={(e) => void choose(e.target.files?.[0])} />
            </label>
            {has && <button type="button" className="btn" onClick={() => void remove()} disabled={busy}>Remove</button>}
          </div>
          {busy && <p className="muted small" role="status">Saving…</p>}
          {problem && <p className="save-error" role="alert">{problem}</p>}
        </div>
      </div>
    </section>
  );
}
