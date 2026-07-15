/**
 * ══════════════════════════════════════════════════════════════════
 * DEV TOOL: Layout Mode v2 — "move it yourself" (Blender-style)
 * ══════════════════════════════════════════════════════════════════
 * Activated by opening the game with `?layout` in a DEV build (see main.ts).
 * It SKIPS the normal game boot and lets you drag every placed object,
 * scale it, rotate/nudge with the keyboard, place individual clue items,
 * then Export a fresh layout.json.
 *
 * Selecting an object shows a THREE.ArrowHelper gizmo (X red / Y green /
 * Z blue) plus three invisible fat cylinder grab-handles. Dragging a handle
 * constrains motion to that axis (closest-point-on-line math). Dragging the
 * object body plane-drags with a preserved grab offset — so a near-horizontal
 * ray or a missed intersection can never teleport the object out of frame
 * (the old lamp/monitor "vanish" bug). Scroll wheel (and +/-) scales the
 * selection; holding Ctrl during a drag snaps to a 0.25 grid; Ctrl/Cmd+Z
 * undoes. Clue items are individually selectable and their placement is
 * written as zone-local slotOverrides.
 *
 * This module is RENDERER-SPECIFIC on purpose: it imports the concrete
 * ThreeSceneRenderer and reaches its internals (scene, camera, canvas,
 * DeskRefs, item handles) via dev methods. Production builds never import
 * it — the whole activation is behind `import.meta.env.DEV`, so bundlers
 * drop it.
 *
 * Live preview is VISUAL ONLY for a few things: the microscope stage
 * position and the lamp's aim are boot-computed, so scale/move of those two
 * fully settles only after a RELOAD. Zone ROTATION also reflows its items on
 * reload. Positions/scales are code the moment you Export.
 */
import * as THREE from 'three';
import type { ThreeSceneRenderer } from '../render/three/ThreeSceneRenderer';
import {
  DESK_SET,
  LAYOUT_OVERRIDE_KEY,
  LIGHTING_DEFAULTS,
  UI_DEFAULTS,
  ITEM_SCALES_DEFAULTS,
  SCREEN_FIT_DEFAULTS,
  FROST_BLUR_DEFAULT,
  ANALYZER_DEFAULT,
  MICROSCOPE_SEAT_DEFAULT,
  ANALYZER_SEAT_DEFAULT,
  CORK_SCATTER_DEFAULT,
  type SceneSet,
  type PropDef,
  type ZoneDef,
  type LightingSettings,
  type UiSettings,
  type ItemStyle,
  type ScreenFit,
  type SeatOffset,
  type ScatterRegion,
  THEME_DEFAULTS,
  type ThemeSettings,
} from '../content/sceneLayout';

/** A titled slider: key → [min, max, step] and a human label. */
interface SliderDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
}

/** Colors (theme) — curated Utopian Scholastic knobs (Round 24). */
const THEME_COLOR_DEFS: { key: keyof ThemeSettings; label: string }[] = [
  { key: 'screenBg', label: 'CRT bed' },
  { key: 'screenAccent', label: 'CRT accent' },
  { key: 'screenInk', label: 'CRT ink' },
  { key: 'analyzerShell', label: 'Analyzer' },
  { key: 'analyzerAccent', label: 'Anlz stripe' },
  { key: 'floorA', label: 'Floor A' },
  { key: 'floorB', label: 'Floor B' },
  { key: 'wallColor', label: 'Back wall' },
  { key: 'skirtTint', label: 'Skirt tint' },
  { key: 'mouseColor', label: 'Mouse' },
];
/** Font voices — web-safe stacks for the two dropdowns in the Colors section. */
const THEME_FONT_DEFS: { key: keyof ThemeSettings; label: string; options: [string, string][] }[] = [
  {
    key: 'fontDisplay',
    label: 'Display',
    options: [
      ['Georgia', 'Georgia, "Palatino Linotype", "Times New Roman", serif'],
      ['Palatino', '"Palatino Linotype", Palatino, Georgia, serif'],
      ['Times', '"Times New Roman", Times, serif'],
      ['Book Antiqua', '"Book Antiqua", "Palatino Linotype", Georgia, serif'],
      ['Courier', '"Courier New", Courier, monospace'],
    ],
  },
  {
    key: 'fontSans',
    label: 'Labels',
    options: [
      ['Helvetica', '"Helvetica Neue", "Segoe UI", Arial, sans-serif'],
      ['Avenir', '"Avenir Next", "Segoe UI", system-ui, sans-serif'],
      ['Verdana', 'Verdana, Geneva, sans-serif'],
      ['Trebuchet', '"Trebuchet MS", "Segoe UI", sans-serif'],
      ['Arial', 'Arial, Helvetica, sans-serif'],
    ],
  },
];

/** Lighting sliders. */
const LIGHT_SLIDERS: { key: keyof LightingSettings; label: string; min: number; max: number; step: number }[] = [
  { key: 'key', label: 'key (lamp)', min: 0, max: 800, step: 1 },
  { key: 'hemisphere', label: 'hemisphere', min: 0, max: 3, step: 0.01 },
  { key: 'ambient', label: 'ambient', min: 0, max: 1.5, step: 0.01 },
  { key: 'fill', label: 'fill', min: 0, max: 2, step: 0.01 },
  { key: 'wallGlow', label: 'wall glow', min: 0, max: 40, step: 0.1 },
  { key: 'exposure', label: 'exposure', min: 0.5, max: 2, step: 0.01 },
];

/** UI sliders (bubble dwell + bubble sizing). */
const UI_SLIDERS: { key: keyof UiSettings; label: string; min: number; max: number; step: number }[] = [
  { key: 'bubbleDelaySec', label: 'bubble delay', min: 0, max: 3, step: 0.1 },
  { key: 'bubbleMaxWidthPx', label: 'bubble width', min: 200, max: 480, step: 10 },
  { key: 'bubbleImageMaxHpx', label: 'bubble img h', min: 100, max: 600, step: 10 },
];

/** Screen-fit sliders (the live CRT plane in monitor-local space). */
const SCREEN_SLIDERS: { key: keyof ScreenFit; label: string; min: number; max: number; step: number }[] = [
  { key: 'x', label: 'x', min: -4, max: 4, step: 0.01 },
  { key: 'y', label: 'y', min: 0, max: 8, step: 0.01 },
  { key: 'z', label: 'z', min: 0, max: 8, step: 0.01 },
  { key: 'w', label: 'w', min: 0.5, max: 10, step: 0.01 },
  { key: 'h', label: 'h', min: 0.5, max: 10, step: 0.01 },
];

/**
 * Screen-rotation sliders: pitch/yaw/roll shown in DEGREES (±45°, step 0.5°).
 * The value written to screenFit.rx/ry/rz is converted to RADIANS.
 */
const SCREEN_ROT_SLIDERS: { key: 'rx' | 'ry' | 'rz'; label: string; min: number; max: number; step: number }[] = [
  { key: 'rx', label: 'pitch°', min: -45, max: 45, step: 0.5 },
  { key: 'ry', label: 'yaw°', min: -45, max: 45, step: 0.5 },
  { key: 'rz', label: 'roll°', min: -45, max: 45, step: 0.5 },
];

/** Frost-blur slider (the frosted wall's roughness — one lone control). */
const FROST_SLIDERS: SliderDef[] = [{ key: 'frostBlur', label: 'roughness', min: 0.15, max: 0.8, step: 0.01 }];

/** Seat-point sliders (device-LOCAL offset, fine 0.01 steps). */
const SEAT_SLIDERS: { key: 0 | 1 | 2; label: string; min: number; max: number; step: number }[] = [
  { key: 0, label: 'x', min: -2, max: 2, step: 0.01 },
  { key: 1, label: 'y', min: 0, max: 3, step: 0.01 },
  { key: 2, label: 'z', min: -2, max: 2, step: 0.01 },
];
type SeatDevice = 'microscope' | 'analyzer';

/** Corkboard scatter-region sliders (board-local: center x/y + extents w/h). */
const SCATTER_SLIDERS: { key: keyof ScatterRegion; label: string; min: number; max: number; step: number }[] = [
  { key: 'x', label: 'center x', min: -3, max: 3, step: 0.05 },
  { key: 'y', label: 'center y', min: -2, max: 2, step: 0.05 },
  { key: 'w', label: 'width', min: 0.5, max: 6.8, step: 0.05 },
  { key: 'h', label: 'height', min: 0.5, max: 4.4, step: 0.05 },
];

/** localStorage keys for the panel + per-section collapse state (dev only). */
const PANEL_COLLAPSED_KEY = 'desk-puzzle:layout-panel-collapsed';
const SECTIONS_COLLAPSED_KEY = 'desk-puzzle:layout-sections-collapsed';

/** Item-size sliders (one uniform scale per clue TYPE). */
const ITEM_SLIDERS: { key: ItemStyle; label: string; min: number; max: number; step: number }[] = [
  { key: 'sticky', label: 'sticky', min: 0.5, max: 2, step: 0.05 },
  { key: 'document', label: 'document', min: 0.5, max: 2, step: 0.05 },
  { key: 'tile', label: 'tile (slides)', min: 0.5, max: 2, step: 0.05 },
  { key: 'tube', label: 'tube', min: 0.5, max: 2, step: 0.05 },
  { key: 'card', label: 'card', min: 0.5, max: 2, step: 0.05 },
];

/** Format a UI slider value: integers for px (step ≥ 1), one decimal otherwise. */
function fmtUiValue(step: number, v: number): string {
  return step >= 1 ? String(Math.round(v)) : v.toFixed(1);
}

