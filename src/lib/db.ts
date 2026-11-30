import type { AttachmentMeta, Folder, Kind, Note } from './types';

const DB_NAME = 'permanotes';
const DB_VERSION = 1;
export const STORES = ['folders', 'notes', 'attachments', 'blobs', 'kv'] as const;
type Store = typeof STORES[number];

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, s === 'blobs' || s === 'kv' ? undefined : { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(`Could not open the local database: ${req.error?.message ?? 'unknown error'}`));
    req.onblocked = () => reject(new Error('The local database is blocked by another open PermaNotes window. Close other windows and reload.'));
  });
  return dbp;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

async function tx(store: Store, mode: IDBTransactionMode) {
  const db = await open();
  return db.transaction(store, mode).objectStore(store);
}

export async function getAll<T>(store: Store): Promise<T[]> {
  return wrap((await tx(store, 'readonly')).getAll()) as Promise<T[]>;
}

export async function get<T>(store: Store, key: string): Promise<T | undefined> {
  return wrap((await tx(store, 'readonly')).get(key)) as Promise<T | undefined>;
}

export async function putMany(store: Kind, items: (Folder | Note | AttachmentMeta)[]): Promise<void> {
  if (!items.length) return;
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    const s = t.objectStore(store);
    for (const it of items) s.put(it);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error ?? new Error(`Saving to ${store} failed`));
    t.onabort = () => reject(t.error ?? new Error(`Saving to ${store} was aborted (disk full?)`));
  });
}

export async function del(store: Store, key: string): Promise<void> {
  await wrap((await tx(store, 'readwrite')).delete(key));
}

// Stored as raw bytes, not as a Blob: iPhone Safari can lose the contents of Blobs kept in IndexedDB
// (they read back empty or throw "WebKitBlobResource error"), which broke attachment uploads in 1.0.14.
type StoredBytes = { pnBytes: ArrayBuffer; type: string };
const isStoredBytes = (v: unknown): v is StoredBytes => !!v && typeof v === 'object' && (v as StoredBytes).pnBytes instanceof ArrayBuffer;

export async function putBlob(id: string, blob: Blob): Promise<void> {
  const bytes = await blob.arrayBuffer();
  const v: StoredBytes = { pnBytes: bytes, type: blob.type };
  await wrap((await tx('blobs', 'readwrite')).put(v, id));
}

export async function getBlob(id: string): Promise<Blob | undefined> {
  const v = await wrap((await tx('blobs', 'readonly')).get(id)) as unknown;
  if (v == null) return undefined;
  if (isStoredBytes(v)) return new Blob([v.pnBytes], { type: v.type });
  return v as Blob; // older entries (1.0.14 and earlier)
}

/** The file's bytes, or a clear error if this device's copy can no longer be read. */
export async function getBytes(id: string): Promise<{ bytes: ArrayBuffer; type: string }> {
  const v = await wrap((await tx('blobs', 'readonly')).get(id)) as unknown;
  if (v == null) throw new Error('its file data is missing on this device');
  if (isStoredBytes(v)) return { bytes: v.pnBytes, type: v.type };
  let bytes: ArrayBuffer;
  try { bytes = await (v as Blob).arrayBuffer(); } catch (e) {
    throw new Error(`this device can no longer read its file data (${e instanceof Error ? e.message : String(e)})`);
  }
  if (bytes.byteLength === 0 && (v as Blob).size !== 0) throw new Error('this device can no longer read its file data (it reads back empty)');
  // re-save in the safe format so it can't be lost later
  await wrap((await tx('blobs', 'readwrite')).put({ pnBytes: bytes, type: (v as Blob).type } satisfies StoredBytes, id));
  return { bytes, type: (v as Blob).type };
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return wrap((await tx('kv', 'readonly')).get(key)) as Promise<T | undefined>;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await wrap((await tx('kv', 'readwrite')).put(value, key));
}

export async function requestPersistence(): Promise<void> {
  try { await navigator.storage?.persist?.(); } catch { /* not supported: browser decides */ }
}
