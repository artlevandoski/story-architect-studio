// The daily job, in place of the Cloudflare Cron Trigger.

/** Milliseconds until the next 03:17 by the server's own clock and time zone. */
export function untilNextRun(now: Date, hour = 3, minute = 17): number {
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

export function daily(job: () => Promise<void>): () => void {
  let timer: NodeJS.Timeout;
  let stopped = false;
  const plan = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try { await job(); } catch (e) { console.error('daily_job_failed', e instanceof Error ? e.name : 'unknown'); }
      plan();
    }, untilNextRun(new Date()));
    timer.unref();
  };
  plan();
  return () => { stopped = true; clearTimeout(timer); };
}
