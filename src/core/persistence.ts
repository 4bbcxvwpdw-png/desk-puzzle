/**
 * localStorage persistence — one save slot per puzzle case id, so
 * publishing a new daily case never collides with yesterday's save.
 * A refresh mid-game resumes exactly where the player left off.
 */
import type { GameSnapshot } from './game';

const KEY_PREFIX = 'desk-puzzle:';
const STICKY_PREFIX = `${KEY_PREFIX}sticky-homes:v1:`;
export type StickyHomes = Record<string, { u: number; v: number }>;

export function saveStickyHomes(caseId: string, homes: StickyHomes): void {
  try { localStorage.setItem(STICKY_PREFIX + caseId, JSON.stringify(homes)); } catch { /* optional */ }
}

export function loadStickyHomes(caseId: string): StickyHomes {
  try {
    const value = JSON.parse(localStorage.getItem(STICKY_PREFIX + caseId) ?? '{}') as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: StickyHomes = {};
    for (const [id, p] of Object.entries(value)) {
      if (!p || typeof p !== 'object') continue;
      const { u, v } = p as { u?: unknown; v?: unknown };
      if (typeof u === 'number' && Number.isFinite(u) && u >= 0 && u <= 1 &&
          typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) out[id] = { u, v };
    }
    return out;
  } catch { return {}; }
}

export function saveProgress(s: GameSnapshot): void {
  try {
    localStorage.setItem(KEY_PREFIX + s.caseId, JSON.stringify(s));
  } catch {
    // Private browsing / quota — the game just runs without persistence.
  }
}

export function loadProgress(caseId: string): GameSnapshot | null {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + caseId);
    if (!raw) return null;
    const s = JSON.parse(raw) as GameSnapshot;
    // Only the current 4-box × 4-slot grid shape is accepted. Older saves
    // (flat `staged` list, or variable-length boxes) fail here → fresh game.
    const validGrid =
      Array.isArray(s.staging) &&
      s.staging.length === 4 &&
      s.staging.every(
        (box) =>
          Array.isArray(box) &&
          box.length === 4 &&
          box.every((c) => c === null || typeof c === 'string'),
      );
    if (s.caseId !== caseId || !validGrid || !Array.isArray(s.solved)) {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function clearProgress(caseId: string): void {
  try {
    localStorage.removeItem(KEY_PREFIX + caseId);
  } catch {
    /* ignore */
  }
}
