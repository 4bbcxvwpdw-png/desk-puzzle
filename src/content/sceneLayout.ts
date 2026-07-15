/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: CONTENT — the SET (fixed scene layout)
 * ══════════════════════════════════════════════════════════════════
 * Declarative description of the desk scene: where every zone and prop
 * anchors, in DESK UNITS (not pixels). The desk top is the y=0 plane,
 * x runs left(-) to right(+), z runs back(-) to front(+), and the wall
 * stands at z = WALL_Z. The camera auto-frames this box at any window
 * size or aspect ratio, so nothing here ever breaks on resize.
 *
 * Swapping in final art: keep these anchors, replace the placeholder
 * meshes (see render/three/DeskEnvironment.ts and ObjectFactory.ts).
 *
 * SOURCE OF TRUTH: every placement lives in ./layout.json (zones, monitor,
 * lamp, microscope, and the décor `props`). Move a prop or a zone by
 * editing a number there — or, in dev, open the game with `?layout` to
 * drag things around and Export a fresh layout.json (see the README's
 * "Moving things around (Layout Mode)"). This file only imports that JSON,
 * types it, and keeps the desk-box constants + capacity helper.
 */
import type { ZoneId } from './types';
import layoutData from './layout.json';

export const DESK_W = 21; // desk width in desk units (lengthened in Round 21)
export const DESK_D = 10; // desk depth
export const WALL_Z = -5;
/**
 * Fixed room span (wall / hallway / floor width). Decoupled from DESK_W when the
 * desk was lengthened (Round 21) so the room + hallway video framing stay put.
 */
export const ROOM_W = 43.2;

/** How a zone lays out N items. Implemented in render/three/arrangers.ts. */
export type ArrangerKind = 'grid' | 'fan' | 'row' | 'tubes' | 'scatter';

/** Visual style of the clue objects inside a zone (placeholder shapes). */
export type ItemStyle = 'sticky' | 'document' | 'tile' | 'tube' | 'card';

/**
 * The corkboard's sticky SCATTER region (Round 22), in BOARD-LOCAL units
 * (pre-zone-scale): `x`/`y` is the region CENTER relative to the zone anchor,
 * `w`/`h` its extents. Stickies are scatter-placed inside it by a
 * deterministic per-puzzle PRNG (see arrangers.scatterStickies). Tuned via
 * Layout Mode's "Scatter region" sliders; omitted → CORK_SCATTER_DEFAULT.
 */
export interface ScatterRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Default scatter region: the full cork face (6.8×4.4) minus a margin. */
export const CORK_SCATTER_DEFAULT: ScatterRegion = { x: 0, y: 0, w: 5.8, h: 3.4 };

export interface ZoneDef {
  id: ZoneId;
  /** World anchor of the zone's local origin: [x, y, z]. */
  position: [number, number, number];
  /** Euler rotation of the zone, radians: [x, y, z]. */
  rotation: [number, number, number];
  arranger: ArrangerKind;
  itemStyle: ItemStyle;
  /** Max items this zone can hold (validated against the CASE). */
  capacity: number;
  /** Uniform scale of the zone BODY (default 1). Zone gizmos stay unit size. */
  scale?: number;
  /** Corkboard only: the sticky scatter region (→ CORK_SCATTER_DEFAULT). */
  scatterRegion?: ScatterRegion;
}

/** A décor prop's placement — built by id from a registry in DeskEnvironment. */
export interface PropDef {
  id: string;
  position: [number, number, number];
  rotationY: number;
  /** Uniform scale of the prop group (default 1). */
  scale?: number;
}

/**
 * Per-clue placement tweak, applied ON TOP of the arranger's slot placement,
 * in ZONE-LOCAL space: `slotOverrides[zoneId][slotIndex]`. `position` is a
 * local offset [dx, dy, dz]; `rotation` a local euler offset [dx, dy, dz];
 * `scale` a per-item extra scale factor (multiplies the item's base scale).
 * Authored in Layout Mode by dragging an individual clue item.
 */
