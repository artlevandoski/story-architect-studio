// The self-hosted edition's artwork storage: plain files in a folder, offering
// the part of the R2 interface the server code uses.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

export class FileStore {
  private root: string;
  constructor(root: string) { this.root = resolve(root); }

  get binding(): R2Bucket { return this as unknown as R2Bucket; }

  /** Keys are made by the server from record IDs; anything that could leave the folder is refused all the same. */
  private path(key: string): string {
    const parts = key.split('/');
    if (!parts.every((p) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(p))) throw new Error('Unsafe file key.');
    const full = join(this.root, ...parts);
    if (!full.startsWith(this.root + sep)) throw new Error('Unsafe file key.');
    return full;
  }

  async head(key: string): Promise<{ key: string; size: number } | null> {
    try { return { key, size: (await stat(this.path(key))).size }; } catch (e) { if (missing(e)) return null; throw e; }
  }

  async get(key: string): Promise<{ key: string; size: number; body: Uint8Array } | null> {
    try {
      const body = await readFile(this.path(key));
      return { key, size: body.byteLength, body };
    } catch (e) { if (missing(e)) return null; throw e; }
  }

  /** Written to a temporary name, flushed to disk, then renamed: a file is whole or not there. */
  async put(key: string, data: Uint8Array, opts: { sha256?: string } = {}): Promise<void> {
    if (opts.sha256 && createHash('sha256').update(data).digest('hex') !== opts.sha256) throw new Error('Checksum mismatch.');
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${randomUUID()}.part`;
    try {
      const f = await open(temp, 'wx');
      try { await f.writeFile(data); await f.sync(); } finally { await f.close(); }
      await rename(temp, path);
    } catch (e) {
      await rm(temp, { force: true });
      throw e;
    }
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) await rm(this.path(k), { force: true });
  }
}
