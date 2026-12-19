// Applies the same migration files as the Cloudflare edition, recorded in the
// same table, so a database moves between the two without conversion.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from './database';

const KEEP_UPGRADE_COPIES = 5;
const KEEP_DAILY_COPIES = 7;

export const migrationFiles = (dir: string) => readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();

export function appliedMigrations(db: Database): string[] {
  db.sqlite.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`);
  return db.sqlite.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map((r) => String(r.name));
}

/**
 * Brings the database up to date. An existing database is copied first; each
 * migration is applied whole or not at all, and one that breaks a reference is
 * undone. A database from a newer release is refused rather than guessed at.
 */
export function migrate(db: Database, dir: string, copies: string): { applied: string[]; copy: string | null } {
  const files = migrationFiles(dir);
  const done = appliedMigrations(db);
  const unknown = done.filter((n) => !files.includes(n));
  if (unknown.length) {
    throw new Error(`This studio's data was last used by a newer version (${unknown.at(-1)}). Use that version or newer; nothing was changed.`);
  }
  const pending = files.filter((f) => !done.includes(f));
  if (!pending.length) return { applied: [], copy: null };
  const copy = done.length ? safetyCopy(db, copies, `before-${pending[0]!.replace(/\.sql$/, '')}`, 'before-', KEEP_UPGRADE_COPIES) : null;
  for (const name of pending) {
    db.transaction(() => {
      db.sqlite.exec(readFileSync(join(dir, name), 'utf8'));
      const broken = db.sqlite.prepare('PRAGMA foreign_key_check').all().length;
      if (broken) throw new Error(`Update ${name} would leave ${broken} broken references, so it was undone.`);
      db.sqlite.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(name);
    });
  }
  return { applied: pending, copy };
}

/** One copy a day, the last seven kept. A folder backup of a running studio should include these. */
export const dailyCopy = (db: Database, copies: string, at = new Date()) =>
  safetyCopy(db, copies, `daily-${at.toISOString().slice(0, 10)}`, 'daily-', KEEP_DAILY_COPIES);

function safetyCopy(db: Database, dir: string, name: string, prefix: string, keep: number): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.sqlite`);
  // An earlier copy under the same name is from before a failed try of the same update: keep that one.
  if (!existsSync(path)) {
    const temp = `${path}.part`;
    rmSync(temp, { force: true });
    db.copyTo(temp);
    renameSync(temp, path);
  }
  const old = readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.sqlite')).sort();
  for (const f of old.slice(0, Math.max(0, old.length - keep))) rmSync(join(dir, f), { force: true });
  return path;
}