export interface SlotOverride {
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number;
}
export type SlotOverrides = Record<string, Record<number, SlotOverride>>;

/**
 * Scene lighting intensities, tuned live in Layout Mode and persisted to
 * layout.json. `key` is the lamp SpotLight intensity (the warm key light);
 * the rest map to the hemisphere/ambient/fill/wall-glow lights and the
 * renderer's tone-mapping exposure. Omitted → LIGHTING_DEFAULTS.
 */
export interface LightingSettings {
  key: number;
  hemisphere: number;
  ambient: number;
  fill: number;
  wallGlow: number;
  exposure: number;
}

/**
 * The current hand-tuned values — used when layout.json omits `lighting`.
 * Round 24 (Utopian Scholastic): bright museum-morning high-key daylight —
 * the lamp spot is a soft SUPPORTING key (not a moody pool), with generous
 * hemisphere/ambient/fill and exposure up so shadows read soft and light.
 */
export const LIGHTING_DEFAULTS: LightingSettings = {
  key: 150,
  hemisphere: 2.4,
  ambient: 0.9,
  fill: 1.5,
  wallGlow: 11,
  exposure: 1.4,
};

/**
 * THEME (Round 24) — the curated Utopian Scholastic color + type knobs, tuned
 * live in Layout Mode's "Colors" section and persisted to layout.json as
 * `theme`. The CRT canvas (ScreenSurface), the analyzer mini-screen, the
 * placard CSS vars, and the themed scene materials (floor checker, back wall,
 * analyzer shell/stripe, desk-skirt tint, mouse) all read from this object
 * instead of hardcoded hexes. Omitted → THEME_DEFAULTS.
 */
export interface ThemeSettings {
  /** CRT screen bed (cream). */
  screenBg: string;
  /** CRT body/header ink. */
  screenInk: string;
  /** CRT accent (rules, caret, hover band) + the UI --accent var. */
  screenAccent: string;
  /** Analyzer 3D shell color. */
  analyzerShell: string;
  /** Analyzer accent stripe color. */
  analyzerAccent: string;
  /** Floor checkerboard tone A (light). */
  floorA: string;
  /** Floor checkerboard tone B. */
  floorB: string;
  /** Back wall color (plain wall — the frost/hallway construct is dormant). */
  wallColor: string;
  /** Desk-skirt map tint (the shared wood map renders darker by this tint). */
  skirtTint: string;
  /** Procedural mouse shell color (seeded from the keyboard.glb shell). */
  mouseColor: string;
  /** Display/serif voice (CSS font-family stack) — masthead, placard titles. */
  fontDisplay: string;
  /** Label/sans voice (CSS font-family stack) — body, captions, labels. */
  fontSans: string;
}

/** Utopian Scholastic defaults — plum accent (no blue, per Thirth), warm cream. */
export const THEME_DEFAULTS: ThemeSettings = {
  screenBg: '#f1e7cf',
  screenInk: '#332d40',
  screenAccent: '#7a4fc0',
  analyzerShell: '#f0ece2',
  analyzerAccent: '#7a4fc0',
  floorA: '#eee5cf',
  floorB: '#8b7d94',
  wallColor: '#b3bca6',
  skirtTint: '#c2bcae',
  // Sampled from Thirth's keyboard.glb shell texture (avg #2f2f2e charcoal).
  mouseColor: '#2f2f2e',
  fontDisplay: 'Georgia, "Palatino Linotype", "Times New Roman", serif',
  fontSans: '"Helvetica Neue", "Segoe UI", Arial, sans-serif',
};

/**
 * UI tunables persisted to layout.json (tuned live in Layout Mode's UI panel).
 * `bubbleDelaySec` is the hover dwell before the 2D info bubble appears; 0 is
 * instant. Omitted → UI_DEFAULTS.
 */
