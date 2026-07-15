/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: CONTENT — runtime puzzle loading (weekly rotation)
 * ══════════════════════════════════════════════════════════════════
 * Puzzles are served as plain JSON from `public/puzzles/`, so publishing a
 * new weekly puzzle is a data drop — no rebuild, no code change:
 *
 *   public/puzzles/index.json       the registry (current + archive list)
 *   public/puzzles/<id>.json        one PuzzleCase per puzzle
 *
 * `samplePuzzle.ts` is kept as the built-in OFFLINE FALLBACK: if the index
 * fetch fails (offline dev, missing files) the app boots the sample directly.
 *
 * Fetches are relative to the Vite base (`import.meta.env.BASE_URL`) so they
 * resolve correctly on GitHub Pages from any subpath, exactly like the rest of
 * the static build.
 */
import { validateCase, type PuzzleCase } from './types';
import { DESK_SET, zoneCapacities } from './sceneLayout';

/** One entry in the registry — enough to list it and fetch its file. */
export interface PuzzleEntry {
  id: string;
  title: string;
  /** Display date, e.g. "2026-07-07". */
  date: string;
  /** File name under public/puzzles/, e.g. "sample-001.json". */
  file: string;
}

/** The registry: the current puzzle-of-the-week id + every published puzzle. */
export interface PuzzleIndex {
  /** Id of the puzzle shown as "this week". */
  current: string;
  puzzles: PuzzleEntry[];
}

/** localStorage key holding a dev editor draft (test-played via ?puzzle=draft). */
export const DRAFT_KEY = 'desk-puzzle:draft';

const base = import.meta.env.BASE_URL; // "./" in this build

/** Fetch the registry; returns null on any failure (offline, 404, malformed). */
export async function loadIndex(): Promise<PuzzleIndex | null> {
  try {
    const res = await fetch(`${base}puzzles/index.json`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (
      !data ||
      typeof (data as PuzzleIndex).current !== 'string' ||
      !Array.isArray((data as PuzzleIndex).puzzles)
    ) {
      return null;
    }
    return data as PuzzleIndex;
  } catch {
    return null;
  }
}

/** Fetch + validate one puzzle. Throws a readable error on any failure. */
export async function loadPuzzle(entry: PuzzleEntry): Promise<PuzzleCase> {
  let res: Response;
  try {
    res = await fetch(`${base}puzzles/${entry.file}`, { cache: 'no-store' });
  } catch {
    throw new Error(`Could not reach puzzle file "${entry.file}" (network error).`);
  }
  if (!res.ok) {
    throw new Error(`Could not load puzzle "${entry.id}" — ${res.status} ${res.statusText}.`);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Puzzle "${entry.id}" is not valid JSON.`);
  }
  const pc = data as PuzzleCase;
  validateCase(pc, zoneCapacities(DESK_SET)); // throws with the exact problem list
  return pc;
}

/**
 * Read the dev editor draft from localStorage (the ?puzzle=draft test-play
 * path). Returns null if absent, unparseable, or invalid.
 */
export function loadDraftPuzzle(): PuzzleCase | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const pc = JSON.parse(raw) as PuzzleCase;
    validateCase(pc, zoneCapacities(DESK_SET));
    return pc;
  } catch {
    return null;
  }
}
