/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: CONTENT — the data model
 * ══════════════════════════════════════════════════════════════════
 * A puzzle is split into two independent halves:
 *
 *   SET  (SceneSet, in sceneLayout.ts) — the fixed desk scene: which
 *        zones exist, where they sit, how each zone arranges N items.
 *        Changes only when the scene itself is redesigned.
 *
 *   CASE (PuzzleCase, e.g. samplePuzzle.ts) — the swappable daily
 *        content: 16 items in 4 groups. A new puzzle is a new CASE
 *        object with ZERO code changes.
 *
 * Every item names the zone it occupies (`zone`), so clue → object
 * type mapping is pure data. Zones auto-arrange to any item count up
 * to their capacity.
 */

/** Zone ids must match the zones declared in the SceneSet. */
export type ZoneId = 'corkboard' | 'folder' | 'rack' | 'tubes' | 'deskCards';

/**
 * Rich content shown in the 2D hover info bubble (ui/infoBubble.ts). Every
 * field is optional: give a `title` to name the clue, add a `text` line for a
 * fact/hint, and/or an `image` for a picture (e.g. a real slide crop). The
 * clue OBJECT itself stays wordless — identity lives here, in the bubble.
 */
export interface ItemInfo {
  title?: string;
  text?: string;
  /**
   * Small image path (site-root relative or absolute); shown in the bubble.
   * When present the bubble becomes an IMAGE bubble: it wraps the image at its
   * true rendered height (see `imageHpx`) and the caption sits beneath, capped
   * to the image's width. `widthPx` is IGNORED for image bubbles.
   */
  image?: string;
  /**
   * Per-item override of the bubble's max width (px); blank → global default.
   * IGNORED when `image` is set — an image bubble sizes to its image, not this.
   */
  widthPx?: number;
  /**
   * Per-item bubble min-height (px), clamp 60–500. Applied as `min-height`, so
   * content still grows past it — it never clips text. Blank → no floor.
   */
  heightPx?: number;
  /**
   * Per-item override of the bubble image's height (px), clamp 60–900. For an
   * image bubble this is the image's ACTUAL rendered height (width follows the
   * natural aspect); the bubble shrinks it only if needed to stay on screen.
   * Blank → the global `ui.bubbleImageMaxHpx` default.
   */
  imageHpx?: number;
}

/**
 * Per-item look tweaks for the wordless clue face. `color` overrides the
 * object's paper/liquid color (e.g. distinct post-it colors); `seed` picks
 * which deterministic scribble is drawn (defaults to the item id).
 */
export interface ItemAppearance {
  color?: string;
  seed?: string;
}

/**
 * Readout the TUBE ANALYZER station types out on its mini screen after a tube
 * is processed (see render/three/ThreeSceneRenderer analyzer flow). Only used
 * by items in the `tubes` zone; absent → the analyzer falls back to the item's
 * `info.title` or `label`.
 */
export interface ItemAnalyzer {
  /** One display line per array entry, e.g. ["pH 7.35", "K+ 4.1 mmol/L"]. */
  lines: string[];
}

/**
 * Full-color slide image shown on the CRT microscope feed for a `rack` item.
 * When set, the scope feed draws THIS image (cover-fit, untinted) instead of
 * the procedural green-phosphor specimen. `image` is a site-root-relative path
 * or a data URI (embedded via the Puzzle Creator's drop zone).
 */
export interface ItemScope {
  image: string;
}

export interface PuzzleItem {
  /** Unique within the puzzle. Referenced by PuzzleGroup.itemIds. */
  id: string;
  /** Short text — the CRT readout + aria labels use it; the clue is wordless. */
  label: string;
  /**
   * Optional small image path (relative to the site root or absolute).
   * The wordless face draws it larger when present; the info bubble and the
   * final-art renderer can use it however they like.
   */
  image?: string;
  /** Which scene zone this clue physically lives in. */
  zone: ZoneId;
  /** Optional structured content for the hover info bubble (title/text/image). */
  info?: ItemInfo;
  /** Optional per-item face color + scribble seed (wordless clue faces). */
  appearance?: ItemAppearance;
  /** Optional TUBE ANALYZER readout (tube-zone items). */
  analyzer?: ItemAnalyzer;
  /** Optional full-color microscope image (rack-zone items). */
  scope?: ItemScope;
}

export interface PuzzleGroup {
  id: string;
  /** Group name revealed on solve, e.g. "Units of time". */
  name: string;
  /** Difficulty tier 1 (easiest) to 4 (hardest). Drives reveal color. */
  tier: 1 | 2 | 3 | 4;
  /** One-line explanation shown on solve and in results. */
  explanation: string;
  /** Exactly 4 item ids. */
  itemIds: [string, string, string, string];
}

export interface PuzzleCase {
  /** Stable id — also the localStorage key, so each puzzle saves separately. */
  id: string;
  title: string;
  /** Optional display date, e.g. "2026-07-07". */
  date?: string;
  groups: [PuzzleGroup, PuzzleGroup, PuzzleGroup, PuzzleGroup];
  items: PuzzleItem[]; // exactly 16
}

/**
 * Collect every structural problem with a case as a readable string list
 * (empty = valid). Shared by `validateCase` (which throws) and the dev Puzzle
 * Creator's live validation status (which just displays the list). This checks
 * the STRUCTURE only — counts, ids, group coverage, zone capacity — not that
 * labels/names are filled in (the editor adds those authoring checks on top).
 */
export function caseProblems(c: PuzzleCase, zoneCapacity: Map<ZoneId, number>): string[] {
  const problems: string[] = [];
  if (c.items.length !== 16) problems.push(`expected 16 items, got ${c.items.length}`);
  if (c.groups.length !== 4) problems.push(`expected 4 groups, got ${c.groups.length}`);

  const ids = new Set(c.items.map((i) => i.id));
  if (ids.size !== c.items.length) problems.push('duplicate item ids');

  const grouped = new Set<string>();
  for (const g of c.groups) {
    if (g.itemIds.length !== 4) problems.push(`group "${g.name}" has ${g.itemIds.length} items`);
    for (const id of g.itemIds) {
      if (!ids.has(id)) problems.push(`group "${g.name}" references unknown item "${id}"`);
      if (grouped.has(id)) problems.push(`item "${id}" appears in two groups`);
      grouped.add(id);
    }
  }
  if (grouped.size !== 16) problems.push(`groups cover ${grouped.size}/16 items`);

  const perZone = new Map<ZoneId, number>();
  for (const i of c.items) perZone.set(i.zone, (perZone.get(i.zone) ?? 0) + 1);
  for (const [zone, n] of perZone) {
    const cap = zoneCapacity.get(zone);
    if (cap === undefined) problems.push(`item zone "${zone}" not in the scene set`);
    else if (n > cap) problems.push(`zone "${zone}" holds ${n} items but its capacity is ${cap}`);
  }
  return problems;
}

/**
 * Validates a case at load time so content mistakes fail loudly with a
 * readable message instead of breaking the scene halfway through.
 */
export function validateCase(c: PuzzleCase, zoneCapacity: Map<ZoneId, number>): void {
  const problems = caseProblems(c, zoneCapacity);
  if (problems.length) {
    throw new Error(`Invalid puzzle case "${c.id}":\n - ${problems.join('\n - ')}`);
  }
}

/** Find the group an item belongs to. */
export function groupOfItem(c: PuzzleCase, itemId: string): PuzzleGroup {
  const g = c.groups.find((g) => (g.itemIds as readonly string[]).includes(itemId));
  if (!g) throw new Error(`item ${itemId} has no group`);
  return g;
}
