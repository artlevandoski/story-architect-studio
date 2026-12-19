// The self-hosted edition's database: one SQLite file through Node's built-in
// driver, offering the part of the D1 interface the server code uses. The
// server code itself is shared with the Cloudflare edition and not forked.
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

type Row = Record<string, unknown>;
const CACHE_LIMIT = 500;

/** The same conversions D1 makes; an undefined value is a bug in the caller, as it is there. */
function toSql(v: unknown): SQLInputValue {
  if (v === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v as SQLInputValue;
}

class Statement {
  constructor(private owner: Database, readonly sql: string, readonly params: SQLInputValue[] = []) {}
  bind(...values: unknown[]): Statement { return new Statement(this.owner, this.sql, values.map(toSql)); }
  async all(): Promise<unknown> { return this.owner.execute(this); }
  async run(): Promise<unknown> { return this.owner.execute(this); }
  async first(column?: string): Promise<unknown> {
    const row = this.owner.execute(this).results[0] as Row | undefined;
    if (!row) return null;
    return column === undefined ? row : row[column] ?? null;
  }
}

export class Database {
  readonly sqlite: DatabaseSync;
  private cache = new Map<string, StatementSync>();

  constructor(path: string) {
    this.sqlite = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5000 });
    // WAL keeps reads working during a write; FULL makes each saved change survive a power cut.
    this.sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  }

  /** As the binding the server code expects. */
  get binding(): D1Database { return this as unknown as D1Database; }

  prepare(sql: string): Statement { return new Statement(this, sql); }

  execute(s: Statement): { success: true; results: unknown[]; meta: { changes: number; last_row_id: number } } {
    let st = this.cache.get(s.sql);
    if (!st) {
      st = this.sqlite.prepare(s.sql);
      if (this.cache.size >= CACHE_LIMIT) this.cache.clear();
      this.cache.set(s.sql, st);
    }
    if (st.columns().length) {
      // Plain objects, as D1 returns them.
      return { success: true, results: st.all(...s.params).map((r) => ({ ...r })), meta: { changes: 0, last_row_id: 0 } };
    }
    const r = st.run(...s.params);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }

  /** All or nothing. It runs without yielding, so no other request can see or join a half-done batch. */
  async batch(statements: Statement[]): Promise<unknown[]> {
    return this.transaction(() => statements.map((s) => this.execute(s)));
  }

  transaction<T>(work: () => T): T {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const out = work();
      this.sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.sqlite.isTransaction) this.sqlite.exec('ROLLBACK');
      throw e;
    }
  }

  /** A complete, consistent copy of the database in one new file, safe to make while the studio runs. */
  copyTo(path: string): void {
    this.sqlite.prepare('VACUUM INTO ?').run(path);
  }

  close(): void {
    this.cache.clear();
    this.sqlite.close();
  }
}