export interface UiSettings {
  bubbleDelaySec: number;
  /** Default max width of the hover info bubble (px). Per-item `info.widthPx` overrides. */
  bubbleMaxWidthPx: number;
  /** Default max height of the bubble's image (px). Per-item `info.imageHpx` overrides. */
  bubbleImageMaxHpx: number;
}

/** Used when layout.json omits `ui`. */
export const UI_DEFAULTS: UiSettings = {
  bubbleDelaySec: 0.6,
  bubbleMaxWidthPx: 280,
  bubbleImageMaxHpx: 140,
};

/**
 * One uniform scale per clue TYPE (ItemStyle), applied to every item of that
 * style everywhere. This replaced the old per-slot scale override so that, e.g.,
 * every test tube is the same size regardless of which puzzle authored it.
 * Tuned live in Layout Mode's "Item sizes" panel and persisted to layout.json.
 */
export type ItemScales = Record<ItemStyle, number>;

/** Used when layout.json omits `itemScales` (all types render at native size). */
export const ITEM_SCALES_DEFAULTS: ItemScales = {
  sticky: 1,
  document: 1,
  tile: 1,
  tube: 1,
  card: 1,
};

/**
 * Live CRT screen-plane rectangle, in the swapped monitor model's MONITOR-GROUP
 * local space (after fit/ground/yaw): where the canvas plane sits and how big it
 * is, so it fills the model's bezel opening. Bounding-box math can't find the
 * screen inside a single baked mesh, so it is hand-tuned. `w`/`h` scale the
 * 7.3×5.5 plane; `z` sits it just proud of the glass. Tuned live in Layout
 * Mode's "Screen fit" panel and persisted to layout.json (`monitor.screenFit`);
 * omitted → SCREEN_FIT_DEFAULTS (the value the shipped monitor.glb was dialed
 * to). The monitor click hotspot and the camera 'screen' pose both re-derive
 * from wherever the tuned plane lands (the pose looks along the plane's actual
 * normal, so the menu overfill stays straight-on even when the panel is rotated).
 *
 * `rx`/`ry`/`rz` are the panel's pitch/yaw/roll in RADIANS (Layout Mode shows
 * them as degrees). 0/0/0 = flat, matching the un-tilted procedural CRT plane.
 */
export interface ScreenFit {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  /** Pitch/yaw/roll of the panel, RADIANS (default 0). */
  rx: number;
  ry: number;
  rz: number;
}

/** Fallback when layout.json omits `monitor.screenFit` (shipped monitor.glb fit). */
export const SCREEN_FIT_DEFAULTS: ScreenFit = {
  x: -0.05,
  y: 4.62,
  z: 4.32,
  w: 6.15,
  h: 4.75,
  rx: 0,
  ry: 0,
  rz: 0,
};

/** Wall (frosted-glass) roughness when layout.json omits `frostBlur`. Higher = more smeared. */
export const FROST_BLUR_DEFAULT = 0.45;

/** Desk-lamp anchor (the key-light rig position). Used when layout.json omits `lamp`. */
export const LAMP_DEFAULT: { position: [number, number, number]; scale: number } = {
  position: [8.44, 0, -4.04],
  scale: 0.72,
};

/**
 * TUBE ANALYZER benchtop station anchor. Its position is SEEDED IN CODE (not in
 * a committed layout.json), so the device appears in both the committed layout
 * and any working-tree re-arrangement. It sits front-left, clear of the tube
 * rack + mug in both layouts (the keep-out margin protects carried tubes).
 * layout.json MAY override it (`analyzer`), but the code default is what ships.
 */
export interface AnalyzerAnchor {
  position: [number, number, number];
  rotationY: number;
  scale?: number;
  /** Tube seat offset in the analyzer's LOCAL space (→ ANALYZER_SEAT_DEFAULT). */
  seatOffset?: [number, number, number];
}
export const ANALYZER_DEFAULT: AnalyzerAnchor = {
  position: [-4.5, 0, 0.6],
  rotationY: 0.2,
  scale: 1,
};