/** Position clamp bounds (desk units). */
const CLAMP = { xMin: -11, xMax: 11, zMin: -5.5, zMax: 6.5, yMin: 0, yMax: 9 };
const SCALE_MIN = 0.3;
const SCALE_MAX = 3;
const SCALE_STEP = 0.02;
const GRID = 0.25;
const UNDO_MAX = 50;

/** A stable editable key → its live Object3D + a getter/setter into workingLayout. */
interface Entry {
  key: string;
  obj: THREE.Object3D;
  /** Second linked body to move with the gizmo (zones with a static body). */
  body?: THREE.Object3D;
  /** Zone id when this entry is a zone (drives live item-follow). */
  zoneId?: string;
  getPos: () => [number, number, number];
  setPos: (p: [number, number, number]) => void;
  getRotY: () => number;
  setRotY: (r: number) => void;
  getScale: () => number;
  setScale: (s: number) => void;
}

/** A selected individual clue item (slotOverride target). */
interface ItemSel {
  kind: 'item';
  id: string;
  zoneId: string;
  slotIndex: number;
  group: THREE.Group;
}

type Selection = { kind: 'entry'; entry: Entry } | ItemSel | null;

export function startLayoutEditor(renderer: ThreeSceneRenderer): void {
  const { scene, camera, canvas, refs } = renderer.devInternals();

  // Deep clone of the (already override-merged) base layout — all edits
  // mutate THIS and get written back to localStorage / exported.
  const workingLayout: SceneSet = structuredClone(DESK_SET);
  if (!workingLayout.slotOverrides) workingLayout.slotOverrides = {};
  if (!workingLayout.lighting) workingLayout.lighting = { ...LIGHTING_DEFAULTS };
  if (!workingLayout.ui) workingLayout.ui = { ...UI_DEFAULTS };
  if (!workingLayout.itemScales) workingLayout.itemScales = { ...ITEM_SCALES_DEFAULTS };
  if (!workingLayout.monitor.screenFit) workingLayout.monitor.screenFit = { ...SCREEN_FIT_DEFAULTS };
  if (workingLayout.frostBlur === undefined) workingLayout.frostBlur = FROST_BLUR_DEFAULT;
  if (!workingLayout.theme) workingLayout.theme = { ...THEME_DEFAULTS };
  // Seat points (Round 21): seed device-local seat offsets so they're editable
  // + exported. Defaults match the code's placement values.
  workingLayout.microscope.seatOffset ??= [...MICROSCOPE_SEAT_DEFAULT];
  workingLayout.analyzer ??= { ...ANALYZER_DEFAULT };
  workingLayout.analyzer.seatOffset ??= [...ANALYZER_SEAT_DEFAULT];
  // Scatter region (Round 22): seed the corkboard's sticky scatter region.
  {
    const cork = workingLayout.zones.find((z) => z.id === 'corkboard');
    if (cork) cork.scatterRegion ??= { ...CORK_SCATTER_DEFAULT };
  }

  /** The clue TYPE (ItemStyle) of a zone id — clue items scale per type. */
  const styleOfZone = (zoneId: string): ItemStyle | null =>
    workingLayout.zones.find((z) => z.id === zoneId)?.itemStyle ?? null;

  /** Write one type's scale, live-apply to all its items, sync slider + save. */
  function applyItemTypeScale(style: ItemStyle, scale: number): void {
    const clamped = THREE.MathUtils.clamp(scale, SCALE_MIN, SCALE_MAX);
    (workingLayout.itemScales ??= { ...ITEM_SCALES_DEFAULTS })[style] = clamped;
    renderer.devSetItemScale(style, clamped);
    const input = ui.itemSliders.get(style);
    if (input) input.value = String(clamped);
    const label = ui.itemValues.get(style);
    if (label) label.textContent = clamped.toFixed(2);
    scheduleSave();
  }

  // Reveal the zone gizmos.
  refs.gizmoGroup.visible = true;

  // ── build the editable entries ───────────────────────────────────
  const entries = new Map<string, Entry>();

  const singleton = (
    key: string,
    obj: THREE.Object3D,
    target: {
      position: [number, number, number];
      rotationY?: number;
      rotation?: [number, number, number];
      scale?: number;
    },
    rotIndex: 'rotationY' | 'rotationYaw',
  ) => {
    entries.set(key, {
      key,
      obj,
      getPos: () => [...target.position] as [number, number, number],
      setPos: (p) => {
        target.position = p;
        obj.position.set(p[0], p[1], p[2]);
      },
      getRotY: () => (rotIndex === 'rotationY' ? (target.rotationY ?? 0) : (target.rotation?.[1] ?? 0)),
      setRotY: (r) => {
        if (rotIndex === 'rotationY') {
          target.rotationY = r;
          obj.rotation.y = r;
        } else {
          if (target.rotation) target.rotation[1] = r;
          obj.rotation.y = r;
        }
      },
      getScale: () => target.scale ?? 1,
      setScale: (s) => {
        target.scale = s;
        obj.scale.setScalar(s);
      },
    });
  };

  singleton('monitor', refs.editable.get('monitor')!, workingLayout.monitor, 'rotationYaw');
  singleton('microscope', refs.editable.get('microscope')!, workingLayout.microscope, 'rotationY');

  // The analyzer is a benchtop prop with a yaw + scale (like the microscope).
  // Its anchor defaults to ANALYZER_DEFAULT in code; ensure the working layout
  // carries an editable copy so moves/scale are exported.
  workingLayout.analyzer ??= { ...ANALYZER_DEFAULT };
  singleton('analyzer', refs.editable.get('analyzer')!, workingLayout.analyzer, 'rotationY');

  // The lamp OBJECT was removed in Round 20 — only its invisible SpotLight rig
  // remains. It stays a bare position anchor (aim is boot-computed) so the light
  // can still be repositioned. `lamp` may be absent from a stale/removed layout;
  // guard so the editor never crashes, and don't invent one if it isn't there.
  const lampObj = refs.editable.get('lamp');
  if (lampObj && workingLayout.lamp) {
    const lampAnchor = workingLayout.lamp;
    entries.set('lamp', {
      key: 'lamp',
      obj: lampObj,
      getPos: () => [...lampAnchor.position] as [number, number, number],
      setPos: (p) => {
        lampAnchor.position = p;
        lampObj.position.set(p[0], p[1], p[2]);
      },
      getRotY: () => 0,
      setRotY: () => {},
      getScale: () => lampAnchor.scale ?? 1,
      setScale: (s) => {
        lampAnchor.scale = s;
        lampObj.scale.setScalar(s);
      },
    });
  }

  for (const prop of workingLayout.props) {
    const obj = refs.editable.get(`prop:${prop.id}`);
    if (obj) propEntry(entries, `prop:${prop.id}`, obj, prop);
  }

  for (const zone of workingLayout.zones) {
    const giz = refs.editable.get(`zone:${zone.id}`);
    if (giz) zoneEntry(entries, `zone:${zone.id}`, giz, refs.zoneBodies.get(`zone:${zone.id}`), zone, renderer);
  }

  // ── selection + highlight ────────────────────────────────────────
  const raycaster = new THREE.Raycaster();
  raycaster.params.Line = { threshold: 0.1 };
  let selection: Selection = null;
  let helper: THREE.BoxHelper | null = null;

  // ── axis gizmo (arrows + fat invisible grab handles) ─────────────
  const gizmo = new THREE.Group();
  gizmo.visible = false;
  gizmo.renderOrder = 1001;
  const AXES: { axis: 'x' | 'y' | 'z'; dir: THREE.Vector3; color: number }[] = [
    { axis: 'x', dir: new THREE.Vector3(1, 0, 0), color: 0xff4d4d },
    { axis: 'y', dir: new THREE.Vector3(0, 1, 0), color: 0x4dff6a },
    { axis: 'z', dir: new THREE.Vector3(0, 0, 1), color: 0x4d8bff },
  ];
  const handles: THREE.Mesh[] = [];
  for (const a of AXES) {
    const arrow = new THREE.ArrowHelper(a.dir, new THREE.Vector3(0, 0, 0), 1.6, a.color, 0.4, 0.22);
    (arrow.line.material as THREE.LineBasicMaterial).depthTest = false;
    (arrow.cone.material as THREE.MeshBasicMaterial).depthTest = false;
    arrow.renderOrder = 1001;
    gizmo.add(arrow);

    // Invisible fat cylinder grab-handle aligned along this axis.
    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 1.6, 8),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    // Cylinder is +y by default; orient it along the axis and center on the half-length.
    handle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), a.dir);
    handle.position.copy(a.dir).multiplyScalar(0.8);
    handle.userData.axis = a.axis;
    handles.push(handle);
    gizmo.add(handle);
  }
  scene.add(gizmo);

  const selectedObj = (): THREE.Object3D | null =>
    selection ? (selection.kind === 'entry' ? selection.entry.obj : selection.group) : null;

  const positionGizmo = (): void => {
    const obj = selectedObj();
    if (!obj) {
      gizmo.visible = false;
      return;
    }
    gizmo.visible = true;
    obj.getWorldPosition(gizmo.position);
  };

  const select = (sel: Selection): void => {
    selection = sel;
    if (helper) {
      scene.remove(helper);
      helper.geometry.dispose();
      helper = null;
    }
    const obj = selectedObj();
    if (obj) {
      helper = new THREE.BoxHelper(obj, 0xe8c86a);
      (helper.material as THREE.LineBasicMaterial).depthTest = false;
      helper.renderOrder = 1000;
      scene.add(helper);
    }
    positionGizmo();
    updateReadout();
  };

  const refreshHelper = (): void => {
    const obj = selectedObj();
    if (helper && obj) helper.setFromObject(obj);
    positionGizmo();
  };

  // ── DOM: banner + readout + buttons ──────────────────────────────
  const ui = buildUi();
  document.body.appendChild(ui.root);

  function updateReadout(): void {
    if (!selection) {
      ui.readout.textContent = 'nothing selected — click an object or a clue';
      return;
    }
    if (selection.kind === 'item') {
      const ov = workingLayout.slotOverrides?.[selection.zoneId]?.[selection.slotIndex];
      const p = ov?.position ?? [0, 0, 0];
      const r = ov?.rotation ?? [0, 0, 0];
      const style = styleOfZone(selection.zoneId);
      const s = style ? workingLayout.itemScales?.[style] ?? 1 : 1;
      ui.readout.textContent =
        `item:${selection.zoneId}[${selection.slotIndex}]  (type: ${style ?? '?'})\n` +
        `local offset  [${p.map((n) => n.toFixed(2)).join(', ')}]\n` +
        `rotationY off  ${r[1].toFixed(3)}\n` +
        `${style ?? 'type'} scale  ${s.toFixed(2)}  · scroll resizes ALL ${style ?? ''}`;
      return;
    }
    const e = selection.entry;
    const p = e.getPos();
    ui.readout.textContent =
      `${e.key}\n` +
      `position  [${p.map((n) => n.toFixed(2)).join(', ')}]\n` +
      `rotationY  ${e.getRotY().toFixed(3)}\n` +
      `scale  ${e.getScale().toFixed(2)}`;
  }

  // ── undo stack ───────────────────────────────────────────────────
  const undoStack: SceneSet[] = [];
  // Set later (after the lighting UI is built) so undo can re-apply lighting.
  let lightingUndoHook: (() => void) | null = null;
  function pushUndo(): void {
    undoStack.push(structuredClone(workingLayout));
    if (undoStack.length > UNDO_MAX) undoStack.shift();
  }
  function undo(): void {
    const prev = undoStack.pop();
    if (!prev) return;
    // Restore the layout data; live objects update best-effort (a reload
    // gives full fidelity — item reflow, light re-aim).
    Object.assign(workingLayout, structuredClone(prev));
    if (!workingLayout.slotOverrides) workingLayout.slotOverrides = {};
    if (!workingLayout.lighting) workingLayout.lighting = { ...LIGHTING_DEFAULTS };
    if (!workingLayout.ui) workingLayout.ui = { ...UI_DEFAULTS };
    if (!workingLayout.itemScales) workingLayout.itemScales = { ...ITEM_SCALES_DEFAULTS };
    if (!workingLayout.monitor.screenFit) workingLayout.monitor.screenFit = { ...SCREEN_FIT_DEFAULTS };
    if (workingLayout.frostBlur === undefined) workingLayout.frostBlur = FROST_BLUR_DEFAULT;
    if (!workingLayout.theme) workingLayout.theme = { ...THEME_DEFAULTS };
    // Re-apply entry transforms to live objects.
    reapplyEntriesFromLayout();
    // Re-apply the restored per-type item scales live.
    for (const s of ITEM_SLIDERS) {
      renderer.devSetItemScale(s.key, workingLayout.itemScales![s.key] ?? 1);
    }
    // Re-apply lighting live + resync its sliders (defined below in scope).
    lightingUndoHook?.();
    // Re-apply the slot override for EVERY clue item (defaulting to a zero
    // offset when the restored layout has none) so an undone item move snaps
    // back even if it had newly created an override entry. Zone-follow deltas
    // from moved zones fully settle on reload; slot overrides re-derive cleanly.
    // EXCEPTION: corkboard slots WITHOUT an override are scatter-placed, not
    // grid-placed — devSetScatterRegion below re-derives those.
    for (const h of renderer.devItemHandles()) {
      const ov = workingLayout.slotOverrides?.[h.zoneId]?.[h.slotIndex];
      if (!ov && h.zoneId === 'corkboard') continue;
      renderer.devApplySlotOverride(
        h.zoneId,
        h.slotIndex,
        ov?.position ?? [0, 0, 0],
        ov?.rotation ?? [0, 0, 0],
      );
    }
    // Restore the scatter region + re-scatter override-less cork stickies.
    const corkZone = workingLayout.zones.find((z) => z.id === 'corkboard');
    renderer.devSetScatterRegion(
      corkZone?.scatterRegion ?? { ...CORK_SCATTER_DEFAULT },
      corkOverriddenSlots(),
    );
    persistNow();
    refreshHelper();
    updateReadout();
    ui.flash('undo ✓');
  }

  /** Re-sync every entry's live object to the current workingLayout values. */
  function reapplyEntriesFromLayout(): void {
    const byId = <T extends { id: string }>(arr: T[]) => new Map(arr.map((x) => [x.id, x]));
    const props = byId(workingLayout.props);
    const zones = byId(workingLayout.zones);
    for (const e of entries.values()) {
      if (e.key.startsWith('prop:')) {
        const p = props.get(e.key.slice(5));
        if (p) {
          e.obj.position.set(...p.position);
          e.obj.rotation.y = p.rotationY;
          e.obj.scale.setScalar(p.scale ?? 1);
        }
      } else if (e.key.startsWith('zone:')) {
        const z = zones.get(e.key.slice(5));
        if (z) {
          e.obj.position.set(...z.position);
          e.obj.rotation.y = z.rotation[1];
          e.body?.position.set(...z.position);
          e.body?.rotation.set(...z.rotation);
          e.body?.scale.setScalar(z.scale ?? 1);
        }
      } else if (e.key === 'monitor') {
        e.obj.position.set(...workingLayout.monitor.position);
        e.obj.rotation.y = workingLayout.monitor.rotation[1];
        e.obj.scale.setScalar(workingLayout.monitor.scale ?? 1);
      } else if (e.key === 'microscope') {
        e.obj.position.set(...workingLayout.microscope.position);
        e.obj.rotation.y = workingLayout.microscope.rotationY;
        e.obj.scale.setScalar(workingLayout.microscope.scale ?? 1);
      } else if (e.key === 'analyzer' && workingLayout.analyzer) {
        e.obj.position.set(...workingLayout.analyzer.position);
        e.obj.rotation.y = workingLayout.analyzer.rotationY;
        e.obj.scale.setScalar(workingLayout.analyzer.scale ?? 1);
      } else if (e.key === 'lamp' && workingLayout.lamp) {
        e.obj.position.set(...workingLayout.lamp.position);
        e.obj.scale.setScalar(workingLayout.lamp.scale ?? 1);
      }
    }
  }

  // ── pointer: pick + drag ─────────────────────────────────────────
  let dragging = false;
  let dragMode: 'plane' | 'wall' | 'axis' = 'plane';
  /** Grab offset: objectPos − hit (so newPos = hit + grabOffset). */
  const grabOffset = new THREE.Vector3();
  /** Axis-drag: the parameter t0 along the axis line at grab, plus grab pos. */
  let axisGrabParam = 0;
  const axisOrigin = new THREE.Vector3();
  const axisDir = new THREE.Vector3();
  const axisGrabPos = new THREE.Vector3();
  /** For item drags: the item's world position at grab. */
  const itemGrabWorld = new THREE.Vector3();

  const ndcFrom = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
  };

  const isWall = (entry: Entry) => entry.getPos()[2] < -4;

  const clampPos = (x: number, y: number, z: number): [number, number, number] => [
    THREE.MathUtils.clamp(x, CLAMP.xMin, CLAMP.xMax),
    THREE.MathUtils.clamp(y, CLAMP.yMin, CLAMP.yMax),
    THREE.MathUtils.clamp(z, CLAMP.zMin, CLAMP.zMax),
  ];

  const snapMaybe = (v: number, ctrl: boolean) => (ctrl ? Math.round(v / GRID) * GRID : v);

  /** Ray-plane hit with a validity guard (reject misses + far/near-horizontal). */
  const planeHit = (plane: THREE.Plane): THREE.Vector3 | null => {
    const p = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, p)) return null;
    // Reject intersections absurdly far from the camera (near-parallel rays).
    if (p.distanceTo(camera.position) > 60) return null;
    return p;
  };

  /** Closest point PARAMETER on the axis line to the pointer ray (line-line). */
  const closestAxisParam = (): number | null => {
    // Axis line: axisOrigin + t * axisDir. Ray: o + s * d.
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    const w0 = new THREE.Vector3().subVectors(axisOrigin, o);
    const a = axisDir.dot(axisDir); // = 1 (unit)
    const b = axisDir.dot(d);
    const c = d.dot(d); // = 1
    const dd = axisDir.dot(w0);
    const e = d.dot(w0);
    const denom = a * c - b * b;
    if (Math.abs(denom) < 1e-5) return null; // near-parallel: bail this move
    // t along the axis at the mutual closest approach.
    return (b * e - c * dd) / denom;
  };

  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    raycaster.setFromCamera(ndcFrom(e), camera);

    // 1) Handles FIRST (before object/body/item picking).
    if (gizmo.visible) {
      const hHit = raycaster.intersectObjects(handles, false)[0];
      if (hHit) {
        beginAxisDrag(hHit.object.userData.axis as 'x' | 'y' | 'z', e);
        return;
      }
    }

    // 2) Editable objects (props / monitor / lamp / microscope / zone bodies +
    //    gizmos) AND 3) individual clue items — raycast both, then pick the
    //    CLOSER hit. A clue item usually sits in front of its zone body (a
    //    sticky note over the corkboard), so a nearest-hit compare lets you
    //    grab the note without the body intercepting it. Ties break toward
    //    the editable object (bodies are the coarse "whole zone" handle).
    const objs = [...entries.values()].map((en) => en.obj);
    const bodies = [...entries.values()].filter((en) => en.body).map((en) => en.body!);
    const eHit = raycaster.intersectObjects([...objs, ...bodies], true)[0];
    let entry: Entry | undefined;
    if (eHit) {
      entry = [...entries.values()].find(
        (en) => isAncestor(en.obj, eHit.object) || (en.body && isAncestor(en.body, eHit.object)),
      );
    }

    const itemGroups = renderer.devItemHandles();
    const iHit = raycaster.intersectObjects(itemGroups.map((h) => h.group), true)[0];
    const itemHandle = iHit ? itemGroups.find((h) => isAncestor(h.group, iHit.object)) : undefined;

    // Prefer the clue item when it is strictly closer than the editable hit
    // (or when nothing editable was hit at all).
    const itemWins = itemHandle && (!eHit || (iHit && iHit.distance < eHit.distance - 1e-4));
    if (itemWins && itemHandle) {
      select({ kind: 'item', id: itemHandle.id, zoneId: itemHandle.zoneId, slotIndex: itemHandle.slotIndex, group: itemHandle.group });
      beginItemDrag();
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (entry) {
      select({ kind: 'entry', entry });
      beginBodyDrag(entry, e);
      return;
    }
    if (itemHandle) {
      select({ kind: 'item', id: itemHandle.id, zoneId: itemHandle.zoneId, slotIndex: itemHandle.slotIndex, group: itemHandle.group });
      beginItemDrag();
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    select(null);
  };

  function beginBodyDrag(entry: Entry, e: PointerEvent): void {
    dragging = true;
    pushUndo(); // snapshot the PRE-drag state so undo restores it
    const cur = entry.getPos();
    const objPos = new THREE.Vector3(cur[0], cur[1], cur[2]);
    if (isWall(entry)) {
      dragMode = 'wall';
      const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -cur[2]);
      const hit = planeHit(plane);
      grabOffset.copy(hit ? objPos.clone().sub(hit) : new THREE.Vector3());
    } else {
      dragMode = 'plane';
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const hit = planeHit(plane);
      grabOffset.copy(hit ? objPos.clone().sub(hit) : new THREE.Vector3());
    }
    canvas.setPointerCapture(e.pointerId);
  }

  function beginAxisDrag(axis: 'x' | 'y' | 'z', e: PointerEvent): void {
    const obj = selectedObj();
    if (!obj) return;
    dragging = true;
    dragMode = 'axis';
    pushUndo(); // snapshot the PRE-drag state
    obj.getWorldPosition(axisGrabPos);
    axisOrigin.copy(axisGrabPos);
    axisDir.set(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
    const t = closestAxisParam();
    axisGrabParam = t ?? 0;
    canvas.setPointerCapture(e.pointerId);
  }

  function beginItemDrag(): void {
    dragging = true;
    dragMode = 'plane';
    pushUndo(); // snapshot the PRE-drag state
    if (selection?.kind === 'item') {
      selection.group.getWorldPosition(itemGrabWorld);
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -itemGrabWorld.y);
      const hit = planeHit(plane);
      grabOffset.copy(hit ? itemGrabWorld.clone().sub(hit) : new THREE.Vector3());
    }
  }

  const onMove = (e: PointerEvent): void => {
    if (!dragging || !selection) return;
    raycaster.setFromCamera(ndcFrom(e), camera);
    const ctrl = e.ctrlKey || e.metaKey;

    if (selection.kind === 'item') {
      moveItem(selection, ctrl);
      return;
    }

    const entry = selection.entry;
    if (dragMode === 'axis') {
      const t = closestAxisParam();
      if (t === null) return; // near-parallel — ignore this move
      const delta = t - axisGrabParam;
      const nw = axisGrabPos.clone().addScaledVector(axisDir, delta);
      let [x, y, z] = clampPos(nw.x, nw.y, nw.z);
      x = snapMaybe(x, ctrl);
      y = snapMaybe(y, ctrl);
      z = snapMaybe(z, ctrl);
      applyEntryPos(entry, [x, y, z]);
    } else {
      const cur = entry.getPos();
      const plane =
        dragMode === 'wall'
          ? new THREE.Plane(new THREE.Vector3(0, 0, 1), -cur[2])
          : new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const hit = planeHit(plane);
      if (!hit) return; // missed / too far — ignore (no teleport)
      const np = hit.clone().add(grabOffset);
      let x: number, y: number, z: number;
      if (dragMode === 'wall') {
        // Wall: move x/y, keep z fixed.
        [x, y, z] = clampPos(np.x, np.y, cur[2]);
      } else {
        // Desk: move x/z, keep y.
        [x, y, z] = clampPos(np.x, cur[1], np.z);
      }
      x = snapMaybe(x, ctrl);
      if (dragMode === 'wall') y = snapMaybe(y, ctrl);
      z = snapMaybe(z, ctrl);
      applyEntryPos(entry, [x, y, z]);
    }
    refreshHelper();
    updateReadout();
    scheduleSave();
  };

  /** Apply a new position to an entry, moving its zone's clue items live. */
  function applyEntryPos(entry: Entry, p: [number, number, number]): void {
    if (entry.zoneId) {
      const before = entry.getPos();
      entry.setPos(p);
      const delta = new THREE.Vector3(p[0] - before[0], p[1] - before[1], p[2] - before[2]);
      if (delta.lengthSq() > 0) renderer.devMoveZoneItems(entry.zoneId, delta);
    } else {
      entry.setPos(p);
    }
  }

  /** Move an individual clue item: compute the world delta, inverse-rotate it
   *  into zone-local space (zone Y-rotation only), accumulate into the
   *  slotOverride, and live-apply. */
  function moveItem(sel: ItemSel, ctrl: boolean): void {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -itemGrabWorld.y);
    const hit = planeHit(plane);
    if (!hit) return;
    const newWorld = hit.clone().add(grabOffset);
    let nx = THREE.MathUtils.clamp(newWorld.x, CLAMP.xMin, CLAMP.xMax);
    let nz = THREE.MathUtils.clamp(newWorld.z, CLAMP.zMin, CLAMP.zMax);
    nx = snapMaybe(nx, ctrl);
    nz = snapMaybe(nz, ctrl);
    const worldDelta = new THREE.Vector3(nx - itemGrabWorld.x, 0, nz - itemGrabWorld.z);

    // Inverse-rotate the world delta by the zone's Y-rotation to get a
    // zone-local offset delta.
    const zone = workingLayout.zones.find((z) => z.id === sel.zoneId);
    const ry = zone ? zone.rotation[1] : 0;
    const localDelta = worldDelta.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -ry);

    const ov = ensureOverride(sel.zoneId, sel.slotIndex);
    const pos = ov.position ?? [0, 0, 0];
    ov.position = [pos[0] + localDelta.x, pos[1] + localDelta.y, pos[2] + localDelta.z];

    // Advance the grab anchor so accumulation stays incremental.
    itemGrabWorld.set(nx, itemGrabWorld.y, nz);

    liveApplyItem(sel);
    refreshHelper();
    updateReadout();
    scheduleSave();
  }

  /**
   * Apply an explicit WORLD-space (dx,dz) move to a clue item — the same
   * accumulate-into-slotOverride math as a pointer drag, but driven directly.
   * Used by the dev/verification handle (the throttled preview can't easily
   * synthesize a full pointer drag). Writes a real slotOverride entry.
   */
  function applyItemWorldDelta(sel: ItemSel, dx: number, dz: number): void {
    const worldDelta = new THREE.Vector3(dx, 0, dz);
    const zone = workingLayout.zones.find((z) => z.id === sel.zoneId);
    const ry = zone ? zone.rotation[1] : 0;
    const localDelta = worldDelta.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -ry);
    const ov = ensureOverride(sel.zoneId, sel.slotIndex);
    const pos = ov.position ?? [0, 0, 0];
    ov.position = [pos[0] + localDelta.x, pos[1] + localDelta.y, pos[2] + localDelta.z];
    liveApplyItem(sel);
    refreshHelper();
    updateReadout();
    persistNow();
  }

  /** Slot indexes the working layout currently overrides on the corkboard. */
  function corkOverriddenSlots(): number[] {
    return Object.keys(workingLayout.slotOverrides?.corkboard ?? {}).map(Number);
  }

  function ensureOverride(zoneId: string, slotIndex: number) {
    const map = (workingLayout.slotOverrides ??= {});
    const zoneMap = (map[zoneId] ??= {});
    let ov = zoneMap[slotIndex];
    if (!ov) {
      ov = zoneMap[slotIndex] = {};
      // Corkboard: a NEW override takes over from the scatter placement, so
      // seed it with the scatter→grid delta — the note stays exactly where it
      // sits (explicit placement wins from here; no snap to the grid base).
      if (zoneId === 'corkboard') {
        const seed = renderer.devCorkScatterDelta(slotIndex);
        if (seed) {
          ov.position = seed.position;
          ov.rotation = seed.rotation;
        }
      }
    }
    return ov;
  }

  function liveApplyItem(sel: ItemSel): void {
    const ov = workingLayout.slotOverrides?.[sel.zoneId]?.[sel.slotIndex] ?? {};
    renderer.devApplySlotOverride(
      sel.zoneId,
      sel.slotIndex,
      ov.position ?? [0, 0, 0],
      ov.rotation ?? [0, 0, 0],
    );
  }

  const onUp = (e: PointerEvent): void => {
    if (dragging) {
      dragging = false;
      // The pre-drag snapshot was taken in the begin* handler, so nothing to
      // push here — the drag is one undoable step.
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    }
  };

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);

  // ── keyboard: rotate + nudge + scale + undo ──────────────────────
  addEventListener('keydown', (e: KeyboardEvent) => {
    // Undo (Ctrl/Cmd+Z) works regardless of selection.
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      undo();
      return;
    }
    // H hides/shows the layout panel (works regardless of selection; skipped
    // while a slider has focus so keyboard slider nudges aren't hijacked).
    if (
      (e.key === 'h' || e.key === 'H') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !(e.target instanceof HTMLInputElement)
    ) {
      e.preventDefault();
      ui.togglePanel();
      return;
    }
    if (!selection) return;

    // Scale via +/- (mirrors the scroll wheel).
    if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') {
      adjustScale(e.key === '+' || e.key === '=' ? SCALE_STEP : -SCALE_STEP);
      e.preventDefault();
      return;
    }

    if (selection.kind === 'item') {
      itemKey(e);
      return;
    }

    const entry = selection.entry;
    const step = 0.05 * (e.shiftKey ? 5 : 1);
    const cur = entry.getPos();
    const isHandled =
      ['q', 'Q', 'e', 'E', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key);
    if (!isHandled) return;
    pushUndo(); // snapshot BEFORE this discrete edit so undo reverts it
    if (e.key === 'q' || e.key === 'Q') {
      entry.setRotY(entry.getRotY() - 0.05);
    } else if (e.key === 'e' || e.key === 'E') {
      entry.setRotY(entry.getRotY() + 0.05);
    } else if (e.key === 'ArrowLeft') {
      applyEntryPos(entry, clampPos(cur[0] - step, cur[1], cur[2]));
    } else if (e.key === 'ArrowRight') {
      applyEntryPos(entry, clampPos(cur[0] + step, cur[1], cur[2]));
    } else if (e.key === 'ArrowUp') {
      // Wall items nudge in +y (up the wall); desk items in −z (away).
      applyEntryPos(
        entry,
        isWall(entry) ? clampPos(cur[0], cur[1] + step, cur[2]) : clampPos(cur[0], cur[1], cur[2] - step),
      );
    } else if (e.key === 'ArrowDown') {
      applyEntryPos(
        entry,
        isWall(entry) ? clampPos(cur[0], cur[1] - step, cur[2]) : clampPos(cur[0], cur[1], cur[2] + step),
      );
    }
    e.preventDefault();
    refreshHelper();
    updateReadout();
    scheduleSave();
  });

  /** Q/E writes a zone-local rotationY offset for the selected clue item. */
  function itemKey(e: KeyboardEvent): void {
    if (selection?.kind !== 'item') return;
    if (e.key !== 'q' && e.key !== 'Q' && e.key !== 'e' && e.key !== 'E') return;
    pushUndo(); // snapshot BEFORE the edit
    const d = e.key === 'q' || e.key === 'Q' ? -0.05 : 0.05;
    const ov = ensureOverride(selection.zoneId, selection.slotIndex);
    const r = ov.rotation ?? [0, 0, 0];
    ov.rotation = [r[0], r[1] + d, r[2]];
    liveApplyItem(selection);
    e.preventDefault();
    refreshHelper();
    updateReadout();
    scheduleSave();
  }

  // ── scroll wheel = scale ─────────────────────────────────────────
  canvas.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!selection) return;
      e.preventDefault();
      adjustScale(e.deltaY < 0 ? SCALE_STEP : -SCALE_STEP);
    },
    { passive: false },
  );

  function adjustScale(delta: number): void {
    if (!selection) return;
    pushUndo(); // snapshot BEFORE the scale step
    if (selection.kind === 'item') {
      // Scaling a clue now resizes its whole TYPE (uniform per style), not one
      // slot — so tubes/slides/stickies stay consistent across every draft.
      const style = styleOfZone(selection.zoneId);
      if (style) applyItemTypeScale(style, (workingLayout.itemScales?.[style] ?? 1) + delta);
    } else {
      const entry = selection.entry;
      const next = THREE.MathUtils.clamp(entry.getScale() + delta, SCALE_MIN, SCALE_MAX);
      entry.setScale(next);
    }
    refreshHelper();
    updateReadout();
    scheduleSave();
  }

  // ── persistence: debounced override write ────────────────────────
  let saveTimer = 0;
  function scheduleSave(): void {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(persistNow, 250);
  }
  function persistNow(): void {
    localStorage.setItem(LAYOUT_OVERRIDE_KEY, JSON.stringify(workingLayout));
  }

  // ── buttons ──────────────────────────────────────────────────────
  ui.exportBtn.addEventListener('click', () => {
    const json = JSON.stringify(workingLayout, null, 2);
    void navigator.clipboard?.writeText(json).catch(() => {});
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'layout.json';
    a.click();
    URL.revokeObjectURL(a.href);
    ui.exportBtn.textContent = 'Copied + downloaded ✓';
    setTimeout(() => (ui.exportBtn.textContent = 'Export'), 1400);
  });

  ui.resetBtn.addEventListener('click', () => {
    localStorage.removeItem(LAYOUT_OVERRIDE_KEY);
    location.reload();
  });

  // ── Open folder toggle ───────────────────────────────────────────
  // Folder docs live in a hidden fan while the folder is closed, so they can't
  // be positioned. This toggle OPENS the folder (fans the docs out, makes them
  // visible + individually selectable/draggable exactly like stickies). The
  // open/closed state is a layout-editing convenience — it is NEVER exported.
  let folderOpen = false;
  ui.folderBtn.addEventListener('click', () => {
    folderOpen = renderer.toggleFolder();
    ui.folderBtn.textContent = folderOpen ? 'Close folder' : 'Open folder';
    refreshHelper(); // the docs reflowed; keep the gizmo/box on the selection
  });

  // ── Lighting sliders ─────────────────────────────────────────────
  /** Push the current workingLayout.lighting values into the slider UI. */
  function syncLightingUi(): void {
    const L = workingLayout.lighting ?? LIGHTING_DEFAULTS;
    for (const s of LIGHT_SLIDERS) {
      const input = ui.lightSliders.get(s.key)!;
      const label = ui.lightValues.get(s.key)!;
      input.value = String(L[s.key]);
      label.textContent = s.step >= 1 ? String(Math.round(L[s.key])) : L[s.key].toFixed(2);
    }
  }
  /** Apply the full lighting set to the live scene. */
  function applyLightingLive(): void {
    renderer.setLighting(workingLayout.lighting ?? LIGHTING_DEFAULTS);
  }
  for (const s of LIGHT_SLIDERS) {
    const input = ui.lightSliders.get(s.key)!;
    // Snapshot once at the start of a drag so the whole adjustment is one undo.
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const L = (workingLayout.lighting ??= { ...LIGHTING_DEFAULTS });
      L[s.key] = Number(input.value);
      ui.lightValues.get(s.key)!.textContent = s.step >= 1 ? String(Math.round(L[s.key])) : L[s.key].toFixed(2);
      renderer.setLighting({ [s.key]: L[s.key] } as Partial<LightingSettings>);
      scheduleSave();
    });
  }
  syncLightingUi();
  applyLightingLive();

  // ── UI sliders (bubble dwell) ────────────────────────────────────
  /** Push the current workingLayout.ui values into the slider UI. */
  function syncUiUi(): void {
    const U = workingLayout.ui ?? UI_DEFAULTS;
    for (const s of UI_SLIDERS) {
      const input = ui.uiSliders.get(s.key)!;
      const label = ui.uiValues.get(s.key)!;
      input.value = String(U[s.key]);
      label.textContent = fmtUiValue(s.step, U[s.key]);
    }
  }
  for (const s of UI_SLIDERS) {
    const input = ui.uiSliders.get(s.key)!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const U = (workingLayout.ui ??= { ...UI_DEFAULTS });
      U[s.key] = Number(input.value);
      ui.uiValues.get(s.key)!.textContent = fmtUiValue(s.step, U[s.key]);
      // No live scene effect (bubble sizing reads at game boot); just persist.
      scheduleSave();
    });
  }
  syncUiUi();

  // ── Item-size sliders (uniform per clue TYPE) ────────────────────
  /** Push the current workingLayout.itemScales values into the slider UI. */
  function syncItemUi(): void {
    const S = workingLayout.itemScales ?? ITEM_SCALES_DEFAULTS;
    for (const s of ITEM_SLIDERS) {
      const input = ui.itemSliders.get(s.key)!;
      const label = ui.itemValues.get(s.key)!;
      input.value = String(S[s.key]);
      label.textContent = (S[s.key] ?? 1).toFixed(2);
    }
  }
  /** Apply every type scale to the live scene (all items snap to their type). */
  function applyItemScalesLive(): void {
    const S = workingLayout.itemScales ?? ITEM_SCALES_DEFAULTS;
    for (const s of ITEM_SLIDERS) renderer.devSetItemScale(s.key, S[s.key] ?? 1);
  }
  for (const s of ITEM_SLIDERS) {
    const input = ui.itemSliders.get(s.key)!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const S = (workingLayout.itemScales ??= { ...ITEM_SCALES_DEFAULTS });
      S[s.key] = Number(input.value);
      ui.itemValues.get(s.key)!.textContent = S[s.key].toFixed(2);
      renderer.devSetItemScale(s.key, S[s.key]);
      scheduleSave();
    });
  }
  syncItemUi();
  applyItemScalesLive();

  // ── Screen-fit sliders (the live CRT plane, monitor-local) ───────
  /** Push workingLayout.monitor.screenFit into the slider UI. */
  function syncScreenUi(): void {
    const F = workingLayout.monitor.screenFit ?? SCREEN_FIT_DEFAULTS;
    for (const s of SCREEN_SLIDERS) {
      const input = ui.screenSliders.get(s.key)!;
      const label = ui.screenValues.get(s.key)!;
      input.value = String(F[s.key]);
      label.textContent = F[s.key].toFixed(2);
    }
  }
  /** Apply the full screen rect to the live plane (+ recompute hotspot/pose). */
  function applyScreenLive(): void {
    renderer.devSetScreenFit(workingLayout.monitor.screenFit ?? SCREEN_FIT_DEFAULTS);
  }
  for (const s of SCREEN_SLIDERS) {
    const input = ui.screenSliders.get(s.key)!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const F = (workingLayout.monitor.screenFit ??= { ...SCREEN_FIT_DEFAULTS });
      F[s.key] = Number(input.value);
      ui.screenValues.get(s.key)!.textContent = F[s.key].toFixed(2);
      renderer.devSetScreenFit(F); // live: the plane visibly moves/resizes
      scheduleSave();
    });
  }
  syncScreenUi();

  // ── Screen-rotation sliders (pitch/yaw/roll, shown in DEGREES) ───
  /** Push screenFit.rx/ry/rz (radians) into the rotation sliders as degrees. */
  function syncScreenRotUi(): void {
    const F = workingLayout.monitor.screenFit ?? SCREEN_FIT_DEFAULTS;
    for (const s of SCREEN_ROT_SLIDERS) {
      const input = ui.screenRotSliders.get(s.key)!;
      const deg = THREE.MathUtils.radToDeg(F[s.key] ?? 0);
      input.value = String(deg);
      ui.screenRotValues.get(s.key)!.textContent = `${deg.toFixed(1)}°`;
    }
  }
  for (const s of SCREEN_ROT_SLIDERS) {
    const input = ui.screenRotSliders.get(s.key)!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const F = (workingLayout.monitor.screenFit ??= { ...SCREEN_FIT_DEFAULTS });
      const deg = Number(input.value);
      F[s.key] = THREE.MathUtils.degToRad(deg); // schema stores radians
      ui.screenRotValues.get(s.key)!.textContent = `${deg.toFixed(1)}°`;
      renderer.devSetScreenFit(F); // live: the panel visibly rotates
      scheduleSave();
    });
  }
  syncScreenRotUi();

  // ── Frost-blur slider (the frosted wall's roughness) ─────────────
  function syncFrostUi(): void {
    const v = workingLayout.frostBlur ?? FROST_BLUR_DEFAULT;
    const input = ui.frostSliders.get('frostBlur')!;
    input.value = String(v);
    ui.frostValues.get('frostBlur')!.textContent = v.toFixed(2);
  }
  {
    const input = ui.frostSliders.get('frostBlur')!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      workingLayout.frostBlur = Number(input.value);
      ui.frostValues.get('frostBlur')!.textContent = workingLayout.frostBlur.toFixed(2);
      renderer.devSetFrostBlur(workingLayout.frostBlur); // live wall roughness
      scheduleSave();
    });
  }
  syncFrostUi();
  renderer.devSetFrostBlur(workingLayout.frostBlur ?? FROST_BLUR_DEFAULT);

  // ── Colors (theme) — curated Utopian Scholastic knobs (Round 24) ──
  const themeRef = (): ThemeSettings => (workingLayout.theme ??= { ...THEME_DEFAULTS });
  /** Push the current theme values into the color inputs + font dropdowns. */
  function syncThemeUi(): void {
    const T = themeRef();
    for (const d of THEME_COLOR_DEFS) {
      const input = ui.themeColors.get(d.key)!;
      input.value = T[d.key];
    }
    for (const d of THEME_FONT_DEFS) {
      const sel = ui.themeFonts.get(d.key)!;
      // A stack not in the preset list (hand-edited layout.json) still shows.
      if (![...sel.options].some((o) => o.value === T[d.key])) {
        const opt = document.createElement('option');
        opt.value = T[d.key];
        opt.textContent = 'custom';
        sel.appendChild(opt);
      }
      sel.value = T[d.key];
    }
  }
  /** Apply the full theme to the live scene + CRT + CSS vars. */
  function applyThemeLive(): void {
    renderer.devSetTheme(themeRef());
  }
  for (const d of THEME_COLOR_DEFS) {
    const input = ui.themeColors.get(d.key)!;
    // One undo step per picker session (pointerdown fires as it opens).
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const T = themeRef();
      T[d.key] = input.value;
      renderer.devSetTheme({ [d.key]: input.value });
      scheduleSave();
    });
  }
  for (const d of THEME_FONT_DEFS) {
    const sel = ui.themeFonts.get(d.key)!;
    sel.addEventListener('pointerdown', () => pushUndo());
    sel.addEventListener('change', () => {
      const T = themeRef();
      T[d.key] = sel.value;
      renderer.devSetTheme({ [d.key]: sel.value });
      scheduleSave();
    });
  }
  syncThemeUi();
  applyThemeLive();

  // ── Seat-point sliders (device-LOCAL offsets + ghost marker) ─────
  // Pick Microscope or Analyzer, then fine-tune the seat's x/y/z in the
  // DEVICE'S local space — the ghost (a translucent slide/tube parented INTO
  // the device group) shows exactly where a placed item will rest, and moving
  // the device in Layout Mode visibly carries it along.
  let seatDevice: SeatDevice = 'microscope';
  const seatOffsetOf = (d: SeatDevice): SeatOffset =>
    d === 'microscope'
      ? (workingLayout.microscope.seatOffset ??= [...MICROSCOPE_SEAT_DEFAULT])
      : ((workingLayout.analyzer ??= { ...ANALYZER_DEFAULT }).seatOffset ??= [
          ...ANALYZER_SEAT_DEFAULT,
        ]);
  function syncSeatUi(): void {
    const off = seatOffsetOf(seatDevice);
    for (const s of SEAT_SLIDERS) {
      ui.seatSliders.get(String(s.key))!.value = String(off[s.key]);
      ui.seatValues.get(String(s.key))!.textContent = off[s.key].toFixed(2);
    }
    for (const [d, btn] of ui.seatBtns) {
      const active = d === seatDevice;
      btn.style.background = active ? '#e8c86a' : 'rgba(44, 48, 56, 0.9)';
      btn.style.color = active ? '#221c0c' : '#f0ead9';
      btn.style.fontWeight = active ? '600' : '400';
    }
  }
  /** Push both devices' offsets into the live renderer (ghosts + seated items). */
  function applySeatsLive(): void {
    renderer.devSetSeatOffset('microscope', seatOffsetOf('microscope'));
    renderer.devSetSeatOffset('analyzer', seatOffsetOf('analyzer'));
  }
  function showSeatGhosts(): void {
    renderer.devSeatGhost('microscope', seatDevice === 'microscope');
    renderer.devSeatGhost('analyzer', seatDevice === 'analyzer');
  }
  for (const [d, btn] of ui.seatBtns) {
    btn.addEventListener('click', () => {
      seatDevice = d;
      showSeatGhosts();
      syncSeatUi();
    });
  }
  for (const s of SEAT_SLIDERS) {
    const input = ui.seatSliders.get(String(s.key))!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const off = seatOffsetOf(seatDevice);
      off[s.key] = Number(input.value);
      ui.seatValues.get(String(s.key))!.textContent = off[s.key].toFixed(2);
      renderer.devSetSeatOffset(seatDevice, off); // ghost + any seated item follow
      scheduleSave();
    });
  }
  applySeatsLive();
  showSeatGhosts();
  syncSeatUi();

  // ── Scatter-region sliders (Round 22): the corkboard sticky scatter ─
  // Slider edits re-scatter the override-less notes LIVE and move the amber
  // region outline on the board (renderer.devSetScatterRegion does both).
  const scatterRegionRef = (): ScatterRegion => {
    const cork = workingLayout.zones.find((z) => z.id === 'corkboard')!;
    return (cork.scatterRegion ??= { ...CORK_SCATTER_DEFAULT });
  };
  function syncScatterUi(): void {
    const r = scatterRegionRef();
    for (const s of SCATTER_SLIDERS) {
      ui.scatterSliders.get(s.key)!.value = String(r[s.key]);
      ui.scatterValues.get(s.key)!.textContent = r[s.key].toFixed(2);
    }
  }
  for (const s of SCATTER_SLIDERS) {
    const input = ui.scatterSliders.get(s.key)!;
    input.addEventListener('pointerdown', () => pushUndo());
    input.addEventListener('keydown', () => pushUndo());
    input.addEventListener('input', () => {
      const r = scatterRegionRef();
      r[s.key] = Number(input.value);
      ui.scatterValues.get(s.key)!.textContent = r[s.key].toFixed(2);
      renderer.devSetScatterRegion(r, corkOverriddenSlots());
      scheduleSave();
    });
  }
  renderer.devScatterOutline(true); // visible while editing (all of Layout Mode)
  renderer.devSetScatterRegion(scatterRegionRef(), corkOverriddenSlots());
  syncScatterUi();

  // ── "Show all slots" ghost view toggle (Round 22) ─────────────────
  let slotsGhostsOn = false;
  ui.slotsBtn.addEventListener('click', () => {
    slotsGhostsOn = !slotsGhostsOn;
    renderer.devShowAllSlots(slotsGhostsOn);
    ui.slotsBtn.style.background = slotsGhostsOn ? '#e8c86a' : 'rgba(44, 48, 56, 0.9)';
    ui.slotsBtn.style.color = slotsGhostsOn ? '#221c0c' : '#f0ead9';
    ui.slotsBtn.style.fontWeight = slotsGhostsOn ? '600' : '400';
  });

  // Undo re-applies lighting + item scales + screen fit + frost + seats live +
  // resyncs every slider group. (The scatter region itself is re-applied
  // directly inside undo(), before this hook runs.)
  lightingUndoHook = () => {
    applyLightingLive();
    applyScreenLive();
    renderer.devSetFrostBlur(workingLayout.frostBlur ?? FROST_BLUR_DEFAULT);
    applySeatsLive();
    applyThemeLive();
    syncThemeUi();
    syncLightingUi();
    syncUiUi();
    syncItemUi();
    syncScreenUi();
    syncScreenRotUi();
    syncFrostUi();
    syncSeatUi();
    syncScatterUi();
  };

  updateReadout();

  // DEV debug handle (Layout Mode has no game boot, so `__deskPuzzle` is not
  // set here). Mirrors that handle for console-driving + automated checks.
  (window as unknown as Record<string, unknown>).__layoutEditor = {
    renderer,
    workingLayout,
    entries,
    handles,
    gizmo,
    getSelection: () => selection,
    select,
    selectByKey: (key: string) => {
      const e = entries.get(key);
      if (e) select({ kind: 'entry', entry: e });
    },
    // Select an individual clue item by id (mirrors a raycast pick), so a
    // verification harness can then scroll/scale it in the throttled preview.
    selectItemById: (id: string) => {
      const h = renderer.devItemHandles().find((x) => x.id === id);
      if (h) select({ kind: 'item', id: h.id, zoneId: h.zoneId, slotIndex: h.slotIndex, group: h.group });
    },
    applyItemTypeScale,
    styleOfZone,
    persistNow,
    // ── folder-doc editing (Task A) ──
    /** Open/close the folder (fans the docs out for editing). Returns open state. */
    toggleFolder: () => {
      folderOpen = renderer.toggleFolder();
      ui.folderBtn.textContent = folderOpen ? 'Close folder' : 'Open folder';
      refreshHelper();
      return folderOpen;
    },
    isFolderOpen: () => folderOpen,
    /** Select a clue by id, then move it by (dx,dz) world units (writes an override). */
    nudgeItem: (id: string, dx: number, dz: number) => {
      const h = renderer.devItemHandles().find((x) => x.id === id);
      if (!h) return;
      const sel: ItemSel = { kind: 'item', id: h.id, zoneId: h.zoneId, slotIndex: h.slotIndex, group: h.group };
      select(sel);
      pushUndo();
      applyItemWorldDelta(sel, dx, dz);
    },
    /** The current slotOverrides map (for verification asserts). */
    slotOverrides: () => workingLayout.slotOverrides,
    exportJson: () => JSON.stringify(workingLayout, null, 2),
    canvas,
    camera,
  };
}

