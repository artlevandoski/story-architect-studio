// Studio health (production monitoring on the Workers Free plan, which has no
// alert emails): a daily scheduled check plus counts of unexpected errors,
// shown in Settings and, when something needs attention, on the dashboard.
// Everything stored here is a count or a status, never user content.
import { json, notFound } from './http';
import { now, on } from './api';
import { purgeExpired } from './trash';
import { RELEASE } from './monitor';
import type { Env } from './identity';
import type { HealthCheck, HealthReport } from '../../shared/types';

const KEEP_CHECKS = 90;
const STUCK_UPLOAD_HOURS = 24;
const PURGE_WORKSPACES_PER_RUN = 20;

/** Runs the check and stores its result. Safe to run at any time. */
export async function runHealthCheck(env: Env, trigger: 'schedule' | 'manual'): Promise<HealthCheck> {
  const at = new Date();
  const problems: string[] = [];

  // 1. Remove trash entries past their 30 days.
  let purged = 0;
  const { results: due } = await env.DB.prepare(
    'SELECT DISTINCT workspace_id FROM trash WHERE purge_after <= ? LIMIT ?',
  ).bind(at.toISOString(), PURGE_WORKSPACES_PER_RUN).all<{ workspace_id: string }>();
  for (const { workspace_id } of due) {
    try { purged += await purgeExpired(env, workspace_id, at); } catch { problems.push('Some expired trash could not be removed.'); }
  }

  // 2. Integrity and stuck uploads.
  const stuckSince = new Date(at.getTime() - STUCK_UPLOAD_HOURS * 3600_000).toISOString();
  const [fk, stuck, schema, errors] = await env.DB.batch([
    env.DB.prepare('PRAGMA foreign_key_check'),
    env.DB.prepare("SELECT COUNT(*) AS n FROM assets WHERE status = 'pending' AND created_at < ?").bind(stuckSince),
    env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1'),
    env.DB.prepare('SELECT COALESCE(SUM(count), 0) AS n FROM error_counts WHERE day >= ?')
      .bind(new Date(at.getTime() - 86400_000).toISOString().slice(0, 10)),
  ]);
  const brokenLinks = fk?.results?.length ?? 0;
  const stuckUploads = Number((stuck?.results?.[0] as { n?: number } | undefined)?.n ?? 0);
  if (brokenLinks) problems.push(`${brokenLinks} broken ${brokenLinks === 1 ? 'reference' : 'references'} between records.`);
  if (stuckUploads) problems.push(`${stuckUploads} artwork ${stuckUploads === 1 ? 'upload' : 'uploads'} started over a day ago and never finished.`);

  const check: HealthCheck = {
    ranAt: at.toISOString(), trigger, ok: problems.length === 0,
    trashPurged: purged, brokenLinks, stuckUploads,
    errorsLast24h: Number((errors?.results?.[0] as { n?: number } | undefined)?.n ?? 0),
    schema: String((schema?.results?.[0] as { name?: string } | undefined)?.name ?? 'unknown'),
    release: RELEASE, problems,
  };
  const { ranAt, trigger: t, ok, ...details } = check;
  await env.DB.batch([
    env.DB.prepare('INSERT INTO health_checks (ran_at, trigger, ok, details) VALUES (?, ?, ?, ?)')
      .bind(ranAt, t, ok ? 1 : 0, JSON.stringify(details)),
    env.DB.prepare('DELETE FROM health_checks WHERE id NOT IN (SELECT id FROM health_checks ORDER BY id DESC LIMIT ?)').bind(KEEP_CHECKS),
    env.DB.prepare('DELETE FROM error_counts WHERE day < ?').bind(new Date(at.getTime() - 90 * 86400_000).toISOString().slice(0, 10)),
  ]);
  // One structured line for Workers Logs (counts only).
  console.log(JSON.stringify({ event: 'health_check', ...check }));
  return check;
}

function toCheck(r: { ran_at: string; trigger: string; ok: number; details: string }): HealthCheck {
  return { ranAt: r.ran_at, trigger: r.trigger as HealthCheck['trigger'], ok: r.ok === 1, ...JSON.parse(r.details) };
}

async function report(env: Env): Promise<HealthReport> {
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const [checks, errors] = await env.DB.batch([
    env.DB.prepare('SELECT ran_at, trigger, ok, details FROM health_checks ORDER BY id DESC LIMIT 7'),
    env.DB.prepare('SELECT day, kind, count, last_at FROM error_counts WHERE day >= ? ORDER BY day DESC, kind').bind(weekAgo),
  ]);
  const recent = ((checks?.results ?? []) as { ran_at: string; trigger: string; ok: number; details: string }[]).map(toCheck);
  return {
    environment: (env.APP_ENV ?? 'local') as HealthReport['environment'],
    release: RELEASE,
    lastCheck: recent[0] ?? null,
    recentChecks: recent,
    errors: ((errors?.results ?? []) as { day: string; kind: string; count: number; last_at: string }[])
      .map((e) => ({ day: e.day, kind: e.kind, count: Number(e.count), lastAt: e.last_at })),
    ...(env.BACKUPS ? { backup: await env.BACKUPS.report() } : {}),
  };
}

on('GET', '/health', async (c) => json(await report(c.env)));

/** Runs the check now (Settings → Studio health → Check now). Changes nothing but expired trash. */
on('POST', '/health/check', async (c) => {
  await runHealthCheck(c.env, 'manual');
  return json(await report(c.env));
}, { readOnly: true });

/**
 * Starts a backup and answers at once; the report says when it has ended. With
 * useFolder the owner confirms that a folder without this studio's mark is right.
 */
on('POST', '/health/backup', async (c) => {
  void backups(c.env).run('manual', c.body.useFolder === true);
  return json(await report(c.env));
}, { readOnly: true });

const backups = (env: Env) => { if (!env.BACKUPS) throw notFound(); return env.BACKUPS; };

on('GET', '/health/backups', async (c) => json(await backups(c.env).list()));
on('GET', '/health/backup-file', (c) => backups(c.env).download(c.url.searchParams.get('name') ?? ''));
on('POST', '/health/backups/delete', async (c) => {
  await backups(c.env).remove(String(c.body.name ?? ''));
  return json(await backups(c.env).list());
}, { readOnly: true });
