import { api, setReadCache } from '../api';
import { deviceProfile } from '../device';
import { newId } from '../../../shared/ids';
import { Outbox, memoryStorage, type FlushResult, type OutboxEntry } from './outbox';
import { deviceOutboxStorage, savedReads } from './store';

/**
 * One outbox per page. Personal devices keep it in IndexedDB so queued changes
 * survive a closed tab or a restart; restricted devices keep it in memory only.
 */
const personal = deviceProfile() === 'personal' && typeof indexedDB !== 'undefined';

export const outbox = new Outbox(
  personal ? deviceOutboxStorage() : memoryStorage(),
  (e: OutboxEntry) => api.write(e.method, `/api/w/${e.ws}${e.path}`, e.body, e.key),
);

// Other tabs of the same studio share the stored outbox. Only local actions are
// announced; a tab that reloads because of a message stays quiet, so tabs never
// echo each other.
const channel = personal && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sas-outbox') : null;
if (channel) channel.onmessage = () => { void outbox.load(); };
const announce = () => channel?.postMessage('changed');

export async function queueChange(input: Omit<OutboxEntry, 'v' | 'createdAt' | 'attempts' | 'nextAt' | 'status'>) {
  await outbox.add(input);
  announce();
}
export async function retryChange(key: string) { await outbox.retry(key); announce(); }
export async function discardChange(key: string) { await outbox.discard(key); announce(); }
export async function applyMyChange(key: string) { await outbox.applyMine(key, newId()); announce(); }

/** Saved copies of reads, so a personal device opens offline. Restricted devices keep none. */
export function initDeviceStorage() {
  setReadCache(personal ? { get: savedReads.get, put: savedReads.put } : null);
  if (personal) void outbox.load();
}

/**
 * Sends what is due. Across tabs only one sends at a time (Web Locks); the
 * idempotency keys make an overlap harmless anyway.
 */
export async function flushOutbox(scope: { ws: string; userId: string }, force = false): Promise<FlushResult> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  const result = !locks
    ? await outbox.flush(scope, force)
    : (await locks.request('sas-outbox', { ifAvailable: true }, async (lock) => (lock ? outbox.flush(scope, force) : null)))
      ?? { sent: 0, stoppedBy: 'busy' as const };
  if (result.stoppedBy !== 'busy' || result.sent) announce();
  return result;
}

export const devicePersonal = personal;
