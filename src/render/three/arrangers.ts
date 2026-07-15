/**
 * Zone arrangers — given N items, produce N local transforms inside the
 * zone. Pure functions of (index, count), so every zone auto-fits any
 * item count up to its capacity with no hardcoded per-item positions.
 *
 * Local zone space: x right, y up, z toward the camera; [0,0,0] is the
 * zone anchor from sceneLayout.ts. Deterministic jitter (hash of index)
 * keeps the desk looking hand-placed instead of machine-gridded, while
 * staying stable across reloads.
 */
import type { ArrangerKind, ScatterRegion } from '../../content/sceneLayout';
import { hashString, mulberry32 } from './ScreenSurface';

/**
 * Slide-tray geometry, shared with DeskEnvironment.buildSlideTray so the 'row'
 * arranger and the physical tray can never drift apart: SLOTS fine groove ribs
 * at pitch RACK_PITCH. Slot centers sit at (k - (RACK_SLOTS-1)/2) * RACK_PITCH.
 *
 * Round 23: the red slotted box became a molded lab-green groove tray (matches
 * Thirth's reference photos). Slides now stand LANDSCAPE on their long edge,
 * packed edge-on at a TIGHT pitch, so SLOTS jumped 6→10 and PITCH 0.75→0.22.
 */
export const RACK_SLOTS = 10;
export const RACK_PITCH = 0.22;

export interface LocalPlacement {
  position: [number, number, number];
  rotation: [number, number, number];
}

