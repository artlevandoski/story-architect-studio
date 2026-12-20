// Automatic backups to a second folder the owner mounts (BACKUP_DIR, /backup in
// the image). Each studio writes only inside its own folder there:
//
//   story-architect-studio-<id>/
//     studio-backups.json            marks the folder, so an empty mount point is noticed
//     artwork/ab/ab12…               each artwork file once, named by its SHA-256
//     backups/2027-01-05T08-17-00Z/  studio.sqlite, sign-in.sqlite, backup.json
//
// A backup is written under a temporary name and only gets its real one after
// every check has passed. Old automatic ones are removed only after that; manual
// ones stay until the owner deletes them.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { access, constants, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { BackupEntry, BackupReport, BackupSummary } from '../../shared/types';
import { HttpError, notFound } from '../../worker/src/http';
import { RELEASE } from '../../worker/src/monitor';
import type { OwnerSignIn } from './auth';
import type { Database } from './database';
import { zipSize, zipStream, type ZipFile } from './zip';

export const FORMAT = 'story-architect-studio-self-hosted-backup';
export const FORMAT_VERSION = 1;
const KEEP_DAYS = 7;
const KEEP_WEEKS = 4;
const DAY = 86400_000;
const PROBE_MS = 3000;
const MARKER = 'studio-backups.json';
export const STATE_FILE = 'backups.json';
const FOLDER_RE = /^story-architect-studio-[0-9a-f-]{36}$/;
const NAME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
export const DATABASES = ['studio.sqlite', 'sign-in.sqlite'] as const;

export interface Artwork { key: string; digest: string; bytes: number }
export interface Manifest {
  format: string; version: number; studio: string; createdAt: string; trigger: 'schedule' | 'manual'; release: string;
  files: Record<string, { sha256: string; bytes: number }>;
  artwork: Artwork[];
  /** Artwork that was already missing or damaged in the studio itself. */
  missing: string[];
  counts: { projects: number; items: number };
}

/** Kept in the data folder, not the database: a restore or an import must not change what is known about backups. */
export interface State {
  id: string;
  /** True once a folder has been marked: from then on an unmarked one is refused. */
  started: boolean;
  last: BackupSummary | null;
  lastError: { at: string; message: string } | null;
  artworkCheckedAt: string | null;
}
export const newState = (): State => ({ id: randomUUID(), started: false, last: null, lastError: null, artworkCheckedAt: null });

export function readState(data: string): State | null {
  try {
    const s = JSON.parse(readFileSync(join(data, STATE_FILE), 'utf8'));
    return typeof s.id === 'string' && FOLDER_RE.test(`story-architect-studio-${s.id}`) ? { ...newState(), ...s } : null;
  } catch { return null; }
}
export function writeState(folder: string, s: State) {
  const path = join(folder, STATE_FILE);
  writeFileSync(`${path}.part`, JSON.stringify(s, null, 2), { flush: true });
  renameSync(`${path}.part`, path);
}

/** An expected problem, worded for the owner. */
class BackupProblem extends Error {}
class Stopped extends Error {}
class Changed extends Error {}

function explain(e: unknown): string {
  if (e instanceof BackupProblem) return e.message;
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'The disk is full.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'The studio is not allowed to write to the backup folder.';
  return `The backup could not be finished (${code ?? (e instanceof Error ? e.name : 'unknown error')}).`;
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
export const artworkPath = (root: string, digest: string) => {
  if (!DIGEST_RE.test(digest)) throw new Error('Unsafe artwork checksum.');
  return join(root, 'artwork', digest.slice(0, 2), digest);
};

export async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const part of createReadStream(path)) h.update(part as Buffer);
  return h.digest('hex');
}

