// The parts of monitoring the API router needs: the release identifier and
// counting unexpected errors. Kept apart from health.ts (which registers
// routes) so the router does not import a module that imports the router.
import type { Env } from './identity';

/** Build identifier, set at build time (see vite.config.ts). */
declare const __RELEASE__: string;
export const RELEASE = typeof __RELEASE__ === 'string' ? __RELEASE__ : 'dev';

/** Counts an unexpected error. Never throws: monitoring must not break a request. */
export async function recordError(env: Env, kind: string): Promise<void> {
  try {
    const at = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO error_counts (day, kind, count, last_at) VALUES (?, ?, 1, ?)
       ON CONFLICT (day, kind) DO UPDATE SET count = count + 1, last_at = excluded.last_at`,
    ).bind(at.slice(0, 10), kind.slice(0, 60), at).run();
  } catch {
    // The database itself may be the problem; the log line is still written.
  }
}
