import { ownerSignOut } from './ownerSignIn';
import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useStudio } from './data';
import { chooseProfile, clearContentKeys, deviceProfile, profileChosen, setPendingSends } from './device';
import { wipeDeviceStorage } from './offline/store';
import { applyMyChange, discardChange, flushOutbox, retryChange } from './offline/engine';
import { conflictRows, type OutboxEntry } from './offline/outbox';
import { Dialog, Icon, formatDate, useConfirm } from './ui';
import type { SyncPage } from '../../shared/types';
import { useConnection, useOutboxEntries } from './offline/hooks';

const FLUSH_MS = 15_000;
const FEED_MS = 20_000;

/**
 * Keeps this device in step with the studio:
 *  - sends the outbox when the connection returns, on focus and every 15 s;
 *  - follows the change feed every 20 s (and on focus) and refreshes the views
 *    when another device changed something; a reset reloads everything.
 */
export function SyncEngine() {
  const { ws, session, invalidate } = useStudio();
  const cursor = useRef<number | null>(null);
  const entries = useOutboxEntries();
  const { reachable, signedOut } = useConnection();

  useEffect(() => { setPendingSends(entries.length); }, [entries.length]);

  useEffect(() => {
    const scope = { ws, userId: session.user.id };
    let stopped = false;
    const send = async (force = false) => {
      // While the device itself reports no network, trying only lengthens the
      // backoff, so the first try after reconnecting would wait minutes.
      if (navigator.onLine === false) return;
      const r = await flushOutbox(scope, force);
      if (r.sent && !stopped) invalidate();
    };
    const follow = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        let more = true;
        let changed = false;
        while (more && !stopped) {
          const page = await api.get<SyncPage>(`/api/w/${ws}/sync${cursor.current === null ? '' : `?after=${cursor.current}`}`, { fresh: true });
          if (page.reset && cursor.current !== null) changed = true;
          if (page.changes.length) changed = true;
          cursor.current = page.cursor;
          more = page.more;
        }
        if (changed && !stopped) invalidate();
      } catch { /* offline: the connection indicator already says so */ }
    };
    const wake = () => { void send(true); void follow(); };
    // Phones resume a tab without focus or online events: treat becoming
    // visible as a fresh chance too.
    const visible = () => { if (document.visibilityState === 'visible') wake(); };
    // Opening the studio is a fresh chance: ignore any backoff left from
    // before (it is saved with the outbox on personal devices).
    void send(true);
    void follow();
    const a = setInterval(() => void send(), FLUSH_MS);
    const b = setInterval(() => void follow(), FEED_MS);
    addEventListener('online', wake);
    addEventListener('focus', wake);
    document.addEventListener('visibilitychange', visible);
    return () => {
      stopped = true;
      clearInterval(a);
      clearInterval(b);
      removeEventListener('online', wake);
      removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [ws, session.user.id, invalidate]);

  // Back online after showing saved copies: send, then show live data again.
  const was = useRef(reachable);
  useEffect(() => {
    if (reachable && !was.current) {
      void flushOutbox({ ws, userId: session.user.id }, true).then(() => invalidate());
    }
    was.current = reachable;
  }, [reachable, ws, session.user.id, invalidate]);

  // Signed in again (often in another tab): send what waited, show live data.
  const wasOut = useRef(signedOut);
  useEffect(() => {
    if (!signedOut && wasOut.current) {
      void flushOutbox({ ws, userId: session.user.id }, true).then(() => invalidate());
    }
    wasOut.current = signedOut;
  }, [signedOut, ws, session.user.id, invalidate]);

  return null;
}

/**
 * Signing in again needs a full page visit, because Access shows its own login
 * page. On a restricted device, changes still waiting live only in this tab,
 * so the login opens in a new tab and this one keeps them; elsewhere the page
 * simply reloads (personal devices keep the outbox and drafts on disk).
 */
export function signInAgain(waiting: number) {
  if (deviceProfile() !== 'personal' && waiting > 0) window.open('/', '_blank', 'noopener');
  else location.reload();
}