/** Copies a file, flushes it and reads it back. Returns the checksum of what was read from the source. */
export async function copyChecked(from: string, to: string): Promise<string> {
  await mkdir(dirname(to), { recursive: true });
  const h = createHash('sha256');
  const tap = new Transform({ transform(part, _e, done) { h.update(part); done(null, part); } });
  await pipeline(createReadStream(from), tap, createWriteStream(to, { flush: true }));
  const read = h.digest('hex');
  if (await hashFile(to) !== read) throw new BackupProblem('A file read back from the disk was not the same as the one written. The disk may be failing.');
  return read;
}

/** Throws unless the file is a whole SQLite database with no broken references. */
export function checkDatabase<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA integrity_check').all();
    if (result.length !== 1 || result[0]!.integrity_check !== 'ok') throw new BackupProblem('The copy of the database did not pass its check.');
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new BackupProblem('The copy of the database has broken references.');
    return read(db);
  } finally { db.close(); }
}

export function artworkIn(db: DatabaseSync): Artwork[] {
  return db.prepare(`SELECT original_key AS key, digest, bytes FROM assets WHERE status = 'ready'
    UNION ALL SELECT thumb_key, thumb_digest, thumb_bytes FROM assets WHERE status = 'ready' ORDER BY 1`)
    .all().map((r) => ({ key: String(r.key), digest: String(r.digest), bytes: Number(r.bytes) }));
}

export async function readManifest(folder: string): Promise<Manifest> {
  const m = JSON.parse(await readFile(join(folder, 'backup.json'), 'utf8')) as Manifest;
  if (m.format !== FORMAT) throw new Error('This is not a studio backup.');
  if (m.version > FORMAT_VERSION) throw new Error('This backup was made by a newer version of the studio. Use that version or newer.');
  if (!Array.isArray(m.artwork) || DATABASES.some((f) => !m.files?.[f])) throw new Error('The backup\'s list of contents is incomplete.');
  return m;
}

/** Names of the finished backups in one studio's folder, newest first. */
async function names(root: string): Promise<string[]> {
  try { return (await readdir(join(root, 'backups'))).filter((n) => NAME_RE.test(n)).sort().reverse(); }
  catch (e) { if (isMissing(e)) return []; throw e; }
}

