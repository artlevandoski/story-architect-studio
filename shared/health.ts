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
  const b = r.backup;
  if (b && b.state !== 'off') {
    if (b.state === 'missing') out.push('The backup folder is missing, so backups have stopped.');
    else if (b.state === 'unmarked') out.push('The backup folder is not the one used before, so backups have stopped.');
    else if (b.lastError) out.push(`The last backup failed: ${b.lastError.message}`);
    if (b.last && !b.running && nowMs - new Date(b.last.at).getTime() > STALE_HOURS * 3600_000) out.push(`The last good backup is from ${when(b.last.at)}, over two days ago.`);
    if (b.last?.missingArtwork) out.push(`${b.last.missingArtwork} artwork ${b.last.missingArtwork === 1 ? 'file is' : 'files are'} missing or damaged in the studio, so the last backup does not have ${b.last.missingArtwork === 1 ? 'it' : 'them'}.`);
  }
  return out;
}