const time = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** Always-visible sync state; opens the details. */
export function SyncStatus() {
  const entries = useOutboxEntries();
  const { reachable, savedSince, signedOut } = useConnection();
  const [open, setOpen] = useState(false);
  const attention = entries.filter((e) => e.status === 'failed' || e.status === 'conflict').length;
  const sending = entries.some((e) => e.status === 'sending');
  const waiting = entries.length - attention;
  let label: string, icon: string, tone: string;
  if (signedOut) { label = 'Sign in again'; icon = 'alert'; tone = 'warn'; }
  else if (attention) { label = `${attention} need${attention === 1 ? 's' : ''} attention`; icon = 'alert'; tone = 'warn'; }
  else if (!reachable) { label = waiting ? `Offline · ${waiting} waiting` : savedSince ? 'Offline · saved copy' : 'Offline'; icon = 'offline'; tone = 'off'; }
  else if (sending) { label = 'Sending…'; icon = 'cloud'; tone = 'busy'; }
  else if (waiting) { label = `${waiting} waiting to send`; icon = 'cloud'; tone = 'busy'; }
  else { label = 'All changes saved'; icon = 'cloud'; tone = 'ok'; }
  return (
    <>
      <button type="button" className={'sync-status ' + tone} onClick={() => setOpen(true)} aria-label={`Sync: ${label}. Open details`}>
        <Icon name={icon} size={18} /><span className="sync-label">{label}</span>
      </button>
      {!reachable && savedSince && <span className="sr-only" role="status">Offline. Showing what this device saved at {time(savedSince)}.</span>}
      <Dialog open={open} title="Sync" onClose={() => setOpen(false)}>
        {open && <SyncPanel entries={entries} reachable={reachable} savedSince={savedSince} signedOut={signedOut} />}
      </Dialog>
    </>
  );
}

