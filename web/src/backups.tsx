// Settings → Backups (self-hosted edition): the nightly backups and the ones made
// by hand, each to download as a ZIP or delete.
import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useResource, useStudio } from './data';
import { SOURCE_URL } from './health';
import { ErrorRetry, Icon, Loading, useConfirm } from './ui';
import type { BackupEntry, HealthReport } from '../../shared/types';
import { environmentOf } from '../../shared/health';

const GUIDE_URL = `${SOURCE_URL}/blob/main/SELF_HOSTING.md#automatic-backups`;
const sizeOf = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
const dateOf = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

export function Backups() {
  const { session } = useStudio();
  return environmentOf(session) === 'self-hosted' ? <BackupCard /> : null;
}

function BackupCard() {
  const { ws, toast, invalidate } = useStudio();
  const health = useResource<HealthReport>('/health');
  const list = useResource<BackupEntry[]>('/health/backups');
  const confirm = useConfirm();
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const asked = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const b = health.data?.backup;
  useEffect(() => { if (b) setRunning(b.running); }, [b]);

  // While one runs, look again every two seconds; then refresh the list and the warnings.
  useEffect(() => {
    if (!running) return;
    let live = true;
    const t = setInterval(() => {
      api.get<HealthReport>(`/api/w/${ws}/health`, { fresh: true }).then(({ backup }) => {
        if (!live || !backup || backup.running) return;
        live = false;
        setRunning(false);
        if (asked.current) toast(backup.lastError ? 'The backup failed: ' + backup.lastError.message : 'Backup finished and checked');
        asked.current = false;
        invalidate();
      }, () => undefined);
    }, 2000);
    return () => { live = false; clearInterval(t); };
  }, [running, ws, toast, invalidate]);

  const start = async (useFolder: boolean) => {
    setStarting(true);
    try {
      await api.query<HealthReport>(`/api/w/${ws}/health/backup`, { useFolder });
      asked.current = true;
      setRunning(true);
    } catch (e) {
      toast('The backup could not start: ' + (e instanceof Error ? e.message : 'unknown error'));
    } finally {
      setStarting(false);
    }
  };
  const remove = async (x: BackupEntry) => {
    const only = list.data?.length === 1 ? ' It is the only backup there is.' : '';
    if (!await confirm.ask(`Delete the backup from ${dateOf(x.at)}?${only} This cannot be undone. Your studio itself is not changed.`)) return;
    setDeleting(x.name);
    try {
      await api.query<BackupEntry[]>(`/api/w/${ws}/health/backups/delete`, { name: x.name });
      toast('Backup deleted');
      heading.current?.focus(); // the button that had the focus is gone
    } catch (e) {
      toast(e instanceof Error ? e.message : 'The backup could not be deleted.');
    } finally {
      setDeleting(null);
      invalidate();
    }
  };

  const busy = starting || running;
  return (
    <section className="card stack" aria-labelledby="backups-h" id="backups">
      <h2 id="backups-h" ref={heading} tabIndex={-1}>Backups</h2>
      {health.error && !b ? <ErrorRetry error={health.error} onRetry={health.reload} what="the backups" /> : !b ? <Loading /> : b.state === 'off' ? (
        <p className="muted small">
          Automatic backups are off. Give the studio a second folder, on another disk or computer, and it backs itself up there every night.{' '}
          <a href={GUIDE_URL} target="_blank" rel="noreferrer">How to set up backups</a>
        </p>
      ) : (
        <>
          <p className="muted small">
            Every night the studio makes a backup and checks it. It keeps one for each of the last 7 days and one for each of the 4 weeks before this one.
            Backups you make yourself stay until you delete them.
          </p>
          {b.state === 'missing' && (
            <p className="notice warn">The backup folder is missing. Check that its disk or share is connected, then restart the studio's container.</p>
          )}
          {b.state === 'unmarked' && (
            <p className="notice warn">
              The folder does not hold this studio's backups. Its disk may not be connected: if so, connect it and restart the studio's container.
              If you chose a new folder on purpose, start using it here.
            </p>
          )}
          {b.state === 'ready' && b.lastError && <p className="notice warn">The last backup failed: {b.lastError.message}</p>}
          {b.state !== 'missing' && (
            <div className="row">
              <button type="button" className="btn primary" onClick={() => void start(b.state === 'unmarked')} disabled={busy}>
                {busy ? 'Backing up…' : b.state === 'unmarked' ? 'Use this folder and back up' : 'Back up now'}
              </button>
            </div>
          )}
          {b.state === 'ready' && (list.error && !list.data ? <ErrorRetry error={list.error} onRetry={list.reload} what="the list of backups" />
            : !list.data ? <Loading />
            : !list.data.length ? <p className="muted">No backups yet. The first automatic one is made tonight.</p>
            : (
              <>
                <ul className="backup-list">
                  {list.data.map((x) => (
                    <li key={x.name}>
                      {x.damaged ? (
                        <p className="backup-file"><strong>{dateOf(x.at)}</strong><span className="small">Damaged: it cannot be read or restored</span></p>
                      ) : (
                        <a className="backup-file" href={`/api/w/${ws}/health/backup-file?name=${x.name}`} download aria-label={`Download the backup from ${dateOf(x.at)}, ${sizeOf(x.bytes)}`}>
                          <strong><Icon name="download" size={16} /> {dateOf(x.at)}</strong>
                          <span className="muted small">
                            {x.trigger === 'schedule' ? 'Automatic' : 'Manual'} · {sizeOf(x.bytes)} · {count(x.projects, 'project')}, {count(x.items, 'item')}
                            {x.missingArtwork > 0 && ` · ${count(x.missingArtwork, 'artwork file')} missing`}
                          </span>
                        </a>
                      )}
                      <button type="button" className="btn small danger" onClick={() => void remove(x)} disabled={busy || deleting !== null} aria-label={`Delete the backup from ${dateOf(x.at)}`}>
                        {deleting === x.name ? 'Deleting…' : 'Delete'}
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="muted small">
                  Choose a backup to download it as a ZIP. Keep it private: it is not encrypted, and it holds all your work and your password as a one-way hash.
                  Backups share their artwork on the disk, so together they take less room than the sizes suggest.{' '}
                  <a href={GUIDE_URL.replace('automatic-backups', 'restore-a-backup')} target="_blank" rel="noreferrer">How to restore a backup</a>
                </p>
              </>
            ))}
        </>
      )}
      {confirm.element}
    </section>
  );
}