/**
 * SEAT POINTS (Round 21). Where a placed item rests on a device, stored as an
 * offset IN THE DEVICE'S LOCAL SPACE — so moving/rotating/scaling the device in
 * Layout Mode (or swapping in a .glb) carries the seat with it automatically.
 * The world pose is derived from the device group's transform at placement time
 * (see ThreeSceneRenderer.seatWorld). Tuned via Layout Mode's "Seat points"
 * sliders and persisted as `microscope.seatOffset` / `analyzer.seatOffset`.
 *
 * Defaults target the procedural devices: the microscope's stage plate top
 * (local stage at [0.1, 1.05, 0.1], 0.08 thick) and the analyzer's slot well
 * (local well at [0, ~0.72 deck, -0.18]; a seated tube's center sits at well
 * bottom + half the tube height).
 */
export type SeatOffset = [number, number, number];
export const MICROSCOPE_SEAT_DEFAULT: SeatOffset = [0.1, 1.11, 0.1];
export const ANALYZER_SEAT_DEFAULT: SeatOffset = [0, 1.28, -0.18];

export interface SceneSet {
  zones: ZoneDef[];
  /** CRT monitor anchor (screen faces +z). `screenFit` tunes the live CRT plane. */
  monitor: {
    position: [number, number, number];
    rotation: [number, number, number];
    scale?: number;
    screenFit?: ScreenFit;
  };
  /**
   * Desk-lamp anchor — this positions the key SpotLight rig (the lamp OBJECT
   * was removed in Round 20; the light stays as an invisible rig here). Optional
   * now: absent → LAMP_DEFAULT. Stale layouts that still carry a `lamp` block are
   * honored unchanged.
   */
  lamp?: { position: [number, number, number]; scale?: number };
  /** Microscope anchor — slides dragged onto it fly onto its stage. */
  microscope: {
    position: [number, number, number];
    rotationY: number;
    scale?: number;
    /** Slide seat offset in the microscope's LOCAL space (→ MICROSCOPE_SEAT_DEFAULT). */
    seatOffset?: [number, number, number];
  };
  /** TUBE ANALYZER anchor — tubes dropped on it are processed. Optional → ANALYZER_DEFAULT. */
  analyzer?: AnalyzerAnchor;
  /** Pure décor props (keyboard, mouse, mug, phone, pens), built by id. */
  props: PropDef[];
  /** Optional individual clue placement tweaks, keyed by zone id + slot index. */
  slotOverrides?: SlotOverrides;
  /** Optional scene lighting (falls back to LIGHTING_DEFAULTS). */
  lighting?: LightingSettings;
  /** Optional UI tunables (falls back to UI_DEFAULTS). */
  ui?: UiSettings;
  /** Optional per-type clue scales (falls back to ITEM_SCALES_DEFAULTS). */
  itemScales?: ItemScales;
  /** Optional frosted-wall roughness — the video/hallway smear (falls back to FROST_BLUR_DEFAULT). */
  frostBlur?: number;
  /** Optional Utopian Scholastic theme knobs (falls back to THEME_DEFAULTS). */
  theme?: ThemeSettings;
}

/**
 * Round 24 "wonder props" — globe / encyclopedia stack / crystal cluster.
 * SEEDED IN CODE (like the analyzer anchor) so they appear whether or not the
 * committed layout.json (or a working-tree re-arrangement) lists them; a
 * layout that DOES carry them (e.g. after a Layout-Mode export) wins, since
 * seeding only fills in ids the layout lacks. Positions chosen against the
 * current arrangement: globe back-left corner, books back-center-right
 * (between tube rack and monitor), crystal front-left near the pens.
 */