function SyncPanel({ entries, reachable, savedSince, signedOut }: { entries: OutboxEntry[]; reachable: boolean; savedSince: number | null; signedOut: boolean }) {
  const { ws, session, invalidate } = useStudio();
  const confirm = useConfirm();
  const personal = deviceProfile() === 'personal';
  const sendNow = () => flushOutbox({ ws, userId: session.user.id }, true).then((r) => { if (r.sent) invalidate(); });
  return (
    <div className="stack sync-panel">
      {signedOut && (
        <div className="notice warn" role="alert">
          <p><strong>Your sign-in has expired.</strong> {entries.length
            ? (personal
              ? 'Changes waiting on this device are kept and will be sent after you sign in.'
              : 'Sign-in opens in a new tab so the changes waiting here are kept. Come back to this tab afterwards.')
            : 'Sign in again to keep working.'}</p>
          <button type="button" className="btn primary" onClick={() => signInAgain(entries.length)}>Sign in again</button>
        </div>
      )}
      <p>
        {signedOut ? 'The studio is reachable, but needs you to sign in.' : reachable ? 'Connected to the studio.' : 'The studio cannot be reached right now.'}
        {!reachable && savedSince && ` Showing what this device saved at ${time(savedSince)}.`}
      </p>
      <p className="muted small">
        {personal
          ? 'This is a personal device: changes made offline are kept here until they are sent, even if you close the browser.'
          : 'This is a restricted device: nothing is kept after you close the tab, and the studio warns you before you leave with unsent changes.'}
      </p>
      {entries.length === 0 ? <p>Every change on this device has reached the studio.</p> : (
        <ul className="outbox">
          {entries.map((e) => (
            <li key={e.key} className={'outbox-entry ' + e.status}>
              <p className="outbox-label"><strong>{e.label}</strong></p>
              <p className="muted small">
                {{ queued: 'Waiting to send', sending: 'Sending…', failed: 'Not accepted', conflict: 'Changed elsewhere first' }[e.status]}
                {' · made '}{time(e.createdAt)}{e.attempts > 0 && e.status === 'queued' ? ` · ${e.attempts} ${e.attempts === 1 ? 'try' : 'tries'}` : ''}
              </p>
              {e.error && e.status !== 'conflict' && <p className="small">{e.error}</p>}
              {e.status === 'conflict' && <ConflictView entry={e} />}
              <div className="row tight wrap">
                {e.status === 'conflict' ? (
                  <>
                    <button type="button" className="btn small" onClick={async () => { await discardChange(e.key); invalidate(); }}>Keep the studio's version</button>
                    <button type="button" className="btn small primary" onClick={async () => { await applyMyChange(e.key); await sendNow(); }}>Apply my change</button>
                  </>
                ) : (
                  <>
                    {e.status !== 'sending' && <button type="button" className="btn small" onClick={async () => { await retryChange(e.key); await sendNow(); }}>Send now</button>}
                    <button type="button" className="btn small" onClick={async () => {
                      if (await confirm.ask(`Discard “${e.label}”? It has not reached the studio and cannot be recovered.`)) await discardChange(e.key);
                    }}>Discard</button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {confirm.element}
    </div>
  );
}

const FIELD_LABELS: Record<string, string> = {
  dueDate: 'Due date', completed: 'Done', title: 'Title', startAt: 'Starts', endAt: 'Ends', startDate: 'First day', endDate: 'End',
  priority: 'Priority', projectId: 'Project', done: 'Done', date: 'Occurrence', recurrence: 'Repeats',
};
const show = (v: unknown) => v === null || v === undefined || v === '' ? '—' : typeof v === 'boolean' ? (v ? 'Yes' : 'No')
  : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? formatDate(v, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : String(v);

function ConflictView({ entry }: { entry: OutboxEntry }) {
  const rows = conflictRows(entry);
  return (
    <table className="conflict-table">
      <caption className="sr-only">Your change compared with the studio's current version</caption>
      <thead><tr><th scope="col">Field</th><th scope="col">Your change</th><th scope="col">In the studio now</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.field}><th scope="row">{FIELD_LABELS[r.field] ?? r.field}</th><td>{show(r.mine)}</td><td>{show(r.current)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

/** First visit in a browser: ask whether it is the person's own device. */
export function DeviceChoice() {
  const [chosen, setChosen] = useState(profileChosen);
  if (chosen) return null;
  const pick = (p: 'personal' | 'restricted') => {
    chooseProfile(p);
    setChosen(true);
    location.reload();
  };
  return (
    <section className="card device-choice" aria-labelledby="device-h">
      <h2 id="device-h">Is this your own device?</h2>
      <p className="muted small">
        On your own phone or computer the studio keeps unsent ideas and a copy of your work so it opens offline.
        On a work or shared computer it keeps nothing after you close the tab. You can change this in Settings.
      </p>
      <div className="row tight wrap">
        <button type="button" className="btn primary" onClick={() => pick('personal')}>Yes, my own device</button>
        <button type="button" className="btn" onClick={() => pick('restricted')}>No, work or shared</button>
      </div>
    </section>
  );
}

/**
 * Settings: this device's profile and signing out. Switching profile or
 * signing out removes every saved copy and draft from the device; unsent
 * changes must be sent or discarded first so nothing is lost silently.
 */
export function DeviceSettings() {
  const { session } = useStudio();
  const entries = useOutboxEntries();
  const confirm = useConfirm();
  const profile = deviceProfile();
  const [busy, setBusy] = useState(false);
  const blocked = entries.length > 0;
  const canSignOut = !!session.signOutUrl || session.identity === 'owner';
  const switchTo = async (p: 'personal' | 'restricted') => {
    if (p === 'restricted' && !(await confirm.ask('Remove the saved copy and drafts from this device and stop keeping them?'))) return;
    setBusy(true);
    await wipeDeviceStorage();
    clearContentKeys();
    chooseProfile(p);
    location.reload();
  };
  const signOut = async () => {
    if (!canSignOut) return;
    if (!(await confirm.ask('Sign out and remove this studio\'s saved copy and drafts from this device?'))) return;
    setBusy(true);
    await wipeDeviceStorage();
    clearContentKeys();
    if (session.identity === 'owner') { await ownerSignOut(); location.assign('/'); } else location.assign(session.signOutUrl!);
  };
  return (
    <section className="card stack" aria-labelledby="device-settings-h">
      <h2 id="device-settings-h">This device</h2>
      <p>
        This browser is set up as a <strong>{profile === 'personal' ? 'personal device' : 'restricted device'}</strong>
        {profileChosen() ? '.' : ' (the default until you choose).'}
      </p>
      <p className="muted small">
        {profile === 'personal'
          ? 'Unsent ideas, queued changes and a copy of what you last saw are kept here, so the studio opens and captures offline.'
          : 'Nothing is kept after the tab closes. Use this on work or shared computers. The studio warns before you leave with unsent work.'}
      </p>
      {blocked && <p className="small" role="status">{entries.length} {entries.length === 1 ? 'change has' : 'changes have'} not reached the studio yet. Send or discard {entries.length === 1 ? 'it' : 'them'} (Sync, at the top) before changing this or signing out.</p>}
      <div className="row tight wrap">
        {profile === 'personal'
          ? <button type="button" className="btn" disabled={blocked || busy} onClick={() => switchTo('restricted')}>Make this a restricted device</button>
          : <button type="button" className="btn" disabled={blocked || busy} onClick={() => switchTo('personal')}>This is my own device</button>}
        {canSignOut && <button type="button" className="btn danger" disabled={blocked || busy} onClick={signOut}>Sign out</button>}
      </div>
      {confirm.element}
    </section>
  );
}
