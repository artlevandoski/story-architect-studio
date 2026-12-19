// Pure health and environment logic, shared by the app and its tests.
import type { HealthReport, SessionInfo, StudioEnvironment } from './types';

/** Older saved sessions (from before environments were reported) count as staging when signed in through Access. */
export function environmentOf(session: SessionInfo): StudioEnvironment {
  return session.environment ?? (session.identity === 'access' ? 'staging' : 'local');
}

export function footerText(session: SessionInfo): string | null {
  const env = environmentOf(session);
  if (env === 'production' || env === 'self-hosted') return null;
  return env === 'staging' ? 'Private staging · test data only' : 'Local development build · test data only';
}

const STALE_HOURS = 48;
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** What needs attention, in plain words; empty when all is well. */
export function attention(r: HealthReport, nowMs = Date.now()): string[] {
  const out: string[] = [];
  const c = r.lastCheck;
  if (!c) out.push('The daily check has not run yet.');
  else {
    if (nowMs - new Date(c.ranAt).getTime() > STALE_HOURS * 3600_000) out.push(`The daily check last ran ${when(c.ranAt)}, over two days ago.`);
    out.push(...c.problems);
  }
  const dayAgo = new Date(nowMs - 86400_000).toISOString().slice(0, 10);
  const recent = r.errors.filter((e) => e.day >= dayAgo).reduce((n, e) => n + e.count, 0);
  if (recent) out.push(`${recent} unexpected server ${recent === 1 ? 'error' : 'errors'} in the last day.`);
  return out;
}

