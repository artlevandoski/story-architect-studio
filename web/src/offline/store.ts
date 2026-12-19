import type { OutboxEntry, OutboxStorage } from './outbox';

/**
 * Device storage for personal devices: the outbox and saved copies of what the
 * studio last showed, so it opens offline. Restricted devices never open it.
 * Versioned separately from the app and the database (UPGRADE_POLICY.md).
 */
const DB_NAME = 'sas-device';
const DB_VERSION = 1;
const OUTBOX = 'outbox';
const READS = 'reads';
const MAX_READS = 300;

export interface SavedRead { key: string; data: unknown; at: number }

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { keyPath: 'key' });
        if (!db.objectStoreNames.contains(READS)) db.createObjectStore(READS, { keyPath: 'key' }).createIndex('at', 'at');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opening = null; reject(req.error); };
      req.onblocked = () => { opening = null; reject(new Error('Device storage is busy in another tab.')); };
    });
  }
  return opening;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export function deviceOutboxStorage(): OutboxStorage {
  return {
    all: () => run<OutboxEntry[]>(OUTBOX, 'readonly', (s) => s.getAll()),
    put: (e) => run(OUTBOX, 'readwrite', (s) => { s.put(e); }),
    remove: (k) => run(OUTBOX, 'readwrite', (s) => { s.delete(k); }),
  };
}

export const savedReads = {
  get: (key: string) => run<SavedRead | undefined>(READS, 'readonly', (s) => s.get(key)),
  async put(key: string, data: unknown) {
    await run(READS, 'readwrite', (s) => { s.put({ key, data, at: Date.now() }); });
    // Keep the newest few hundred copies.
    if (Math.random() < 0.05) {
      const count = await run<number>(READS, 'readonly', (s) => s.count());
      if (count > MAX_READS) {
        await run(READS, 'readwrite', (s) => {
          let extra = count - MAX_READS;
          s.index('at').openCursor().onsuccess = (ev) => {
            const cur = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
            if (cur && extra-- > 0) { cur.delete(); cur.continue(); }
          };
        });
      }
    }
  },
  clear: () => run(READS, 'readwrite', (s) => { s.clear(); }),
};

/** Removes everything this app stored on the device (sign-out, switching to restricted). */
export async function wipeDeviceStorage(): Promise<void> {
  try {
    const db = await open();
    db.close();
  } catch { /* never opened */ }
  opening = null;
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}
