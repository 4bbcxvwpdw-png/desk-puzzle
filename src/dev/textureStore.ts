/**
 * ══════════════════════════════════════════════════════════════════
 * DEV: Asset Studio texture overrides — IndexedDB persistence
 * ══════════════════════════════════════════════════════════════════
 * Textures are far too big for localStorage, so the Asset Studio persists dev
 * texture/normal/roughness/HDRI overrides in IndexedDB (db `desk-puzzle-assets`,
 * store `textures`). Records are keyed `<surface>.<type>` (e.g. `desk.color`)
 * and `env` for the HDRI, each holding the raw Blob plus optional repeat /
 * intensity metadata.
 *
 * On BOTH studio load and DEV game boot, `applyDevTextureOverrides` reads every
 * record, mints object URLs, and paints them over the procedural surfaces —
 * winning over the shipped textures.json (see ThreeSceneRenderer.mount).
 *
 * DEV-ONLY: imported dynamically behind `import.meta.env.DEV`, so it never ships.
 */
import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import type { DeskRefs } from '../render/three/DeskEnvironment';
import {
  TEXTURE_SURFACES,
  applyTextureSet,
  defaultRepeatOf,
} from '../render/three/textureDropIn';

const DB_NAME = 'desk-puzzle-assets';
const STORE = 'textures';
const DB_VERSION = 1;

export type TextureType = 'color' | 'normal' | 'roughness';

/** One stored override: the raw file + optional per-surface metadata. */
export interface TexRecord {
  blob: Blob;
  /** Per-surface UV repeat (color/normal/roughness carry the same value). */
  repeat?: [number, number];
  /** HDRI environment intensity (only meaningful for the `env` record). */
  intensity?: number;
}

export const surfaceKey = (surface: string, type: TextureType): string => `${surface}.${type}`;
export const ENV_KEY = 'env';

// ── minimal promise wrapper ──────────────────────────────────────────
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export function putRecord(key: string, rec: TexRecord): Promise<IDBValidKey> {
  return tx('readwrite', (s) => s.put(rec, key));
}
export function getRecord(key: string): Promise<TexRecord | undefined> {
  return tx('readonly', (s) => s.get(key) as IDBRequest<TexRecord | undefined>);
}
export function deleteRecord(key: string): Promise<undefined> {
  return tx('readwrite', (s) => s.delete(key) as IDBRequest<undefined>);
}

/** Read every stored override as a Map keyed by record key. */
export async function allRecords(): Promise<Map<string, TexRecord>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const out = new Map<string, TexRecord>();
    const t = db.transaction(STORE, 'readonly');
    const store = t.objectStore(STORE);
    const cursorReq = store.openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        out.set(String(cursor.key), cursor.value as TexRecord);
        cursor.continue();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
    t.oncomplete = () => {
      db.close();
      resolve(out);
    };
  });
}

/**
 * Apply every stored IndexedDB override to the live scene: paint each surface's
 * color/normal/roughness maps (object URLs) and, if an `env` record exists, set
 * the HDRI environment. Safe to call repeatedly (studio load + game boot).
 */
export async function applyDevTextureOverrides(refs: DeskRefs, scene: THREE.Scene): Promise<void> {
  let records: Map<string, TexRecord>;
  try {
    records = await allRecords();
  } catch {
    return; // no IndexedDB / private mode — nothing to apply
  }
  if (records.size === 0) return;

  for (const surf of TEXTURE_SURFACES) {
    const mats = refs.surfaces.get(surf.id);
    if (!mats) continue;
    const color = records.get(surfaceKey(surf.id, 'color'));
    const normal = records.get(surfaceKey(surf.id, 'normal'));
    const roughness = records.get(surfaceKey(surf.id, 'roughness'));
    if (!color && !normal && !roughness) continue;
    const repeat = color?.repeat ?? normal?.repeat ?? roughness?.repeat ?? defaultRepeatOf(surf.id);
    applyTextureSet(mats, {
      color: color ? URL.createObjectURL(color.blob) : undefined,
      normal: normal ? URL.createObjectURL(normal.blob) : undefined,
      roughness: roughness ? URL.createObjectURL(roughness.blob) : undefined,
      repeat,
    });
  }

  const env = records.get(ENV_KEY);
  if (env) {
    try {
      const url = URL.createObjectURL(env.blob);
      const tex = await new RGBELoader().loadAsync(url);
      tex.mapping = THREE.EquirectangularReflectionMapping;
      scene.environment = tex;
      if (env.intensity !== undefined && 'environmentIntensity' in scene) {
        (scene as unknown as { environmentIntensity: number }).environmentIntensity = env.intensity;
      }
    } catch (e) {
      console.warn('[textures] dev env override failed to load', e);
    }
  }
}