/** Every backup of every studio in the mounted folder, newest first. */
export async function listBackups(folder: string): Promise<{ root: string; studio: string; name: string }[]> {
  const out = [];
  for (const f of (await readdir(folder)).filter((x) => FOLDER_RE.test(x))) {
    for (const name of await names(join(folder, f))) out.push({ root: join(folder, f), studio: f.slice('story-architect-studio-'.length), name });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

const timeOf = (name: string) => new Date(name.replace(/T(\d\d)-(\d\d)-(\d\d)Z$/, 'T$1:$2:$3Z'));
const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const weekOf = (d: Date) => { const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (d.getDay() + 6) % 7); return dayOf(m); };

/**
 * Which automatic backups to keep: all from the last day (23 hours, so nightly ones do
 * not pile up), so a backup of a fresh mistake never replaces the good one from
 * that morning; the newest of each of the last seven days that have
 * one, and the newest of each of the four weeks before the current one. Days
 * and weeks follow the server's time zone; weeks start on Monday.
 */
export function toKeep(all: string[]): Set<string> {
  const sorted = [...all].sort().reverse();
  const days = new Map<string, string>(), weeks = new Map<string, string>();
  for (const n of sorted) {
    const d = timeOf(n);
    if (!days.has(dayOf(d))) days.set(dayOf(d), n);
    if (!weeks.has(weekOf(d))) weeks.set(weekOf(d), n);
  }
  const recent = sorted.filter((n) => timeOf(sorted[0]!).getTime() - timeOf(n).getTime() < 23 * 3600_000);
  return new Set([...recent, ...[...days.values()].slice(0, KEEP_DAYS), ...[...weeks.values()].slice(1, 1 + KEEP_WEEKS)]);
}

const sizeOf = (m: Manifest) => Object.values(m.files).reduce((n, x) => n + x.bytes, 0)
  + [...new Map(m.artwork.map((a) => [a.digest, a.bytes])).values()].reduce((n, x) => n + x, 0);
const summaryOf = (m: Manifest): BackupSummary =>
  ({ at: m.createdAt, trigger: m.trigger, bytes: sizeOf(m), artwork: m.artwork.length - m.missing.length, missingArtwork: m.missing.length });

export class Backups {
  private state: State;
  private running: Promise<void> | null = null;
  private removing: Promise<void> | null = null;
  private stopping = false;
  /** Backups being downloaded, and by how many. Their files stay until that ends. */
  private downloads = new Map<string, number>();
  private probing: Promise<'ready' | 'missing' | 'unmarked'> | null = null;
  private folder: string | null;

  constructor(private o: { data: string; folder?: string; db: Database; signIn: OwnerSignIn; now?: () => Date }) {
    this.state = readState(o.data) ?? newState();
    this.folder = o.folder ? resolve(o.folder) : null;
  }

  private get now() { return this.o.now?.() ?? new Date(); }
  private get root() { return join(this.folder!, `story-architect-studio-${this.state.id}`); }

  private async look(): Promise<'ready' | 'missing' | 'unmarked'> {
    try { if (!(await stat(this.folder!)).isDirectory()) return 'missing'; } catch { return 'missing'; }
    try { await stat(join(this.root, MARKER)); return 'ready'; } catch { return 'unmarked'; }
  }

  /** A disconnected network share can leave file calls hanging, so nobody waits long, and only one look runs at a time. */
  private probe() {
    this.probing ??= this.look().finally(() => { this.probing = null; });
    let timer: NodeJS.Timeout;
    const late = new Promise<'missing'>((ok) => { timer = setTimeout(() => ok('missing'), PROBE_MS); });
    return Promise.race([this.probing, late]).finally(() => clearTimeout(timer));
  }

  async report(): Promise<BackupReport> {
    const found = this.folder ? await this.probe() : 'missing';
    const state = this.state.started ? found : found === 'missing' ? 'off' : 'ready';
    return { state, running: !!this.running, last: this.state.last, lastError: this.state.lastError };
  }

  /** True when a backup should be made at the start: the server may be off at night. */
  async due(): Promise<boolean> {
    if (this.o.signIn.needsSetup || (await this.report()).state === 'off') return false;
    return !this.state.last || this.now.getTime() - Date.parse(this.state.last.at) > DAY;
  }

  /**
   * Starts a backup unless one is running. Resolves when it has ended, well or
   * not; the outcome is in report(). "useFolder" is the owner saying that an
   * unmarked folder is the right one.
   */
  run(trigger: 'schedule' | 'manual', useFolder = false): Promise<void> {
    if (this.stopping) return Promise.resolve();
    this.running ??= this.attempt(trigger, useFolder).finally(() => { this.running = null; });
    return this.running;
  }

  async stop() {
    this.stopping = true;
    await this.running;
    await this.removing?.catch(() => undefined);
  }

  private async available() {
    if ((await this.report()).state !== 'ready' || !this.state.started) throw new HttpError(409, 'no_backup_folder', 'The backup folder is not available.');
  }

  /** Every finished backup of this studio, newest first. */
  async list(): Promise<BackupEntry[]> {
    if (!this.state.started || (await this.report()).state !== 'ready') return [];
    const out: BackupEntry[] = [];
    for (const name of await names(this.root)) {
      try {
        const m = await readManifest(join(this.root, 'backups', name));
        out.push({ name, ...summaryOf(m), ...m.counts, damaged: false });
      } catch {
        if (existsSync(join(this.root, 'backups', name))) out.push({ name, at: timeOf(name).toISOString(), trigger: 'schedule', bytes: 0, artwork: 0, missingArtwork: 0, projects: 0, items: 0, damaged: true });
      }
    }
    return out;
  }

  /**
   * One backup as a ZIP. It holds the same folders as the backup disk, so one
   * unpacked into any backup folder can be restored from there.
   */
  async download(name: string): Promise<Response> {
    await this.available();
    const dir = join(this.root, 'backups', name);
    if (!NAME_RE.test(name) || !existsSync(dir)) throw notFound();
    const damaged = () => new HttpError(409, 'damaged_backup', 'This backup is damaged and cannot be downloaded.');
    const m = await readManifest(dir).catch(() => { throw damaged(); });
    const top = `story-architect-studio-${this.state.id}`;
    const inBackup = `${top}/backups/${name}`;
    const missing = new Set(m.missing);
    const artwork = new Map(m.artwork.filter((a) => !missing.has(a.key)).map((a) => [a.digest, a.bytes]));
    const about = [[join(this.root, MARKER), `${top}/${MARKER}`], [join(dir, 'backup.json'), `${inBackup}/backup.json`]] as const;
    const files: ZipFile[] = [];
    for (const [from, path] of about) { const b = await readFile(from); files.push({ path, bytes: b.length, from: b }); }
    for (const f of DATABASES) files.push({ path: `${inBackup}/${f}`, from: join(dir, f), ...m.files[f]! });
    for (const [digest, bytes] of artwork) files.push({ path: `${top}/artwork/${digest.slice(0, 2)}/${digest}`, from: artworkPath(this.root, digest), bytes, sha256: digest });
    // Found out now, while the answer can still say so, rather than half way through.
    for (const f of files) if (typeof f.from === 'string' && (await stat(f.from).catch(() => null))?.size !== f.bytes) throw damaged();
    return new Response(Readable.toWeb(Readable.from(this.send(name, files, new Date(m.createdAt)), { objectMode: false })) as unknown as ReadableStream, {
      headers: {
        'content-type': 'application/zip', 'content-length': String(zipSize(files)), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename="story-architect-studio-backup-${name}.zip"`,
      },
    });
  }

  private async *send(name: string, files: ZipFile[], at: Date) {
    this.downloads.set(name, (this.downloads.get(name) ?? 0) + 1);
    try { yield* zipStream(files, at); } finally {
      const left = this.downloads.get(name)! - 1;
      if (left) this.downloads.set(name, left); else this.downloads.delete(name);
    }
  }

  /** Deletes one backup, then the artwork only it needed. */
  async remove(name: string): Promise<void> {
    await this.available();
    if (!NAME_RE.test(name) || !existsSync(join(this.root, 'backups', name))) throw notFound();
    if (this.running || this.removing) throw new HttpError(409, 'busy', 'The studio is busy with its backups. Try again in a moment.');
    if (this.downloads.has(name)) throw new HttpError(409, 'busy', 'This backup is being downloaded. Try again when that has finished.');
    this.removing = (async () => {
      try { await this.drop(name); } catch (e) { throw new HttpError(500, 'not_deleted', `The backup could not be deleted. ${explain(e)}`); }
      const newest = (await this.list()).find((b) => !b.damaged);
      this.save({ last: newest ? { at: newest.at, trigger: newest.trigger, bytes: newest.bytes, artwork: newest.artwork, missingArtwork: newest.missingArtwork } : null });
      // The backup itself is gone. Artwork left behind is cleared by the next nightly run.
      await this.clearArtwork().catch((e) => { if (!(e instanceof Stopped)) console.error('backup_tidy_failed', (e as NodeJS.ErrnoException).code ?? 'unknown'); });
    })().finally(() => { this.removing = null; });
    return this.removing;
  }

  private save(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    writeState(this.o.data, this.state);
  }

  private async attempt(trigger: 'schedule' | 'manual', useFolder: boolean) {
    const work = join(this.o.data, 'backup-work');
    try {
      await this.removing?.catch(() => undefined);
      const { state } = await this.report();
      // Nobody has set the studio up yet, or no folder was ever given to it.
      if (state === 'off' || this.o.signIn.needsSetup) return;
      await this.openFolder(state, useFolder);
      await rm(work, { recursive: true, force: true });
      await mkdir(work, { recursive: true });
      for (let tries = 1; ; tries++) {
        try { await this.make(trigger, work, tries >= 3); break; } catch (e) { if (!(e instanceof Changed)) throw e; }
      }
    } catch (e) {
      if (e instanceof Stopped) return;
      const message = explain(e);
      console.error('backup_failed', message);
      try { this.save({ lastError: { at: this.now.toISOString(), message } }); } catch { this.state.lastError = { at: this.now.toISOString(), message }; }
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async openFolder(state: BackupReport['state'], useFolder: boolean) {
    const inside = (a: string, b: string) => { const r = relative(a, b); return !r.startsWith('..') && !isAbsolute(r); };
    const data = resolve(this.o.data);
    if (!this.folder || state === 'missing') throw new BackupProblem('The backup folder is missing.');
    if (inside(data, this.folder!) || inside(this.folder!, data)) throw new BackupProblem('The backup folder and the data folder must be separate.');
    if (state === 'unmarked' && !useFolder) throw new BackupProblem('The backup folder is not the one used before.');
    await access(this.folder!, constants.W_OK);
    if (await this.look() === 'unmarked') {
      await mkdir(join(this.root, 'backups'), { recursive: true });
      const f = await open(join(this.root, MARKER), 'w');
      try {
        await f.writeFile(JSON.stringify({ format: FORMAT, studio: this.state.id, note: 'Story Architect Studio backups. Do not change or remove single files here.' }, null, 2));
        await f.sync();
      } finally { await f.close(); }
      this.save({ started: true, artworkCheckedAt: null });
    } else if (!this.state.started) this.save({ started: true });
  }

  private step() { if (this.stopping) throw new Stopped(); }

  private async make(trigger: 'schedule' | 'manual', work: string, lastTry: boolean) {
    const at = new Date(Math.floor(this.now.getTime() / 1000) * 1000);
    const dir = join(this.root, 'backups');
    await mkdir(dir, { recursive: true });
    // Left by a run that was cut off.
    for (const f of await readdir(dir)) if (/\.(part|old)$/.test(f)) await rm(join(dir, f), { recursive: true, force: true });
    const nameOf = () => at.toISOString().slice(0, 19).replaceAll(':', '-') + 'Z';
    while (existsSync(join(dir, nameOf()))) at.setSeconds(at.getSeconds() + 1);
    const name = nameOf();

    // The databases are copied on the data disk first: SQLite is not at home on network shares.
    for (const f of DATABASES) await rm(join(work, f), { force: true });
    this.o.db.copyTo(join(work, 'studio.sqlite'));
    this.o.signIn.copyTo(join(work, 'sign-in.sqlite'));
    const { artwork, counts } = checkDatabase(join(work, 'studio.sqlite'), (db) => {
      const count = (t: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n);
      return { artwork: artworkIn(db), counts: { projects: count('projects'), items: count('items') } };
    });
    checkDatabase(join(work, 'sign-in.sqlite'), () => undefined);

    const part = join(dir, `${name}.part`);
    const files: Manifest['files'] = {};
    for (const f of DATABASES) {
      this.step();
      const sha256 = await copyChecked(join(work, f), join(part, f));
      files[f] = { sha256, bytes: (await stat(join(part, f))).size };
    }

    // Once a week every stored artwork file is read again; otherwise its size is enough.
    const checked = this.state.artworkCheckedAt;
    const full = !checked || at.getTime() - Date.parse(checked) > 6.5 * DAY;
    const missing: string[] = [];
    const seen = new Map<string, boolean>();
    for (const a of artwork) {
      this.step();
      let ok = seen.get(a.digest);
      if (ok === undefined) { ok = await this.store(a, full); seen.set(a.digest, ok); }
      if (ok) continue;
      // Deleted forever since the database was copied: start again from a new copy.
      const live = this.o.db.sqlite.prepare('SELECT 1 FROM assets WHERE original_key = ? OR thumb_key = ?').get(a.key, a.key);
      if (!live && !lastTry) { await rm(part, { recursive: true, force: true }); throw new Changed(); }
      missing.push(a.key);
    }

    const manifest: Manifest = {
      format: FORMAT, version: FORMAT_VERSION, studio: this.state.id, createdAt: at.toISOString(), trigger, release: RELEASE,
      files, artwork, missing, counts,
    };
    const f = await open(join(part, 'backup.json'), 'w');
    try { await f.writeFile(JSON.stringify(manifest, null, 1)); await f.sync(); } finally { await f.close(); }
    await readManifest(part);
    this.step();
    await rename(part, join(dir, name));

    const last = summaryOf(manifest);
    this.save({
      last, lastError: null, ...(full ? { artworkCheckedAt: at.toISOString() } : {}),
    });
    console.log(JSON.stringify({ event: 'backup', trigger, bytes: last.bytes, artwork: artwork.length, missing: missing.length }));
    if (trigger === 'manual') return; // only the nightly run clears old ones
    try { await this.tidy(); } catch (e) {
      if (e instanceof Stopped) return;
      console.error('backup_tidy_failed', (e as NodeJS.ErrnoException).code ?? 'unknown');
      this.save({ lastError: { at: this.now.toISOString(), message: 'The backup was made, but old backups could not be removed.' } });
    }
  }

  /** Makes sure one artwork file is in the backup folder. False when the studio's own file is missing or damaged. */
  private async store(a: Artwork, full: boolean): Promise<boolean> {
    const to = artworkPath(this.root, a.digest);
    const have = await stat(to).catch((e) => { if (isMissing(e)) return null; throw e; });
    if (have && have.size === a.bytes && (!full || await hashFile(to) === a.digest)) return true;
    const from = join(this.o.data, 'media', ...a.key.split('/'));
    const temp = `${to}.part`;
    let good = false;
    try {
      good = await copyChecked(from, temp) === a.digest;
    } catch (e) {
      await rm(temp, { force: true });
      if (!isMissing(e) || existsSync(from)) throw e;
    }
    if (!good) {
      await rm(temp, { force: true });
      await rm(to, { force: true }); // a damaged stored file must not pass for a good one tomorrow
      return false;
    }
    await rename(temp, to);
    return true;
  }

  /** Removes automatic backups past their time. Manual and unreadable ones are left to the owner. */
  private async tidy() {
    const all = (await this.list()).filter((b) => b.trigger === 'schedule' && !b.damaged).map((b) => b.name);
    const keep = toKeep(all);
    for (const n of all) {
      this.step();
      if (!keep.has(n) && !this.downloads.has(n)) await this.drop(n);
    }
    await this.clearArtwork();
  }

  /** Renamed first, so a half-removed backup is never taken for a whole one. */
  private async drop(name: string) {
    const from = join(this.root, 'backups', name);
    await rename(from, `${from}.old`);
    await rm(`${from}.old`, { recursive: true, force: true });
  }

  /** Removes artwork no remaining backup uses. */
  private async clearArtwork() {
    if (this.downloads.size) return; // next time
    const dir = join(this.root, 'backups');
    // An unreadable list of contents stops this: nothing is removed on a guess.
    const used = new Set<string>();
    for (const n of await names(this.root)) for (const a of (await readManifest(join(dir, n))).artwork) used.add(a.digest);
    const store = join(this.root, 'artwork');
    for (const sub of await readdir(store).catch((e) => { if (isMissing(e)) return []; throw e; })) {
      for (const f of await readdir(join(store, sub))) {
        this.step();
        if ((DIGEST_RE.test(f) && !used.has(f)) || f.endsWith('.part')) await rm(join(store, sub, f), { force: true });
      }
    }
  }
}
