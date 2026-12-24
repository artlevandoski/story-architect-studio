import { HttpError, json, sha256 } from './http';

const KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;

export interface WriteContext {
  db: D1Database;
  workspaceId: string;
  userId: string;
  idempotencyKey: string;
}

export interface WritePlan {
  /** Statements committed atomically, in order, together with the idempotency record. */
  statements: D1PreparedStatement[];
  status: number;
  body: unknown;
  /**
   * Optional guard: index of a statement that must change its row (an
   * optimistic revision check on one primary key). If it changed nothing, the whole write is
   * rolled back and `onStale` supplies the conflict error.
   */
  guard?: { index: number; onStale: () => Promise<HttpError> };
  /**
   * Optional condition for the whole write, checked inside the transaction
   * before anything else (see onlyIf). When it no longer holds, nothing is
   * saved and `onStale` supplies the error. Use it when statements touch many
   * rows that no single revision covers.
   */
  expect?: { statement: D1PreparedStatement; onStale: () => Promise<HttpError> };
}

/** A statement that stops its transaction unless the SQL condition is true. */
export const onlyIf = (db: D1Database, condition: string, binds: unknown[]): D1PreparedStatement =>
  // SQLite has no plain way to raise an error outside a trigger; json() of a text that is not JSON does.
  db.prepare(`SELECT CASE WHEN (${condition}) THEN 1 ELSE json('stale') END AS ok`).bind(...binds);

export function idempotencyKey(request: Request): string {
  const key = request.headers.get('idempotency-key');
  if (!key || !KEY_RE.test(key)) {
    throw new HttpError(400, 'idempotency_key_required', 'Every write needs an Idempotency-Key header.');
  }
  return key;
}

/**
 * Runs a write at most once per (workspace, idempotency key).
 * A retry with the same key and same body replays the stored response.
 * A reused key with a different body is rejected.
 */
export async function runIdempotent(
  ctx: WriteContext,
  operation: string,
  input: unknown,
  plan: () => Promise<WritePlan>,
): Promise<Response> {
  const digest = await sha256(operation + '\n' + JSON.stringify(input));
  const replay = await findReplay(ctx, digest);
  if (replay) return replay;

  const p = await plan();
  const now = new Date().toISOString();
  const bodyText = JSON.stringify(p.body);
  const record = ctx.db
    .prepare(
      `INSERT INTO mutations (workspace_id, request_id, user_id, operation, request_digest, response_status, response_body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(ctx.workspaceId, ctx.idempotencyKey, ctx.userId, operation, digest, p.status, bodyText, now);

  // When a guard is present, the idempotency record is only written if the
  // guarded statement changed a row; otherwise we undo and report a conflict.
  let results: D1Result[];
  try {
    results = await ctx.db.batch([...(p.expect ? [p.expect.statement] : []), ...p.statements, record]);
  } catch (e) {
    const again = await findReplay(ctx, digest);
    if (again) return again; // a concurrent duplicate won the race
    if (p.expect && e instanceof Error && /malformed JSON/i.test(e.message)) throw await p.expect.onStale();
    throw constraintError(e);
  }
  // Guarded statements update one row by primary key and expected revision, so
  // they change either that row or nothing. D1 also counts rows written by
  // triggers (the change log, migration 0004), so test for "nothing", not "one".
  if (p.guard && (results[p.guard.index + (p.expect ? 1 : 0)]?.meta.changes ?? 0) === 0) {
    // Stale revision raced past the pre-check. Nothing else in the plan may run
    // unguarded, so plans with guards only contain statements scoped by the same
    // revision condition. Remove the ledger entry so a corrected retry can proceed.
    await ctx.db
      .prepare('DELETE FROM mutations WHERE workspace_id = ? AND request_id = ?')
      .bind(ctx.workspaceId, ctx.idempotencyKey)
      .run();
    throw await p.guard.onStale();
  }
  return json(p.body, p.status);
}

async function findReplay(ctx: WriteContext, digest: string): Promise<Response | null> {
  const row = await ctx.db
    .prepare('SELECT request_digest, response_status, response_body FROM mutations WHERE workspace_id = ? AND request_id = ?')
    .bind(ctx.workspaceId, ctx.idempotencyKey)
    .first<{ request_digest: string; response_status: number; response_body: string }>();
  if (!row) return null;
  if (row.request_digest !== digest) {
    throw new HttpError(422, 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request.');
  }
  return new Response(row.response_body, {
    status: row.response_status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'idempotent-replay': 'true' },
  });
}

function constraintError(e: unknown): HttpError {
  const msg = e instanceof Error ? e.message : '';
  if (/UNIQUE|PRIMARY KEY/i.test(msg)) return new HttpError(409, 'already_exists', 'A record with this ID already exists.');
  if (/FOREIGN KEY/i.test(msg)) return new HttpError(404, 'not_found', 'A referenced record was not found.');
  if (/CHECK/i.test(msg)) return new HttpError(400, 'invalid_request', 'The values were rejected.');
  return new HttpError(500, 'internal', 'The change could not be saved.');
}
