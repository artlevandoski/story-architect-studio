import { useSyncExternalStore } from 'react';
import { connection } from '../api';
import { useStudio } from '../data';
import { outbox } from './engine';
import type { OutboxEntry } from './outbox';
import type { Task } from '../../../shared/types';

export function useOutboxEntries(): OutboxEntry[] {
  const { ws, session } = useStudio();
  const all = useSyncExternalStore((fn) => outbox.subscribe(fn), () => outbox.list());
  return all.filter((e) => e.ws === ws && e.userId === session.user.id);
}

export function useConnection() {
  const reachable = useSyncExternalStore((fn) => { connection.listeners.add(fn); return () => { connection.listeners.delete(fn); }; }, () => connection.reachable);
  const savedSince = useSyncExternalStore((fn) => { connection.listeners.add(fn); return () => { connection.listeners.delete(fn); }; }, () => connection.showingSavedSince);
  const signedOut = useSyncExternalStore((fn) => { connection.listeners.add(fn); return () => { connection.listeners.delete(fn); }; }, () => connection.signedOut);
  return { reachable, savedSince, signedOut };
}

/**
 * A queued completion for this task (or this occurrence), so the checkbox shows
 * the person's choice before it has reached the studio.
 */
export function usePendingDone(task: Task, occurrence: string | null): boolean | undefined {
  const entries = useOutboxEntries();
  let pending: boolean | undefined;
  for (const e of entries) {
    if (occurrence && e.path === `/tasks/${task.id}/occurrences` && e.body.date === occurrence) pending = e.body.done === true;
    if (!occurrence && e.path === `/tasks/${task.id}` && typeof e.body.completed === 'boolean') pending = e.body.completed;
  }
  return pending;
}

