// Studio health in Settings, and a dashboard notice when something needs
// attention. The server's daily check and error counts are the only monitoring
// on the Workers Free plan, so they are made visible here.
import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useResource, useStudio } from './data';
import { Link } from './router';
import { ErrorRetry, Loading } from './ui';
import type { HealthCheck, HealthReport } from '../../shared/types';
import { attention, environmentOf, when } from '../../shared/health';

/** If you share a changed version, point this at your own source. */
const SOURCE_URL = 'https://github.com/artlevandoski/story-architect-studio';
export { environmentOf, footerText } from '../../shared/health';

function CheckLine({ c }: { c: HealthCheck }) {
  return (
    <li>
      <strong>{c.ok ? 'OK' : 'Needs attention'}</strong> · {when(c.ranAt)} · {c.trigger === 'schedule' ? 'daily' : 'manual'}
      {c.trashPurged > 0 && ` · removed ${c.trashPurged} expired trash ${c.trashPurged === 1 ? 'entry' : 'entries'}`}
    </li>
  );
}

export function StudioHealth() {
  const { session, ws, toast } = useStudio();
  const res = useResource<HealthReport>('/health');
  const [checking, setChecking] = useState(false);
  const [fresh, setFresh] = useState<HealthReport | null>(null);
  const report = fresh ?? res.data;

  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await api.query<HealthReport>(`/api/w/${ws}/health/check`, {});
      setFresh(r);
      toast(r.lastCheck?.ok ? 'Check finished: all OK' : 'Check finished: something needs attention');
    } catch (e) {
      toast('The check could not run: ' + (e instanceof Error ? e.message : 'unknown error'));
    } finally {
      setChecking(false);
    }
  };

  // Arriving from the dashboard notice (/settings#health): bring the card into view.
  const ref = useRef<HTMLElement>(null);
  const loaded = !!report;
  useEffect(() => {
    if (!loaded || location.hash !== '#health') return;
    // Clear the sticky top bar (its height depends on the screen width), and
    // scroll again once the cards above have finished loading and moved it.
    const go = () => {
      const el = ref.current;
      if (!el) return;
      const bar = document.querySelector('.topbar')?.getBoundingClientRect().height ?? 0;
      el.style.scrollMarginTop = `${Math.ceil(bar) + 16}px`;
      el.scrollIntoView({ block: 'start' });
    };
    go();
    const later = setTimeout(go, 600);
    return () => clearTimeout(later);
  }, [loaded]);

  const env = environmentOf(session);
  const issues = report ? attention(report) : [];
  const week = report?.errors.reduce((n, e) => n + e.count, 0) ?? 0;
  return (
    <section className="card stack" aria-labelledby="health-h" id="health" ref={ref}>
      <h2 id="health-h">Studio health</h2>
      {res.loading && !report && <Loading />}
      {res.error && !report && <ErrorRetry error={res.error} onRetry={res.reload} what="studio health" />}
      {report && (
        <>
          {issues.length ? (
            <div className="notice warn" role="status">
              <p><strong>Needs attention</strong></p>
              <ul>{issues.map((i) => <li key={i}>{i}</li>)}</ul>
            </div>
          ) : (
            <p role="status"><strong>All OK.</strong> <span className="muted">The last check found nothing wrong.</span></p>
          )}
          <dl className="health-facts small">
            <dt>Studio</dt><dd>{env === 'production' ? 'Production' : env === 'self-hosted' ? 'Self-hosted' : env === 'staging' ? 'Private staging (test data)' : 'Local development (test data)'}</dd>
            <dt>Release</dt><dd><code>{report.release}</code></dd>
            <dt>Database</dt><dd><code>{report.lastCheck?.schema ?? 'not checked yet'}</code></dd>
            <dt>Errors, 7 days</dt><dd>{week === 0 ? 'None' : `${week} unexpected`}</dd>
          </dl>
          {report.recentChecks.length > 0 && (
            <details>
              <summary>Recent checks</summary>
              <ul className="small health-checks">{report.recentChecks.map((c) => <CheckLine key={c.ranAt + c.trigger} c={c} />)}</ul>
            </details>
          )}
          <p className="muted small">
            Every day the studio removes trash older than 30 days, checks that records still point at each other correctly and looks for
            artwork uploads that never finished. It also counts unexpected server errors (never their content).
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={checkNow} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</button>
          </div>
        </>
      )}
    </section>
  );
}

/** A quiet dashboard notice, only on hosted studios and only when something needs attention. */
export function HealthNotice() {
  const { session } = useStudio();
  const hosted = environmentOf(session) !== 'local';
  const res = useResource<HealthReport>('/health');
  if (!hosted || !res.data) return null;
  const issues = attention(res.data);
  if (!issues.length) return null;
  return (
    <p className="notice warn health-notice" role="status">
      <strong>Studio health:</strong> {issues[0]}{issues.length > 1 ? ` (and ${issues.length - 1} more)` : ''}{' '}
      <Link to="/settings#health">Open Studio health</Link>
    </p>
  );
}

/** The license and where to get the source, which the AGPL asks every copy on a network to offer. */
export function AboutStudio() {
  const { session } = useStudio();
  if (environmentOf(session) !== 'self-hosted') return null;
  return (
    <section className="card stack">
      <h2>About this app</h2>
      <p className="muted small">
        Story Architect Studio is free software under the GNU Affero General Public License, version 3. It comes with no warranty.
        You can read, change and share its code. The name and logo are not part of that license.
      </p>
      <div className="row">
        <a className="btn" href={SOURCE_URL} target="_blank" rel="noreferrer">Get the source code</a>
        <a className="btn" href="/licenses.txt" target="_blank" rel="noreferrer">Read the licenses</a>
      </div>
    </section>
  );
}

/** Where the work is kept, in Settings. */
export function DataLocation() {
  const { session } = useStudio();
  const env = environmentOf(session);
  return (
    <section className="card stack">
      <h2>Where your work is kept</h2>
      {env === 'production' ? (
        <p className="muted small">
          Your work is stored in this studio's private Cloudflare database and artwork storage, reachable only after you sign in.
          Cloudflare can rewind the database to any minute in the last 7 days. Deleted things stay in the Trash for 30 days.
          For a copy you hold yourself, use Export everything above, and make an encrypted backup set each month (see BACKUP_RUNBOOK.md in the project).
        </p>
      ) : env === 'self-hosted' ? (
        <p className="muted small">
          Your work is stored in this server's data folder: the database, your artwork and a copy of the database from each of the last seven days.
          Back up that whole folder to another disk or computer. Deleted things stay in the Trash for 30 days, and Export everything above makes a copy you can read anywhere.
        </p>
      ) : env === 'staging' ? (
        <p className="muted small">This is private staging, for trying changes before they reach production. Use test data only: staging can be reset.</p>
      ) : (
        <p className="muted small">
          Everything you enter here is stored in a local emulated database and media store under <code>.wrangler/state</code> in the project
          folder. Nothing is sent to the cloud. Use test data only.
        </p>
      )}
    </section>
  );
}
