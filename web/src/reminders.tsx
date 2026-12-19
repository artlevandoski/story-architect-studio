import { useCallback, useEffect, useRef, useState } from 'react';
import { useStudio } from './data';
import { api, ApiFailure } from './api';
import { newId } from '../../shared/ids';
import type { DueReminder } from '../../shared/types';
import { Icon, formatDate } from './ui';
import iconUrl from '../../brand/icon.png';

const POLL_MS = 60_000;
/** Missed reminders stay visible for this long after they were due. */
const LOOKBACK_MS = 12 * 3_600_000;
const NOTIFIED_KEY = 'sas.notifiedReminders';

export type NotificationState = 'unsupported' | 'default' | 'granted' | 'denied';
export const notificationState = (): NotificationState =>
  typeof Notification === 'undefined' ? 'unsupported' : (Notification.permission as NotificationState);

/** Keys already shown as device notifications, so retries and polls never alert twice. */
function notifiedKeys(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(NOTIFIED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}
function rememberNotified(keys: Set<string>) {
  localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...keys].slice(-300)));
}

function when(r: DueReminder): string {
  if (r.allDay) return formatDate(r.startDate!, { weekday: 'short', month: 'short', day: 'numeric' }) + ' · all day';
  return new Date(r.startAt!).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * In-app reminders. They are checked every minute while the studio is open and
 * whenever it regains focus. With permission, each one is also shown once as a
 * device notification. Nothing is delivered while the browser is closed.
 */
export function ReminderTray() {
  const { ws, version } = useStudio();
  const [due, setDue] = useState<DueReminder[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(true);
  const keys = useRef(new Map<string, string>());

  const load = useCallback(() => {
    const now = Date.now();
    const qs = `from=${new Date(now - LOOKBACK_MS).toISOString()}&to=${new Date(now + 30_000).toISOString()}`;
    api.get<DueReminder[]>(`/api/w/${ws}/reminders?${qs}`).then((list) => {
      setDue((prev) => {
        if (list.some((r) => !prev.some((p) => p.key === r.key))) setOpen(true);
        return list;
      });
      notify(list);
    }, () => { /* offline or server busy: try again on the next poll */ });
  }, [ws]);

  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [load, version]);

  const act = async (r: DueReminder, action: 'dismiss' | 'snooze', minutes?: number) => {
    setBusy(r.key);
    setError('');
    // One key per action on this reminder, reused if the same action is retried.
    const k = `${r.key}|${action}|${minutes ?? ''}`;
    if (!keys.current.has(k)) keys.current.set(k, newId());
    try {
      await api.write('POST', `/api/w/${ws}/reminders/state`, { key: r.key, action, minutes }, keys.current.get(k)!);
      keys.current.delete(k);
      setDue((list) => list.filter((x) => x.key !== r.key));
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : 'The reminder could not be updated.');
    } finally {
      setBusy(null);
    }
  };

  if (!due.length) return null;
  return (
    <section className={'reminder-tray' + (open ? '' : ' collapsed')} aria-label="Reminders" aria-live="polite">
      <header className="row tight">
        <Icon name="bell" size={18} />
        <h2>{due.length} {due.length === 1 ? 'reminder' : 'reminders'}</h2>
        <button type="button" className="btn small" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Hide' : 'Show'}</button>
      </header>
      {open && (
        <ul>
          {due.map((r) => (
            <li key={r.key}>
              <p className="reminder-title">{r.title}</p>
              <p className="muted small">{when(r)}{r.snoozed ? ' · snoozed' : ''}</p>
              <div className="row tight wrap">
                <button type="button" className="btn small" disabled={busy === r.key} onClick={() => act(r, 'dismiss')}>Dismiss</button>
                <button type="button" className="btn small" disabled={busy === r.key} onClick={() => act(r, 'snooze', 10)}>Snooze 10 min</button>
                <button type="button" className="btn small" disabled={busy === r.key} onClick={() => act(r, 'snooze', 60)}>Snooze 1 hour</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="save-error" role="alert">{error}</p>}
    </section>
  );
}

function notify(list: DueReminder[]) {
  if (notificationState() !== 'granted') return;
  const shown = notifiedKeys();
  let changed = false;
  for (const r of list) {
    // A snooze shows again once, under its own key.
    const id = r.snoozed ? `${r.key}@${r.fireAt}` : r.key;
    if (shown.has(id)) continue;
    try {
      new Notification(r.title, { body: when(r), tag: id, icon: iconUrl });
    } catch {
      return; // some browsers only allow notifications from a service worker
    }
    shown.add(id);
    changed = true;
  }
  if (changed) rememberNotified(shown);
}

/** Settings section for device notifications, with honest limits. */
export function ReminderSettings() {
  const [state, setState] = useState<NotificationState>(notificationState);
  const ask = async () => {
    if (typeof Notification === 'undefined') return;
    setState((await Notification.requestPermission()) as NotificationState);
  };
  return (
    <section className="card stack">
      <h2>Reminders</h2>
      <p className="muted small">
        Reminders appear in the studio while it is open in a browser tab. If the browser is closed, nothing is delivered;
        reminders missed in the last 12 hours appear when you come back. Dismissing or snoozing applies on every device.
      </p>
      {state === 'unsupported' && <p>This browser cannot show device notifications. Reminders still appear in the studio.</p>}
      {state === 'default' && (
        <>
          <p>Device notifications are off. Turn them on to also get an alert while the studio is in another tab.</p>
          <button type="button" className="btn" onClick={ask}>Allow device notifications</button>
        </>
      )}
      {state === 'granted' && <p>Device notifications are on for this browser. Each reminder is shown once.</p>}
      {state === 'denied' && (
        <p>Device notifications are blocked for this site in your browser settings. Reminders still appear in the studio while it is open.</p>
      )}
    </section>
  );
}