/** Deterministic pseudo-random in [-1, 1] from an integer seed. */
function jitter(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

const ARRANGERS: Record<ArrangerKind, (i: number, n: number) => LocalPlacement> = {
  /** Corkboard: pinned notes in a loose grid (vertical surface). */
  grid: (i, n) => {
    const cols = n <= 4 ? 2 : 3;
    const rows = Math.ceil(n / cols);
    const col = i % cols;
    const row = Math.floor(i / cols);
    const spacingX = 1.6;
    const spacingY = 1.4;
    return {
      position: [
        (col - (cols - 1) / 2) * spacingX + jitter(i) * 0.08,
        ((rows - 1) / 2 - row) * spacingY + jitter(i + 50) * 0.06,
        0,
      ],
      rotation: [0, 0, jitter(i + 9) * 0.09],
    };
  },

  /** Folder documents: OPEN (fanned) placements — the docs slide out past
   *  the folder's edge (local +z; the zone's rotation turns that into
   *  "to the right of the folder" in world space) and hover clearly
   *  ABOVE the folder surfaces so nothing clips. Closed stack is derived
   *  by the renderer (see ThreeSceneRenderer.folderClosedPlacement). */
  fan: (i, n) => {
    const spread = 1.05; // compact enough not to cover neighboring clue zones
    const t = n === 1 ? 0.5 : i / (n - 1);
    const angle = (t - 0.5) * spread;
    const radius = 1.55;
    return {
      position: [Math.sin(angle) * radius, 0.045 + i * 0.012, 0.6 + Math.cos(angle) * radius * 0.62],
      rotation: [0, -angle * 0.9, 0],
    };
  },

  /** Slide tray: glass slides standing LANDSCAPE (long edge down), packed
   *  EDGE-ON in the groove comb. The tray has RACK_SLOTS FIXED grooves; N
   *  slides occupy the MIDDLE N of them, so each slide sits IN a groove (never
   *  straddling a rib). Slot k center is at (k - (RACK_SLOTS-1)/2) * RACK_PITCH,
   *  start = floor((SLOTS-N)/2). The yaw of +π/2 turns each slide's broad face
   *  to point along +x (toward the desk center / camera), so from the front you
   *  see the packed thin edges — authentic tight packing per the photos. A tiny
   *  yaw jitter keeps them hand-placed. Rest y sits the slide's long edge just
   *  above the tray base (standing height 0.5, center ≈ 0.34). */
  row: (i, n) => {
    const start = Math.floor((RACK_SLOTS - n) / 2);
    return {
      position: [(start + i - (RACK_SLOTS - 1) / 2) * RACK_PITCH, 0.34, 0],
      rotation: [0, Math.PI / 2 + jitter(i + 3) * 0.02, 0],
    };
  },

  /** Tube rack: glass test tubes standing upright in a row of holes. Pitch
   *  0.6 matches the rack's spacing; a tiny yaw jitter keeps them hand-placed. */
  tubes: (i, n) => ({
    position: [(i - (n - 1) / 2) * 0.6, 0.7, 0],
    rotation: [0, jitter(i + 7) * 0.2, 0],
  }),

  /** Desk cards: casual scatter, lying flat. */
  scatter: (i, n) => ({
    position: [
      (i - (n - 1) / 2) * 1.3 + jitter(i + 21) * 0.18,
      0.02 + i * 0.01,
      jitter(i + 33) * 0.35,
    ],
    rotation: [-Math.PI / 2, 0, jitter(i + 41) * 0.28],
  }),
};

export function arrange(kind: ArrangerKind, index: number, count: number): LocalPlacement {
  return ARRANGERS[kind](index, count);
}

/**
 * ══════════════════════════════════════════════════════════════════
 * CORKBOARD STICKY SCATTER (Round 22)
 * ══════════════════════════════════════════════════════════════════
 * Scatter-place stickies across the whole usable board instead of the fixed
 * grid, so every puzzle's board looks freshly hand-pinned:
 *
 *  - DETERMINISTIC: each note's candidate stream is seeded from
 *    `puzzleId:itemId` (mulberry32 over an FNV hash), so a given puzzle
 *    always lays out identically — saves/resume/reloads never reshuffle —
 *    while different puzzles scatter differently.
 *  - NON-OVERLAPPING: rejection sampling against the already-placed notes
 *    with a minimum center distance (sticky world size + padding). Capped at
 *    40 attempts per note; a note that can't place falls back to a jittered
 *    3×2 grid cell, so termination is guaranteed even at capacity 6.
 *  - REGION-DRIVEN: candidates land inside `region` (board-local, CENTER
 *    x/y + extents w/h — see sceneLayout.ScatterRegion), inset by half a
 *    note so nothing pokes past the edge.
 *
 * Coordinates: `region` and the returned placements are in UNSCALED zone-
 * local units (the caller multiplies by the zone body scale, exactly like
 * every other arranger); the overlap math runs in SCALED units so `minDist`
 * can be a true world-space distance. Rotation gets ±0.08 rad in-plane
 * jitter for the hand-pinned look.
 *
 * Per-slot slotOverrides still WIN over scatter — the caller (buildItems)
 * uses the classic grid placement + override for any slot that has one.
 */
export function scatterStickies(
  puzzleId: string,
  itemIds: string[],
  region: ScatterRegion,
  zoneScale: number,
  minDistWorld: number,
): LocalPlacement[] {
  const s = zoneScale || 1;
  // Scaled (world-ish) region bounds, inset by half a note.
  const half = minDistWorld / 2;
  const x0 = (region.x - region.w / 2) * s + half;
  const x1 = (region.x + region.w / 2) * s - half;
  const y0 = (region.y - region.h / 2) * s + half;
  const y1 = (region.y + region.h / 2) * s - half;
  const spanX = Math.max(0.001, x1 - x0);
  const spanY = Math.max(0.001, y1 - y0);

  const placed: { x: number; y: number }[] = [];
  return itemIds.map((id, i) => {
    const rand = mulberry32(hashString(`${puzzleId}:${id}`));
    let pos: { x: number; y: number } | null = null;
    for (let attempt = 0; attempt < 40 && !pos; attempt++) {
      const cx = x0 + rand() * spanX;
      const cy = y0 + rand() * spanY;
      if (placed.every((p) => Math.hypot(p.x - cx, p.y - cy) >= minDistWorld)) pos = { x: cx, y: cy };
    }
    if (!pos) {
      // Guaranteed fallback: this note's cell of a jittered 3×2 grid.
      const cols = 3;
      const rows = 2;
      const col = i % cols;
      const row = Math.floor(i / cols) % rows;
      const cw = spanX / cols;
      const ch = spanY / rows;
      pos = {
        x: x0 + (col + 0.5) * cw + (rand() - 0.5) * cw * 0.3,
        y: y0 + (row + 0.5) * ch + (rand() - 0.5) * ch * 0.3,
      };
    }
    placed.push(pos);
    return {
      position: [pos.x / s, pos.y / s, 0] as [number, number, number],
      rotation: [0, 0, (rand() * 2 - 1) * 0.08] as [number, number, number],
    };
  });
}
