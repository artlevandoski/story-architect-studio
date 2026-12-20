// Restoring an automatic backup, in two steps so a running studio is never
// changed under its own feet:
//   1. "node server.js restore <backup>" checks the backup and puts a complete
//      copy of it in the data folder, as restore-ready.
//   2. The next start moves the present data aside and the restored data in.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { artworkPath, checkDatabase, copyChecked, DATABASES, listBackups, newState, readManifest, readState, writeState, type Manifest } from './backup';
import { migrationFiles } from './migrate';

const READY = 'restore-ready';
const PLAN = 'restore.json';
const MOVED = 'moved-aside';
/** Everything a restore replaces. Earlier database copies go too: they belong to the replaced data. */
const REPLACED = ['studio.sqlite', 'studio.sqlite-wal', 'studio.sqlite-shm', 'sign-in.sqlite', 'sign-in.sqlite-wal', 'sign-in.sqlite-shm', 'media', 'copies', 'backups.json'];

export interface Places { data: string; folder?: string; migrations: string; say?: (line: string) => void }

async function all(p: Places) {
  if (!p.folder || !(await stat(p.folder).catch(() => null))) throw new Error('There is no backup folder. Add it to the container as /backup first.');
  const list = await listBackups(p.folder);
  if (!list.length) throw new Error('There are no studio backups in the backup folder.');
  return list;
}

const several = (list: { studio: string }[]) => new Set(list.map((b) => b.studio)).size > 1;
const label = (b: { studio: string; name: string }, long: boolean) => (long ? `${b.studio}/${b.name}` : b.name);

export async function showBackups(p: Places) {
  const say = p.say ?? console.log;
  const list = await all(p);
  const long = several(list);
  say('Backups, newest first:');
  for (const b of list) {
    let about: string;
    try {
      const m = await readManifest(join(b.root, 'backups', b.name));
      about = `${new Date(m.createdAt).toLocaleString()}, ${m.counts.projects} projects, ${m.counts.items} items, ${m.artwork.length} artwork and preview files`;
    } catch (e) { about = `cannot be read: ${e instanceof Error ? e.message : 'unknown problem'}`; }
    say(`  ${label(b, long)}   ${about}`);
  }
  if (long) say('They come from more than one studio. The part before the slash says which.');
  say('To restore one: node server.js restore <name>');
}

/** Step 1. Changes nothing the studio is using. */
export async function prepareRestore(p: Places, wanted: string): Promise<Manifest> {
  const say = p.say ?? console.log;
  const list = await all(p);
  const long = several(list);
  if (wanted === 'latest' && long) throw new Error('The backups come from more than one studio, so choose one by name: node server.js restore');
  const found = wanted === 'latest' ? list.slice(0, 1) : list.filter((b) => b.name === wanted || label(b, true) === wanted);
  if (found.length !== 1) throw new Error(found.length ? 'Two studios have a backup with that name. Use the long name from: node server.js restore' : `There is no backup named ${wanted}. To see them all: node server.js restore`);
  const { root, name } = found[0]!;
  const from = join(root, 'backups', name);
  const ready = join(p.data, READY), part = `${ready}.part`;
  // One whose second step has begun must be finished by a start, never replaced.
  if (existsSync(join(ready, MOVED))) throw new Error('An earlier restore is half done. Restart the container to finish it first.');

  say(`Checking backup ${name}…`);
  const m = await readManifest(from);
  await rm(part, { recursive: true, force: true });
  await mkdir(join(part, 'media'), { recursive: true });
  try {
    for (const f of DATABASES) {
      if (await copyChecked(join(from, f), join(part, f)) !== m.files[f]!.sha256) throw new Error(`${f} in this backup is damaged. Choose another backup.`);
    }
    checkDatabase(join(part, 'sign-in.sqlite'), () => undefined);
    const done = checkDatabase(join(part, 'studio.sqlite'), (db) => db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map((r) => String(r.name)));
    const known = migrationFiles(p.migrations);
    if (done.some((n) => !known.includes(n))) throw new Error('This backup was made by a newer version of the studio. Update the studio first, then restore.');
    const missing = new Set(m.missing);
    for (const a of m.artwork) {
      if (missing.has(a.key)) continue;
      const parts = a.key.split('/');
      if (!parts.every((x) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(x))) throw new Error('This backup has an unsafe file name in it.');
      if (await copyChecked(artworkPath(root, a.digest), join(part, 'media', ...parts)) !== a.digest) throw new Error('An artwork file in this backup is damaged. Choose another backup.');
    }
    // Back in the same studio, backups carry on in the same folder. Anywhere else
    // the restored studio gets a folder of its own, so two never share one.
    const same = readState(p.data)?.id === m.studio;
    writeState(part, { ...newState(), ...(same ? { id: m.studio, started: true } : {}) });
    writeFileSync(join(part, PLAN), JSON.stringify({ backup: name, aside: `before-restore-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}Z` }), { flush: true });
    rmSync(ready, { recursive: true, force: true });
    renameSync(part, ready);
  } catch (e) {
    await rm(part, { recursive: true, force: true });
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('A file is missing from this backup. Choose another backup.');
    if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw new Error('There is not enough room in the data folder for the restored copy.');
    throw e;
  }
  say(`The backup is complete: ${m.counts.projects} projects, ${m.counts.items} items, ${m.artwork.length - m.missing.length} artwork and preview files.`);
  if (m.missing.length) say(`${m.missing.length} artwork files were already missing when it was made.`);
  say('Nothing has changed yet. Restart the container to finish. Your present data is moved aside, not deleted.');
  say('Anything you save before the restart stays with the present data. To change your mind: node server.js restore cancel');
  return m;
}

export function cancelRestore(data: string): boolean {
  const ready = join(data, READY);
  if (existsSync(join(ready, MOVED))) throw new Error('The restore has already begun. Restart the container to finish it.');
  const there = existsSync(ready);
  rmSync(ready, { recursive: true, force: true });
  return there;
}

/**
 * Step 2, before any data is opened. Every move is a rename within the data
 * folder, and a start that was cut off carries on where it stopped. Returns the
 * folder that holds the replaced data, or null when nothing was waiting.
 */
export function finishRestore(data: string): string | null {
  const ready = join(data, READY);
  if (!existsSync(join(ready, PLAN))) {
    rmSync(ready, { recursive: true, force: true }); // left when a finished restore was cut off while cleaning up
    return null;
  }
  const aside = join(data, String(JSON.parse(readFileSync(join(ready, PLAN), 'utf8')).aside));
  if (!existsSync(join(ready, MOVED))) {
    mkdirSync(aside, { recursive: true });
    for (const f of REPLACED) if (existsSync(join(data, f))) renameSync(join(data, f), join(aside, f));
    writeFileSync(join(ready, MOVED), '', { flush: true });
  }
  for (const f of readdirSync(ready)) if (f !== PLAN && f !== MOVED) renameSync(join(ready, f), join(data, f));
  rmSync(join(ready, PLAN));
  rmSync(ready, { recursive: true, force: true });
  return aside;
}
