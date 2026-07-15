/**
 * ══════════════════════════════════════════════════════════════════
 * HIGH-RES IMAGE PIPELINE (Round 21)
 * ══════════════════════════════════════════════════════════════════
 * Slide photos are multi-MB — far too big to embed as data URIs in the draft /
 * exported puzzle JSON. Instead:
 *
 *  - The Puzzle Creator stores each dropped image BLOB in IndexedDB (database
 *    `desk-puzzle-images`, store `images`) and writes a token `idb:<key>` into
 *    the draft's `scope.image`.
 *  - "Export Puzzle" pulls the blobs back out, downloads them as real files,
 *    and rewrites the JSON to relative `images/<puzzleId>/<itemId>.<ext>` paths.
 *  - At play time, `resolveImageRef` turns ANY `scope.image` value into a
 *    loadable URL: `idb:` tokens → object URLs (draft test-play + live
 *    preview), data URIs / absolute URLs pass through, and bare relative paths
 *    resolve against `public/puzzles/` (where the exported images folder lives).
 *
 * Everything is promise-based and safe to call in production builds (the game
 * only ever hits the IDB path for `idb:` refs, i.e. dev drafts).
 */

const DB_NAME = 'desk-puzzle-images';
const STORE = 'images';

/** Token prefix marking an IndexedDB-stored image in a draft's scope.image. */
export const IDB_PREFIX = 'idb:';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Store a blob under `key`. Returns the `idb:<key>` token to put in the draft. */
export async function putImage(key: string, blob: Blob): Promise<string> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return IDB_PREFIX + key;
}

/** Fetch a stored blob (null when absent). */
export async function getImage(key: string): Promise<Blob | null> {
  const db = await openDb();
  const blob = await new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return blob;
}

/** Delete a stored blob (no-op when absent). */
export async function deleteImage(key: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** Byte size of a stored blob, or null when absent (editor size warnings). */
export async function imageSize(key: string): Promise<number | null> {
  const blob = await getImage(key);
  return blob ? blob.size : null;
}

// Object-URL cache so repeated resolves of the same token reuse one URL.
const urlCache = new Map<string, string>();

/**
 * Resolve any `scope.image` ref to a loadable URL:
 *  - `idb:<key>` → an object URL for the stored blob (cached), null if missing
 *  - `data:` / `blob:` / `http(s):` / root-absolute `/…` → returned as-is
 *  - anything else (a relative path like `images/week-32/item-3.jpg`) →
 *    resolved under `<BASE_URL>puzzles/`
 */
export async function resolveImageRef(ref: string | undefined): Promise<string | null> {
  if (!ref) return null;
  if (ref.startsWith(IDB_PREFIX)) {
    const cached = urlCache.get(ref);
    if (cached) return cached;
    const blob = await getImage(ref.slice(IDB_PREFIX.length));
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urlCache.set(ref, url);
    return url;
  }
  if (/^(data:|blob:|https?:|\/)/.test(ref)) return ref;
  const base = import.meta.env.BASE_URL;
  return `${base}puzzles/${ref}`;
}

/** File extension for a blob's MIME type (export file naming). */
export function extForBlob(blob: Blob): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
  };
  return map[blob.type] ?? 'png';
}