// ── entry builders (kept out of the closure for readability) ────────

function propEntry(entries: Map<string, Entry>, key: string, obj: THREE.Object3D, prop: PropDef): void {
  entries.set(key, {
    key,
    obj,
    getPos: () => [...prop.position] as [number, number, number],
    setPos: (p) => {
      prop.position = p;
      obj.position.set(p[0], p[1], p[2]);
    },
    getRotY: () => prop.rotationY,
    setRotY: (r) => {
      prop.rotationY = r;
      obj.rotation.y = r;
    },
    getScale: () => prop.scale ?? 1,
    setScale: (s) => {
      prop.scale = s;
      obj.scale.setScalar(s);
    },
  });
}

function zoneEntry(
  entries: Map<string, Entry>,
  key: string,
  giz: THREE.Object3D,
  body: THREE.Object3D | undefined,
  zone: ZoneDef,
  renderer: ThreeSceneRenderer,
): void {
  entries.set(key, {
    key,
    obj: giz,
    body,
    zoneId: zone.id,
    getPos: () => [...zone.position] as [number, number, number],
    setPos: (p) => {
      zone.position = p;
      giz.position.set(p[0], p[1], p[2]);
      body?.position.set(p[0], p[1], p[2]);
    },
    getRotY: () => zone.rotation[1],
    setRotY: (r) => {
      zone.rotation[1] = r;
      giz.rotation.y = r;
      if (body) body.rotation.y = r;
      // Zone rotation reflow of items is reload-only (documented in banner).
    },
    // Zone BODIES scale; the unit-size gizmo stays put.
    getScale: () => zone.scale ?? 1,
    setScale: (s) => {
      zone.scale = s;
      body?.scale.setScalar(s);
    },
  });
  void renderer; // reserved for future live-reflow hooks
}