const SPRUCE_PROPS_DEFAULTS: PropDef[] = [
  { id: 'globe', position: [-9.6, 0, -3.4], rotationY: -0.5, scale: 1 },
  { id: 'books', position: [3.3, 0, -3.7], rotationY: 0.25, scale: 1 },
  { id: 'crystal', position: [-6.6, 0, 4.1], rotationY: 0.8, scale: 1 },
];

/** localStorage key holding a dev Layout-Mode override merged over layout.json. */
export const LAYOUT_OVERRIDE_KEY = 'desk-puzzle:layout-override';

/**
 * The base set, straight from layout.json (see that file for per-anchor
 * notes and Layout Mode). Every position/rotation the scene uses lives there.
 */
export const DESK_SET: SceneSet = readDeskSet();

function readDeskSet(): SceneSet {
  const base = layoutData as unknown as SceneSet;
  // Seed the code-default wonder props for any ids the layout doesn't carry
  // (BEFORE the override merge, so a dev override can still move them by id).
  for (const def of SPRUCE_PROPS_DEFAULTS) {
    if (!base.props.some((p) => p.id === def.id)) base.props.push({ ...def });
  }
  // In dev, a Layout-Mode override (from ?layout) merges over the base so
  // reloads reflect edits. Production ignores it entirely.
  if (import.meta.env.DEV) {
    try {
      const raw = localStorage.getItem(LAYOUT_OVERRIDE_KEY);
      if (raw) return mergeLayout(base, JSON.parse(raw) as Partial<SceneSet>);
    } catch {
      /* malformed override — fall back to the base layout */
    }
  }
  return base;
}

/**
 * Deep-merge a partial override over the base layout. Zones and props are
 * keyed by `id` (order preserved from the base); the singleton anchors
 * (monitor/lamp/microscope) shallow-merge. Only known ids are applied.
 */
function mergeLayout(base: SceneSet, over: Partial<SceneSet>): SceneSet {
  const out: SceneSet = structuredClone(base);
  if (over.zones) {
    const byId = new Map(over.zones.map((z) => [z.id, z]));
    out.zones = out.zones.map((z) => (byId.has(z.id) ? { ...z, ...byId.get(z.id)! } : z));
  }
  if (over.props) {
    const byId = new Map(over.props.map((p) => [p.id, p]));
    out.props = out.props.map((p) => (byId.has(p.id) ? { ...p, ...byId.get(p.id)! } : p));
  }
  if (over.monitor) out.monitor = { ...out.monitor, ...over.monitor };
  if (over.lamp) out.lamp = { ...(out.lamp ?? LAMP_DEFAULT), ...over.lamp };
  if (over.microscope) out.microscope = { ...out.microscope, ...over.microscope };
  if (over.analyzer) out.analyzer = { ...(out.analyzer ?? ANALYZER_DEFAULT), ...over.analyzer };
  // Slot overrides replace wholesale (the editor always writes the full map).
  if (over.slotOverrides) out.slotOverrides = structuredClone(over.slotOverrides);
  // Lighting shallow-merges over the base (or defaults).
  if (over.lighting) out.lighting = { ...(out.lighting ?? LIGHTING_DEFAULTS), ...over.lighting };
  // UI settings shallow-merge over the base (or defaults).
  if (over.ui) out.ui = { ...(out.ui ?? UI_DEFAULTS), ...over.ui };
  // Per-type clue scales shallow-merge over the base (or defaults).
  if (over.itemScales) out.itemScales = { ...(out.itemScales ?? ITEM_SCALES_DEFAULTS), ...over.itemScales };
  // Frosted-wall roughness is a lone scalar — take the override when present.
  if (over.frostBlur !== undefined) out.frostBlur = over.frostBlur;
  // Theme knobs shallow-merge over the base (or defaults).
  if (over.theme) out.theme = { ...(out.theme ?? THEME_DEFAULTS), ...over.theme };
  return out;
}

export function zoneCapacities(set: SceneSet): Map<ZoneId, number> {
  return new Map(set.zones.map((z) => [z.id, z.capacity]));
}
