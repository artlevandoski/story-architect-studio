import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiFailure } from './api';
import { newId } from '../../shared/ids';
import { localDateOf } from '../../shared/dates';
import type { SessionInfo } from '../../shared/types';
import { queueChange } from './offline/engine';

/** Returned by runQueued when the change was kept on this device to send later. */
export const QUEUED = 'queued' as const;

interface Toast { id: number; message: string; action?: { label: string; run: () => void } }

interface Studio {
  session: SessionInfo;
  ws: string;
  /** Increments after every saved change so every view re-reads the one authoritative record. */
  version: number;
  invalidate: () => void;
  toast: (message: string, action?: Toast['action']) => void;
  today: string;
  /** Reads the session again (after the profile picture changes). */
  refreshSession: () => Promise<void>;
}

const StudioCtx = createContext<Studio | null>(null);
export function useStudio(): Studio {
  const s = useContext(StudioCtx);
  if (!s) throw new Error('StudioProvider missing');
  return s;
}

/** Local calendar date, refreshed at midnight and when the tab regains focus. */
function useToday(): string {
  const [today, setToday] = useState(() => localDateOf(new Date()));
  useEffect(() => {
    const check = () => setToday(localDateOf(new Date()));
    const t = setInterval(check, 60_000);
    addEventListener('focus', check);
    return () => { clearInterval(t); removeEventListener('focus', check); };
  }, []);
  return today;
}

export function StudioProvider({ session, refreshSession, children }: { session: SessionInfo; refreshSession: () => Promise<void>; children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const today = useToday();
  const invalidate = useCallback(() => setVersion((v) => v + 1), []);
  const toast = useCallback((message: string, action?: Toast['action']) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, message, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 8000 : 3500);
  }, []);
  const ws = session.workspaces[0]!.id;
  return (
    <StudioCtx.Provider value={{ session, ws, version, invalidate, toast, today, refreshSession }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div className="toast" key={t.id}>
            <span>{t.message}</span>
            {t.action && (
              <button type="button" className="btn small" onClick={() => { t.action!.run(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </StudioCtx.Provider>
  );
}

export interface Resource<T> { data: T | undefined; error: ApiFailure | null; loading: boolean; reload: () => void }

/** Reads a workspace path. Keeps showing the last good data while refreshing. */
export function useResource<T>(path: string | null): Resource<T> {
  const { ws, version } = useStudio();
  const [state, setState] = useState<{ data?: T; error: ApiFailure | null; loading: boolean; key?: string }>({ error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  const full = path ? `/api/w/${ws}${path}` : null;
  useEffect(() => {
    if (!full) return;
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null, data: s.key === full ? s.data : undefined }));
    api.get<T>(full).then(
      (data) => live && setState({ data, error: null, loading: false, key: full }),
      (error: ApiFailure) => live && setState((s) => ({ ...s, error, loading: false })),
    );
    return () => { live = false; };
  }, [full, version, nonce]);
  return { data: state.data, error: state.error, loading: state.loading, reload: () => setNonce((n) => n + 1) };
}

/**
 * Sends one write at a time. While a request is in flight further submissions
 * are ignored. A network or server failure keeps the same Idempotency-Key, so
 * pressing Retry cannot save twice.
 */
export function useWrite() {
  const { ws, invalidate, session, toast } = useStudio();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const inFlight = useRef(false);
  const attempt = useRef<{ key: string; signature: string } | null>(null);

  const run = useCallback(async <T,>(method: string, path: string, body: unknown): Promise<T | undefined> => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setPending(true);
    setError(null);
    const signature = method + path + JSON.stringify(body);
    if (!attempt.current || attempt.current.signature !== signature) attempt.current = { key: newId(), signature };
    try {
      const result = await api.write<T>(method, `/api/w/${ws}${path}`, body, attempt.current.key);
      attempt.current = null;
      invalidate();
      return result;
    } catch (e) {
      const err = e instanceof ApiFailure ? e : new ApiFailure(0, 'error', 'The change could not be saved.');
      if (!err.retryable) attempt.current = null;
      setError(err);
      return undefined;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }, [ws, invalidate]);

  /**
   * Like run, for changes that may wait for a connection (capture, completing
   * and moving tasks, ending a session). If the studio cannot be reached, the
   * change goes to the outbox under the same Idempotency-Key (it may already
   * have arrived; the server then replays instead of saving twice) and
   * QUEUED is returned. Rejections such as conflicts are shown as usual.
   */
  const runQueued = useCallback(async <T,>(method: string, path: string, body: Record<string, unknown>, label: string): Promise<T | typeof QUEUED | undefined> => {
    if (inFlight.current) return undefined;
    const signature = method + path + JSON.stringify(body);
    if (!attempt.current || attempt.current.signature !== signature) attempt.current = { key: newId(), signature };
    const key = attempt.current.key;
    const keep = async (signedOut = false) => {
      await queueChange({ key, ws, userId: session.user.id, method, path, body, label });
      attempt.current = null;
      setError(null);
      toast(signedOut
        ? 'Saved on this device. Sign in again to send it.'
        : 'Saved on this device. It will be sent when the studio is reachable.');
      return QUEUED;
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return keep();
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await api.write<T>(method, `/api/w/${ws}${path}`, body, key);
      attempt.current = null;
      invalidate();
      return result;
    } catch (e) {
      const err = e instanceof ApiFailure ? e : new ApiFailure(0, 'error', 'The change could not be saved.');
      if (err.retryable) return keep();
      // An expired sign-in is not the change's fault: keep it until the
      // person signs in again (the server never saw it).
      if (err.status === 401) return keep(true);
      attempt.current = null;
      setError(err);
      return undefined;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }, [ws, invalidate, session.user.id, toast]);

  return { run, runQueued, pending, error, clearError: () => setError(null) };
}