function isAncestor(ancestor: THREE.Object3D, node: THREE.Object3D): boolean {
  let o: THREE.Object3D | null = node;
  while (o) {
    if (o === ancestor) return true;
    o = o.parent;
  }
  return false;
}

// ── DOM overlay ─────────────────────────────────────────────────────

/** Read/write the per-section collapse map (localStorage, dev only). */
function readSectionState(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(SECTIONS_COLLAPSED_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}
function writeSectionState(patch: Record<string, boolean>): void {
  try {
    localStorage.setItem(SECTIONS_COLLAPSED_KEY, JSON.stringify({ ...readSectionState(), ...patch }));
  } catch {
    /* private mode — collapse state just isn't remembered */
  }
}

/**
 * A titled slider section: a bordered block with a CLICKABLE heading (chevron
 * — the Puzzle-Creator collapsible-header pattern) and one range input per
 * def. The panel outgrew the viewport, so every section collapses
 * individually; state persists per section title and `defaultCollapsed`
 * starts the less-used ones compact. Returns the wrap + body plus key→input /
 * key→value-label maps so the caller can wire live-apply + persistence.
 */
function makeSliderSection(
  title: string,
  defs: SliderDef[],
  defaultCollapsed = false,
): {
  wrap: HTMLDivElement;
  body: HTMLDivElement;
  sliders: Map<string, HTMLInputElement>;
  values: Map<string, HTMLSpanElement>;
} {
  const sliders = new Map<string, HTMLInputElement>();
  const values = new Map<string, HTMLSpanElement>();
  const wrap = document.createElement('div');
  Object.assign(wrap.style, { marginTop: '12px', borderTop: '1px solid rgba(240,234,217,0.14)', paddingTop: '10px' } as CSSStyleDeclaration);

  const titleEl = document.createElement('div');
  const chevron = document.createElement('span');
  const label = document.createElement('span');
  label.textContent = title;
  titleEl.append(chevron, label);
  Object.assign(titleEl.style, {
    fontWeight: '600',
    marginBottom: '6px',
    letterSpacing: '0.04em',
    cursor: 'pointer',
    display: 'flex',
    gap: '6px',
    userSelect: 'none',
  } as CSSStyleDeclaration);
  titleEl.setAttribute('role', 'button');

  const body = document.createElement('div');
  let collapsed = readSectionState()[title] ?? defaultCollapsed;
  const apply = (): void => {
    body.style.display = collapsed ? 'none' : '';
    chevron.textContent = collapsed ? '▸' : '▾';
    titleEl.setAttribute('aria-expanded', String(!collapsed));
  };
  titleEl.addEventListener('click', () => {
    collapsed = !collapsed;
    writeSectionState({ [title]: collapsed });
    apply();
  });
  apply();
  wrap.append(titleEl, body);

  for (const s of defs) {
    const rowEl = document.createElement('label');
    Object.assign(rowEl.style, { display: 'grid', gridTemplateColumns: '78px 1fr 44px', alignItems: 'center', gap: '6px', margin: '3px 0' } as CSSStyleDeclaration);
    const name = document.createElement('span');
    name.textContent = s.label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(s.min);
    input.max = String(s.max);
    input.step = String(s.step);
    input.dataset.key = s.key;
    input.style.width = '100%';
    const val = document.createElement('span');
    val.style.textAlign = 'right';
    rowEl.append(name, input, val);
    body.appendChild(rowEl);
    sliders.set(s.key, input);
    values.set(s.key, val);
  }
  return { wrap, body, sliders, values };
}

function buildUi(): {
  root: HTMLDivElement;
  readout: HTMLPreElement;
  exportBtn: HTMLButtonElement;
  resetBtn: HTMLButtonElement;
  folderBtn: HTMLButtonElement;
  lightSliders: Map<string, HTMLInputElement>;
  lightValues: Map<string, HTMLSpanElement>;
  uiSliders: Map<string, HTMLInputElement>;
  uiValues: Map<string, HTMLSpanElement>;
  itemSliders: Map<string, HTMLInputElement>;
  itemValues: Map<string, HTMLSpanElement>;
  screenSliders: Map<string, HTMLInputElement>;
  screenValues: Map<string, HTMLSpanElement>;
  screenRotSliders: Map<string, HTMLInputElement>;
  screenRotValues: Map<string, HTMLSpanElement>;
  frostSliders: Map<string, HTMLInputElement>;
  frostValues: Map<string, HTMLSpanElement>;
  themeColors: Map<string, HTMLInputElement>;
  themeFonts: Map<string, HTMLSelectElement>;
  seatSliders: Map<string, HTMLInputElement>;
  seatValues: Map<string, HTMLSpanElement>;
  seatBtns: Map<'microscope' | 'analyzer', HTMLButtonElement>;
  scatterSliders: Map<string, HTMLInputElement>;
  scatterValues: Map<string, HTMLSpanElement>;
  slotsBtn: HTMLButtonElement;
  togglePanel: () => void;
  flash: (msg: string) => void;
} {
  const root = document.createElement('div');

  const banner = document.createElement('div');
  banner.textContent =
    'LAYOUT MODE — drag body or axis ARROWS (X/Y/Z) to move · scroll or +/− = scale · Q/E rotate · arrows nudge (Shift ×5) · hold Ctrl = grid snap · Ctrl+Z undo · click a clue to place it individually · "Open folder" to fan + place the folder docs · Export copies layout.json';
  Object.assign(banner.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    right: '0',
    zIndex: '9999',
    padding: '8px 14px',
    font: '12px/1.4 "SFMono-Regular", ui-monospace, monospace',
    letterSpacing: '0.02em',
    color: '#221c0c',
    background: '#e8c86a',
    textAlign: 'center',
  } as CSSStyleDeclaration);

  // The panel lives in a fixed WRAPPER: the collapse tab rides the wrapper's
  // left edge (outside the scrollable panel, so overflow can't clip it) and
  // the wrapper slides off-screen as one unit when collapsed.
  const sideWrap = document.createElement('div');
  Object.assign(sideWrap.style, {
    position: 'fixed',
    top: '46px',
    right: '14px',
    zIndex: '9999',
    transition: 'transform 0.25s ease',
  } as CSSStyleDeclaration);

  const side = document.createElement('div');
  Object.assign(side.style, {
    minWidth: '240px',
    maxWidth: '300px',
    padding: '12px 14px',
    borderRadius: '10px',
    background: 'rgba(24, 26, 30, 0.9)',
    border: '1px solid rgba(240, 234, 217, 0.18)',
    color: '#f0ead9',
    font: '12px/1.4 ui-monospace, "SFMono-Regular", monospace',
    // The panel outgrew short viewports — scroll inside itself.
    maxHeight: 'calc(100vh - 60px)',
    overflowY: 'auto',
  } as CSSStyleDeclaration);

  // ── whole-panel collapse: a thin tab on the wrapper's left edge. Sliding
  // the wrapper right by its own width + the 14px inset leaves exactly the
  // 28px tab hugging the viewport edge. State is remembered; the editor also
  // binds the H key to togglePanel.
  const tab = document.createElement('button');
  Object.assign(tab.style, {
    position: 'absolute',
    left: '-28px',
    top: '8px',
    width: '24px',
    height: '52px',
    padding: '0',
    border: '1px solid rgba(240, 234, 217, 0.25)',
    borderRadius: '7px 0 0 7px',
    background: 'rgba(24, 26, 30, 0.92)',
    color: '#e8c86a',
    font: 'inherit',
    cursor: 'pointer',
  } as CSSStyleDeclaration);
  tab.title = 'Collapse/expand the layout panel (H)';
  let panelCollapsed = localStorage.getItem(PANEL_COLLAPSED_KEY) === '1';
  const applyPanel = (): void => {
    sideWrap.style.transform = panelCollapsed ? 'translateX(calc(100% + 14px))' : '';
    tab.textContent = panelCollapsed ? '⟨' : '⟩';
    tab.setAttribute('aria-expanded', String(!panelCollapsed));
  };
  const togglePanel = (): void => {
    panelCollapsed = !panelCollapsed;
    try {
      localStorage.setItem(PANEL_COLLAPSED_KEY, panelCollapsed ? '1' : '0');
    } catch {
      /* not persisted */
    }
    applyPanel();
  };
  tab.addEventListener('click', togglePanel);
  sideWrap.append(tab, side);
  applyPanel();

  const readout = document.createElement('pre');
  readout.style.margin = '0 0 10px';
  readout.style.whiteSpace = 'pre-wrap';

  const btnRow = document.createElement('div');
  btnRow.style.display = 'flex';
  btnRow.style.gap = '8px';

  const mkBtn = (label: string, primary: boolean): HTMLButtonElement => {
    const b = document.createElement('button');
    b.textContent = label;
    Object.assign(b.style, {
      font: 'inherit',
      padding: '7px 12px',
      borderRadius: '7px',
      cursor: 'pointer',
      border: '1px solid rgba(240, 234, 217, 0.2)',
      color: primary ? '#221c0c' : '#f0ead9',
      background: primary ? '#e8c86a' : 'rgba(44, 48, 56, 0.9)',
      fontWeight: primary ? '600' : '400',
    } as CSSStyleDeclaration);
    return b;
  };
  const exportBtn = mkBtn('Export', true);
  const resetBtn = mkBtn('Reset', false);
  const folderBtn = mkBtn('Open folder', false);
  const slotsBtn = mkBtn('Slots', false);
  slotsBtn.title = 'Show translucent ghosts at every possible clue slot (max capacity)';
  btnRow.append(exportBtn, resetBtn, folderBtn, slotsBtn);

  // ── Slider sections — each individually collapsible (clickable header +
  //    chevron, state remembered per title). The less-used Lighting / UI /
  //    Item-sizes default collapsed so the panel opens compact. ──
  const lighting = makeSliderSection('Lighting', LIGHT_SLIDERS, true);
  const uiSection = makeSliderSection('UI', UI_SLIDERS, true);
  const itemSection = makeSliderSection('Item sizes', ITEM_SLIDERS, true);
  const screenSection = makeSliderSection('Screen fit', SCREEN_SLIDERS);
  const screenRotSection = makeSliderSection('Screen rotation', SCREEN_ROT_SLIDERS);
  const frostSection = makeSliderSection('Frost blur', FROST_SLIDERS);

  // Colors (theme) — color inputs + two font dropdowns in one collapsible
  // section (reuses makeSliderSection's header with an empty def list).
  const themeSection = makeSliderSection('Colors', []);
  const themeColors = new Map<string, HTMLInputElement>();
  const themeFonts = new Map<string, HTMLSelectElement>();
  for (const d of THEME_COLOR_DEFS) {
    const rowEl = document.createElement('label');
    Object.assign(rowEl.style, { display: 'grid', gridTemplateColumns: '86px 1fr', alignItems: 'center', gap: '6px', margin: '3px 0' } as CSSStyleDeclaration);
    const name = document.createElement('span');
    name.textContent = d.label;
    const input = document.createElement('input');
    input.type = 'color';
    input.dataset.key = d.key;
    Object.assign(input.style, { width: '100%', height: '22px', padding: '0', border: '1px solid rgba(240,234,217,0.25)', borderRadius: '5px', background: 'transparent', cursor: 'pointer' } as CSSStyleDeclaration);
    rowEl.append(name, input);
    themeSection.body.appendChild(rowEl);
    themeColors.set(d.key, input);
  }
  for (const d of THEME_FONT_DEFS) {
    const rowEl = document.createElement('label');
    Object.assign(rowEl.style, { display: 'grid', gridTemplateColumns: '86px 1fr', alignItems: 'center', gap: '6px', margin: '3px 0' } as CSSStyleDeclaration);
    const name = document.createElement('span');
    name.textContent = d.label;
    const sel = document.createElement('select');
    sel.dataset.key = d.key;
    Object.assign(sel.style, { font: 'inherit', width: '100%', color: '#f0ead9', background: 'rgba(12,13,16,0.5)', border: '1px solid rgba(240,234,217,0.25)', borderRadius: '5px', padding: '3px 5px' } as CSSStyleDeclaration);
    for (const [label, stack] of d.options) {
      const opt = document.createElement('option');
      opt.value = stack;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    rowEl.append(name, sel);
    themeSection.body.appendChild(rowEl);
    themeFonts.set(d.key, sel);
  }

  // Corkboard sticky scatter region (Round 22) — the amber rect on the board.
  const scatterSection = makeSliderSection('Scatter region', SCATTER_SLIDERS);

  // Seat points: a device picker (Microscope | Analyzer) above x/y/z sliders.
  // The ghost marker at the seat shows while this section's device is active.
  const seatSection = makeSliderSection(
    'Seat points',
    SEAT_SLIDERS.map((s) => ({ ...s, key: String(s.key) })),
  );
  const seatBtns = new Map<'microscope' | 'analyzer', HTMLButtonElement>();
  const seatBtnRow = document.createElement('div');
  seatBtnRow.style.display = 'flex';
  seatBtnRow.style.gap = '6px';
  seatBtnRow.style.margin = '2px 0 6px';
  for (const d of ['microscope', 'analyzer'] as const) {
    const b = mkBtn(d, false);
    b.style.padding = '4px 10px';
    seatBtns.set(d, b);
    seatBtnRow.appendChild(b);
  }
  // Insert the picker at the top of the section BODY (so it collapses too).
  seatSection.body.insertBefore(seatBtnRow, seatSection.body.firstChild);

  side.append(
    readout,
    btnRow,
    seatSection.wrap,
    scatterSection.wrap,
    screenSection.wrap,
    screenRotSection.wrap,
    frostSection.wrap,
    themeSection.wrap,
    lighting.wrap,
    uiSection.wrap,
    itemSection.wrap,
  );

  root.append(banner, sideWrap);

  const flash = (msg: string): void => {
    const prev = banner.textContent;
    banner.textContent = msg;
    setTimeout(() => (banner.textContent = prev), 900);
  };

  return {
    root,
    readout,
    exportBtn,
    resetBtn,
    folderBtn,
    lightSliders: lighting.sliders,
    lightValues: lighting.values,
    uiSliders: uiSection.sliders,
    uiValues: uiSection.values,
    itemSliders: itemSection.sliders,
    itemValues: itemSection.values,
    screenSliders: screenSection.sliders,
    screenValues: screenSection.values,
    screenRotSliders: screenRotSection.sliders,
    screenRotValues: screenRotSection.values,
    frostSliders: frostSection.sliders,
    frostValues: frostSection.values,
    themeColors,
    themeFonts,
    seatSliders: seatSection.sliders,
    seatValues: seatSection.values,
    seatBtns,
    scatterSliders: scatterSection.sliders,
    scatterValues: scatterSection.values,
    slotsBtn,
    togglePanel,
    flash,
  };
}
