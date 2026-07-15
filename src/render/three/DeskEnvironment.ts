/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — the static scene (placeholder primitives)
 * ══════════════════════════════════════════════════════════════════
 * Every prop is built by its own small `build*` function that returns a
 * THREE.Group anchored the same way a final GLTF model would be (origin
 * at the prop's base, +z toward the camera). To swap in real art:
 * replace the body of the matching build function with a GLTFLoader
 * load (or preload and clone), keep the returned group's origin
 * convention, and everything else — placement, lighting, shadows,
 * interaction — keeps working, because positions come from
 * sceneLayout.ts and lighting is shared scene-wide.
 *
 * Art direction (matched to the photographic references): sage plaster
 * wall, walnut desk, big cream CRT center, black anglepoise lamp far
 * right as the warm key light, brass microscope front-right (slides fly
 * onto its stage), red slotted slide box, keyboard + mouse centered in
 * front of the monitor, cream mug, smartphone slab, scattered pens.
 * Guess staging is a 2D DOM panel (ui/hud.ts) — there is no 3D tray.
 *
 * Because all props live in ONE scene under ONE light rig, shadows,
 * perspective, and color grade cohere by construction — the exact
 * failure mode of the old DOM-collage approach cannot happen here.
 */
import * as THREE from 'three';
import {
  DESK_W,
  DESK_D,
  WALL_Z,
  ROOM_W,
  FROST_BLUR_DEFAULT,
  LAMP_DEFAULT,
  ANALYZER_DEFAULT,
  THEME_DEFAULTS,
  type SceneSet,
  type ScreenFit,
} from '../../content/sceneLayout';
import { RACK_SLOTS, RACK_PITCH } from './arrangers';
import { tryLoadModel } from './modelDropIn';
import { bootProgress, PROGRESS_WEIGHTS } from '../../core/progress';
import { AnalyzerScreen } from './AnalyzerScreen';

/**
 * Round 24 (Thirth's call): the frosted-glass wall + lit hallway/video
 * construct is DORMANT — the room builds a plain solid themed wall instead
 * (theme.wallColor, live-tunable in Layout Mode's Colors section). Flip this
 * back to true to restore the frost + hallway; the video drop-in channel,
 * Frost-blur slider, and hallway builder below are all kept intact.
 */
const HALLWAY_FROST_ENABLED = false;

/**
 * Footprint (largest horizontal dimension, desk units) each drop-in GLTF is
 * scaled to fill. Keyed by the same id used for `public/models/<id>.glb`.
 * The monitor IS swappable now, but specially: the CRT's live CanvasTexture
 * (ScreenSurface) is re-fitted onto the model's screen so the terminal keeps
 * running — see buildMonitor. (Round 20: the desk lamp OBJECT was removed — only
 * its SpotLight key-light rig remains, so there is no `lamp` model drop-in.)
 */
const MODEL_FOOTPRINTS: Record<string, number> = {
  keyboard: 3.8,
  mouse: 0.7,
  mug: 0.9,
  phone: 1.6,
  pen1: 1.2,
  pen2: 1.2,
  pen3: 1.2,
  microscope: 1.5,
  tubes: 2.9,
  rack: 2.7, // Round 23: the slide tray is a tight landscape groove comb now
  analyzer: 1.6,
  monitor: 8.4,
  // Round 24 wonder props (decorative; swap in globe.glb / books.glb /
  // crystal.glb to upgrade them like any other prop).
  globe: 1.3,
  books: 1.9,
  crystal: 0.9,
};

/**
 * Per-model yaw correction (radians about +y), applied to a drop-in glb BEFORE
 * it is fitted/grounded so a model authored facing the wrong way is turned to
 * face the camera (+z). Only ids that need a correction appear here; everything
 * else loads unrotated. The `monitor` value turns the Sketchfab CRT so its
 * screen faces the player (+z) instead of the back wall.
 */
const MODEL_ROT: Record<string, number> = {
  monitor: (3 * Math.PI) / 2,
};

/**
 * Per-model live-screen rectangle override, in the model's MONITOR-GROUP local
 * space (after fit/ground/yaw): where the CRT canvas plane sits and how big it
 * is, so it fills that model's bezel opening. Bounding-box math can't find the
 * screen inside a single baked mesh, so this is hand-tuned per model. `w`/`h`
 * are the plane's world-ish local size (the 7.3×5.5 plane is scaled to them);
 * `z` sits it just proud of the glass. Values were dialed in against the
 * shipped monitor.glb by eye in the preview. Omit an id to use the bbox fit.
 *
 * NOTE (Round 18): the live rect now lives in layout data (`monitor.screenFit`),
 * tunable via Layout Mode's Screen-fit sliders. MODEL_SCREEN is only the FALLBACK
 * used when a model's screenFit is absent.
 */
interface ScreenRect {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  /** Optional pitch/yaw/roll of the panel, RADIANS (default 0). */
  rx?: number;
  ry?: number;
  rz?: number;
}
const MODEL_SCREEN: Record<string, ScreenRect> = {
  monitor: { x: -0.05, y: 4.62, z: 4.32, w: 6.15, h: 4.75 },
};

/** Where the lamp's light pool lands (world) — desk center-left, like the reference. */
const LAMP_AIM = new THREE.Vector3(-1.5, 0, 0.8);

/** Handles the renderer needs after construction. */
export interface DeskRefs {
  root: THREE.Group;
  /** Manila folder: group for hotspot testing; two flat sprite meshes
   *  swapped instantly (closed ↔ open) — see toggleFolder in the renderer. */
  folderGroup: THREE.Group;
  folderClosedMesh: THREE.Mesh;
  folderOpenMesh: THREE.Mesh;
  /** The CRT glass — assign ScreenSurface.texture to its material map. */
  screenMesh: THREE.Mesh;
  monitorGroup: THREE.Group;
  /** Microscope group — a hotspot; slides dragged onto it get scoped. */
  microscopeGroup: THREE.Group;
  /** Brass microscope materials — emissive is pulsed for the drop highlight. */
  microscopeMats: THREE.MeshStandardMaterial[];
  /**
   * The key-light SpotLight rig. (Round 20: the lamp OBJECT was removed — this is
   * now a standalone invisible rig, positioned by set.lamp and driven by the
   * lighting sliders.)
   */
  lampLight: THREE.SpotLight;
  /** TUBE ANALYZER group — a hotspot; tubes dropped onto it get processed. */
  analyzerGroup: THREE.Group;
  /** Analyzer shell materials — emissive is pulsed for the drop highlight. */
  analyzerMats: THREE.MeshStandardMaterial[];
  /** Analyzer status LED material — the renderer drives its color/emissive. */
  analyzerLedMat: THREE.MeshStandardMaterial;
  /** Analyzer mini display — the renderer sets its state + types out readouts. */
  analyzerScreen: AnalyzerScreen;
  /**
   * The microscope's EYEPIECE mesh (hotspot 'eyepiece') — clicking it with a
   * slide scoped opens the first-person eyepiece view. May be disposed after a
   * microscope.glb swap (the whole model becomes 'microscope' again); the
   * renderer falls back to the group's bounding-box top for the camera pose.
   *
   * SEAT POINTS moved to layout data in Round 21: the old world-space
   * `scopeStage` / `analyzerStage` fields are gone — seats are DEVICE-LOCAL
   * offsets (`microscope.seatOffset` / `analyzer.seatOffset`) resolved through
   * the device group's transform by ThreeSceneRenderer.seatWorld.
   */
  eyepieceMesh: THREE.Mesh;
  /**
   * DEV Layout-Mode map: stable key → the placed Object3D the editor moves.
   * Keys: `monitor`, `lamp`, `microscope`, `prop:<id>`, `zone:<id>`. For
   * zones this is a small gizmo marker at the zone anchor (hidden by
   * default; NOT hit by the game's raycasts — it lives only here and in a
   * dedicated gizmo group).
   */
  editable: Map<string, THREE.Object3D>;
  /**
   * DEV: `zone:<id>` → the zone's static body (corkboard/folder/slide box/
   * tube rack) so the editor moves body + gizmo together. Zones without a
   * body (deskCards) have no entry.
   */
  zoneBodies: Map<string, THREE.Object3D>;
  /** DEV: the group holding all zone gizmos (added to the scene; hidden). */
  gizmoGroup: THREE.Group;
  /**
   * TEXTURE PIPELINE: stable surface-id → the MeshStandardMaterials that make
   * up that surface. The texture drop-in (textureDropIn.ts) paints color/normal/
   * roughness maps onto these. Ids: desk, skirt, wall, floor, cork, corkFrame,
   * monitorShell, keyboard, mug, slideBox, tubeRack, microscopeBrass, analyzerShell.
   * NOTE: `wall` is now a frosted-glass MeshPhysicalMaterial — it stays
   * registered so a drop-in can't crash, but painting an albedo map onto a
   * transmissive wall won't look like plaster (no plaster maps ship anymore).
   */
  surfaces: Map<string, THREE.MeshStandardMaterial[]>;
  /**
   * Per-frame scene animations owned by the environment. The renderer registers
   * each with its Animator after construction. Currently empty (the hallway
   * silhouettes that used to patrol here were removed); kept as a plumbing hook
   * for any future environment-owned animation. A hallway VideoTexture updates
   * itself from the <video> element, so it needs no tick.
   */
  frameTicks: ((dt: number, time: number) => void)[];
}

const mat = (color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, ...opts });

function shadowed<T extends THREE.Object3D>(obj: T): T {
  obj.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return obj;
}

/** Décor prop builder registry — `set.props` is built by id from this. */
const PROP_BUILDERS: Record<string, () => THREE.Group> = {
  keyboard: buildKeyboard,
  mouse: buildMouse,
  mug: buildMug,
  phone: buildPhone,
  pen1: () => buildPen(0xb9bcc0),
  pen2: () => buildPen(0x33373d),
  pen3: () => buildPen(0xb9bcc0),
  // Round 24 wonder props — decorative Utopian Scholastic set dressing.
  globe: buildGlobe,
  books: buildBooks,
  crystal: buildCrystal,
};

export function buildDeskEnvironment(set: SceneSet, keyIntensity: number): DeskRefs {
  const root = new THREE.Group();
  const editable = new Map<string, THREE.Object3D>();
  const zoneBodies = new Map<string, THREE.Object3D>();
  // Stable surface-id → materials registry (the texture pipeline paints these).
  const surfaces = new Map<string, THREE.MeshStandardMaterial[]>();
  const reg = (id: string, ...mats: THREE.MeshStandardMaterial[]): void => {
    surfaces.set(id, mats);
  };

  const room = buildRoom();
  root.add(room.group);
  reg('desk', room.deskMat);
  reg('skirt', room.skirtMat);
  reg('wall', room.wallMat);
  reg('floor', room.floorMat);

  if (HALLWAY_FROST_ENABLED) {
    // Frosted-wall roughness = the "how smeared is the hallway/video" dial
    // (Layout Mode's Frost blur slider), persisted as layout.frostBlur. Only
    // meaningful on the transmissive frost wall — a plain wall keeps its own
    // roughness.
    room.wallMat.roughness = set.frostBlur ?? FROST_BLUR_DEFAULT;
    // Bright atrium BEHIND the frosted-glass wall (sky gradient backdrop). If
    // public/videos/hallway.mp4 is present it plays on the backdrop as a
    // VideoTexture, smeared by the wall's rough transmission.
    const hallway = buildHallway();
    root.add(hallway.group);
  }
  const frameTicks: ((dt: number, time: number) => void)[] = [];

  const corkboard = buildCorkboard(set);
  corkboard.group.scale.setScalar(zoneScale(set, 'corkboard'));
  root.add(corkboard.group);
  zoneBodies.set('zone:corkboard', corkboard.group);
  reg('cork', corkboard.corkMat);
  reg('corkFrame', corkboard.frameMat);

  const monitor = buildMonitor(set.monitor.screenFit);
  monitor.group.position.set(...set.monitor.position);
  monitor.group.rotation.set(...set.monitor.rotation);
  monitor.group.scale.setScalar(set.monitor.scale ?? 1);
  root.add(monitor.group);
  editable.set('monitor', monitor.group);
  reg('monitorShell', ...monitor.shellMats);
  // NOTE: the monitor CAN be model-swapped (public/models/monitor.glb). The
  // swap keeps the live CRT CanvasTexture (ScreenSurface) alive by re-fitting
  // the procedural screen plane onto the model's screen mesh — see buildMonitor.

  const folder = buildFolder();
  const folderZone = set.zones.find((z) => z.id === 'folder')!;
  folder.group.position.set(...folderZone.position);
  folder.group.rotation.set(...folderZone.rotation);
  folder.group.scale.setScalar(folderZone.scale ?? 1);
  root.add(folder.group);
  zoneBodies.set('zone:folder', folder.group);

  // Round 20: the lamp OBJECT is gone. Only its SpotLight key-light rig remains,
  // built at the same anchor/aim so the lighting is identical. `set.lamp` may be
  // absent (stale/removed) — fall back to LAMP_DEFAULT. The rig lives on an
  // invisible group that is still position-editable in Layout Mode; the light
  // re-aims at boot.
  const lampAnchor = set.lamp ?? LAMP_DEFAULT;
  const lamp = buildLamp(new THREE.Vector3(...lampAnchor.position), keyIntensity);
  lamp.group.position.set(...lampAnchor.position);
  lamp.group.scale.setScalar(lampAnchor.scale ?? 1);
  root.add(lamp.group);
  editable.set('lamp', lamp.group);

  // Slide box + tube rack bodies (their clue slides/tubes are separate draggable items).
  const slideBoxBuilt = buildSlideTray();
  const slideBox = placeAtZone(set, 'rack', slideBoxBuilt.group);
  slideBox.scale.setScalar(zoneScale(set, 'rack'));
  root.add(slideBox);
  zoneBodies.set('zone:rack', slideBox);
  reg('slideBox', ...slideBoxBuilt.mats);
  void tryLoadModel('rack', slideBox, MODEL_FOOTPRINTS.rack, { yaw: MODEL_ROT.rack });
  const tubeRackBuilt = buildTubeRack();
  const tubeRack = placeAtZone(set, 'tubes', tubeRackBuilt.group);
  tubeRack.scale.setScalar(zoneScale(set, 'tubes'));
  root.add(tubeRack);
  zoneBodies.set('zone:tubes', tubeRack);
  reg('tubeRack', ...tubeRackBuilt.mats);
  void tryLoadModel('tubes', tubeRack, MODEL_FOOTPRINTS.tubes, { yaw: MODEL_ROT.tubes });

  // Microscope — its stage is where scoped slides land. A hotspot: slides
  // dragged onto it get scoped (viewed on the CRT feed).
  const scopePos = set.microscope.position;
  const scope = buildMicroscope();
  positioned(scope.group, scopePos[0], scopePos[1], scopePos[2], set.microscope.rotationY);
  scope.group.scale.setScalar(set.microscope.scale ?? 1);
  root.add(scope.group);
  scope.group.traverse((o) => (o.userData.hotspot = 'microscope'));
  // The eyepiece is its own hotspot (set AFTER the group-wide traverse so it
  // wins) — clicking it with a slide scoped opens the eyepiece view. A .glb
  // swap loses this fine-grained tag (the model re-tags as 'microscope').
  scope.eyepiece.userData.hotspot = 'eyepiece';
  editable.set('microscope', scope.group);
  reg('microscopeBrass', ...scope.mats);
  void tryLoadModel('microscope', scope.group, MODEL_FOOTPRINTS.microscope, {
    yaw: MODEL_ROT.microscope,
  });
  // NOTE: the slide SEAT is a device-local offset now (microscope.seatOffset);
  // the renderer derives the world pose from the group transform at placement,
  // so a Layout-Mode move/scale carries the seat automatically.

  // TUBE ANALYZER — a small benchtop lab device near the tube rack. A hotspot:
  // tubes dragged onto it seat in its slot well + run a 2s process. Its anchor is
  // seeded in code (ANALYZER_DEFAULT), so it appears regardless of layout.json.
  const analyzerAnchor = set.analyzer ?? ANALYZER_DEFAULT;
  const analyzerBuilt = buildAnalyzer();
  positioned(
    analyzerBuilt.group,
    analyzerAnchor.position[0],
    analyzerAnchor.position[1],
    analyzerAnchor.position[2],
    analyzerAnchor.rotationY,
  );
  analyzerBuilt.group.scale.setScalar(analyzerAnchor.scale ?? 1);
  root.add(analyzerBuilt.group);
  analyzerBuilt.group.traverse((o) => (o.userData.hotspot = 'analyzer'));
  editable.set('analyzer', analyzerBuilt.group);
  reg('analyzerShell', ...analyzerBuilt.shellMats);
  reg('analyzerAccent', analyzerBuilt.accentMat);
  void tryLoadModel('analyzer', analyzerBuilt.group, MODEL_FOOTPRINTS.analyzer, {
    yaw: MODEL_ROT.analyzer,
  });
  // NOTE: the tube SEAT is a device-local offset now (analyzer.seatOffset);
  // world pose derived from the group transform at placement (seatWorld).

  // Pure décor, built by id from set.props (data-driven — positions come
  // from layout.json). Unknown ids warn and skip.
  for (const prop of set.props) {
    const build = PROP_BUILDERS[prop.id];
    if (!build) {
      console.warn(`[DeskEnvironment] unknown prop id "${prop.id}" — skipping`);
      continue;
    }
    const g = positioned(build(), prop.position[0], prop.position[1], prop.position[2], prop.rotationY);
    g.scale.setScalar(prop.scale ?? 1);
    root.add(g);
    editable.set(`prop:${prop.id}`, g);
    // Register texture-paintable prop surfaces (keyboard, mug) by collecting
    // their MeshStandardMaterials — done before any model swap disposes them.
    const surfaceId = PROP_SURFACE_IDS[prop.id];
    if (surfaceId) {
      const mats: THREE.MeshStandardMaterial[] = [];
      g.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
          mats.push(o.material);
        }
      });
      if (mats.length) reg(surfaceId, ...mats);
    }
    const footprint = MODEL_FOOTPRINTS[prop.id];
    if (footprint) void tryLoadModel(prop.id, g, footprint, { yaw: MODEL_ROT[prop.id] });
  }

  // DEV Layout-Mode gizmos: a hidden semi-transparent amber box at each
  // zone anchor. They live only here (editable + gizmoGroup) so the game's
  // itemAt/hotspotAt raycasts never hit them.
  const gizmoGroup = new THREE.Group();
  gizmoGroup.visible = false;
  for (const zone of set.zones) {
    const giz = makeZoneGizmo();
    giz.position.set(...zone.position);
    giz.rotation.set(...zone.rotation);
    gizmoGroup.add(giz);
    editable.set(`zone:${zone.id}`, giz);
  }
  root.add(gizmoGroup);

  return {
    root,
    folderGroup: folder.group,
    folderClosedMesh: folder.closedMesh,
    folderOpenMesh: folder.openMesh,
    screenMesh: monitor.screen,
    monitorGroup: monitor.group,
    microscopeGroup: scope.group,
    microscopeMats: scope.mats,
    lampLight: lamp.light,
    analyzerGroup: analyzerBuilt.group,
    analyzerMats: analyzerBuilt.shellMats,
    analyzerLedMat: analyzerBuilt.ledMat,
    analyzerScreen: analyzerBuilt.screen,
    eyepieceMesh: scope.eyepiece,
    editable,
    zoneBodies,
    gizmoGroup,
    surfaces,
    frameTicks,
  };
}

/** Prop id → texture surface id, for the props whose materials we paint. */
const PROP_SURFACE_IDS: Record<string, string> = {
  keyboard: 'keyboard',
  mug: 'mug',
  // Round 24: registered so the theme system can retint the mouse shell to
  // match the keyboard model (theme.mouseColor).
  mouse: 'mouse',
};

/** A small semi-transparent amber wireframe box marking a zone anchor (dev). */
function makeZoneGizmo(): THREE.Mesh {
  const giz = new THREE.Mesh(
    new THREE.BoxGeometry(0.6, 0.6, 0.6),
    new THREE.MeshBasicMaterial({
      color: 0xe8c86a,
      transparent: true,
      opacity: 0.35,
      wireframe: true,
      depthTest: false,
    }),
  );
  giz.renderOrder = 999;
  return giz;
}

function positioned(g: THREE.Group, x: number, y: number, z: number, ry = 0): THREE.Group {
  g.position.set(x, y, z);
  g.rotation.y = ry;
  return g;
}

function placeAtZone(set: SceneSet, id: string, g: THREE.Group): THREE.Group {
  const z = set.zones.find((z) => z.id === id)!;
  g.position.set(...z.position);
  g.rotation.set(...z.rotation);
  return g;
}

/** Uniform scale for a zone body (default 1). */
function zoneScale(set: SceneSet, id: string): number {
  return set.zones.find((z) => z.id === id)?.scale ?? 1;
}

// ── individual props (placeholder primitives) ─────────────────────

function buildRoom(): {
  group: THREE.Group;
  deskMat: THREE.MeshStandardMaterial;
  skirtMat: THREE.MeshStandardMaterial;
  wallMat: THREE.MeshStandardMaterial;
  floorMat: THREE.MeshStandardMaterial;
} {
  const g = new THREE.Group();
  // Desk top: PALE MAPLE (Round 24 — Wood094 CC0 maps paint over this; the
  // procedural color is only the pre-load fallback, now a light maple to match).
  const deskMat = mat(0xd8c8a6, { roughness: 0.62 });
  const desk = new THREE.Mesh(new THREE.BoxGeometry(DESK_W, 0.5, DESK_D), deskMat);
  desk.position.y = -0.25;
  g.add(desk);
  // Front skirt so the desk has visible depth at the bottom of frame. It shares
  // the maple color MAP with the desk top, so a light-gray map tint (see
  // textureDropIn's __mapTint) renders the same wood a touch DARKER on the
  // skirt — the top/front edge reads instead of blending into one slab. Tuned
  // LIGHTER than the old walnut tint so the pale maple doesn't go muddy.
  const skirtMat = mat(0xbcac8a, { roughness: 0.78 });
  skirtMat.userData.__mapTint = 0xc2bcae;
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(DESK_W, 2.4, 0.3), skirtMat);
  skirt.position.set(0, -1.7, DESK_D / 2 - 0.15);
  g.add(skirt);
  // Wall: FROSTED GLASS you can barely see through (was sage plaster). High
  // roughness on a transmissive material makes whatever is behind it (the
  // hallway backdrop / video, built by buildHallway) sample from blurrier and
  // blurrier mips — that rough transmission IS the frost blur. A slight cool
  // green-gray tint keeps it reading as privacy glass, not clear glass. The
  // corkboard still hangs on it (added separately, in front). It is a
  // MeshPhysicalMaterial (a MeshStandardMaterial subclass, so the surfaces
  // registry still accepts it); no plaster maps ship anymore.
  // Wall: with the frost/hallway DORMANT (Round 24, Thirth's call), a plain
  // solid themed wall — warm muted sage by default, live-tunable via the
  // Colors section (theme.wallColor). The corkboard still hangs on it. When
  // HALLWAY_FROST_ENABLED is flipped back on, the transmissive privacy glass
  // returns and the atrium/video reads through it.
  const wallMat = HALLWAY_FROST_ENABLED
    ? (new THREE.MeshPhysicalMaterial({
        color: 0xd7e2ec,
        roughness: 0.45, // frost blur — shapes read soft, not crisp
        metalness: 0,
        transmission: 1,
        ior: 1.45,
        thickness: 0.3,
        side: THREE.DoubleSide,
      }) as unknown as THREE.MeshStandardMaterial)
    : mat(new THREE.Color(THEME_DEFAULTS.wallColor).getHex(), { roughness: 0.9 });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, 16), wallMat);
  wall.position.set(0, 4, WALL_Z);
  g.add(wall);
  // Floor: a classic museum CHECKERBOARD (Round 24) — warm off-white × the
  // theme's check tone (plum-gray by default; live-tunable via the Colors
  // section), procedural so the edges stay crisp at any zoom. The `floor`
  // surface id stays registered so a texture drop-in can still override it;
  // textures.json no longer ships a floor entry, so this checker is the
  // default. Squares sized to read cleanly at the desk camera angle.
  const floorMat = mat(0xffffff, { roughness: 0.72, metalness: 0 });
  applyFloorChecker(floorMat, THEME_DEFAULTS.floorA, THEME_DEFAULTS.floorB);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, 24), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -2.9;
  g.add(floor);
  return { group: shadowed(g), deskMat, skirtMat, wallMat, floorMat };
}

/**
 * (Re)paint the two-tone checkerboard onto the floor material — used at build
 * and by the theme system when the Colors section edits floorA/floorB live.
 * Skips repainting if a texture drop-in replaced the checker with a real map
 * (a drop-in map has no `__checker` marker; never clobber it).
 */
export function applyFloorChecker(
  floorMat: THREE.MeshStandardMaterial,
  a: string,
  b: string,
): void {
  if (floorMat.map && !(floorMat.map.userData?.__checker as boolean | undefined)) return;
  floorMat.map?.dispose();
  const tex = makeCheckerTexture(a, b, 12);
  tex.userData.__checker = true;
  floorMat.map = tex;
  floorMat.needsUpdate = true;
}

/**
 * A crisp two-tone checkerboard CanvasTexture (Round 24 museum floor). `cells`
 * is the number of squares per axis in one tile; the texture repeats across the
 * floor plane. Nearest-ish sampling isn't needed — the hard edges come from the
 * canvas fill, and anisotropy keeps them clean at grazing angles.
 */
function makeCheckerTexture(light: string, dark: string, cells: number): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  const step = S / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      g.fillStyle = (x + y) % 2 === 0 ? light : dark;
      g.fillRect(Math.floor(x * step), Math.floor(y * step), Math.ceil(step), Math.ceil(step));
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.anisotropy = 8;
  return tex;
}

/**
 * A sky-blue → white vertical gradient CanvasTexture for the bright atrium
 * backdrop behind the frosted glass (Round 24). Kept simple: cobalt-tinted sky
 * up top easing to warm white near the floor, so the frost reads as daylight.
 */
function makeSkyGradientTexture(): THREE.CanvasTexture {
  const W = 64;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#bcd4f0'); // sky
  grad.addColorStop(0.55, '#e6eef8');
  grad.addColorStop(1, '#fbf7ee'); // warm daylight near the floor
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * The dim hallway behind the frosted-glass wall: a faintly-lit corridor backdrop
 * plane plus a soft corridor pool light. The backdrop is OPAQUE, so it lands in
 * the wall's transmission buffer and reads through the glass — heavily blurred by
 * the wall's roughness (the Frost blur slider). It sits at z < WALL_Z (behind the
 * glass, never poking around its edges).
 *
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — hallway video drop-in channel
 * ══════════════════════════════════════════════════════════════════
 * Drop `public/videos/hallway.mp4` in and it plays on the backdrop as a muted,
 * looping VideoTexture (probed 404-tolerantly, like the model drop-in). Muted
 * autoplay is allowed by browsers; if play() is still blocked, it retries once on
 * the first user pointerdown. Absent file → the plain dim corridor above.
 * See public/videos/README.md.
 */
function buildHallway(): { group: THREE.Group } {
  const group = new THREE.Group();

  // Backdrop: a BRIGHT ATRIUM (Round 24) — a sky-blue→white vertical gradient,
  // strongly self-lit, so through the frosted glass it reads as glowing daylight
  // rather than a dim corridor. When a video loads it replaces this map (see
  // tryLoadHallwayVideo); the emissive keeps it visible with no scene light.
  const skyTex = makeSkyGradientTexture();
  const backMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: skyTex,
    emissive: 0xffffff,
    emissiveMap: skyTex,
    emissiveIntensity: 1.5,
    roughness: 1,
    metalness: 0,
  });
  const back = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, 16), backMat);
  back.position.set(0, 4, WALL_Z - 3.4);
  group.add(back);

  // A soft, off-center daylight pool so the atrium isn't a flat panel — way up
  // from the old dim corridor light so the frost glows.
  const light = new THREE.PointLight(0xdfeaf6, 34, 26, 1.6);
  light.position.set(2.5, 3, WALL_Z - 1.9);
  group.add(light);

  // Optional video channel: HEAD-probe hallway.mp4 the 404-tolerant way, then map
  // it (muted, looping, playsInline) onto the backdrop as a VideoTexture.
  void tryLoadHallwayVideo(backMat, ROOM_W, 16);

  return { group };
}

/**
 * Probe `public/videos/hallway.mp4`; on success, map it onto `mat` as a looping
 * muted VideoTexture cover-fitted to the backdrop's aspect. Silent no-op if the
 * file is absent (HEAD miss) or the element errors. Muted autoplay is permitted;
 * a blocked play() retries once on the first pointerdown gesture.
 */
async function tryLoadHallwayVideo(
  mat: THREE.MeshStandardMaterial,
  planeW: number,
  planeH: number,
): Promise<void> {
  // The loading UI waits on this channel's METADATA (not full playback). A 404
  // or error still resolves — an optional channel that finished.
  bootProgress.register('video', PROGRESS_WEIGHTS.video);
  const url = 'videos/hallway.mp4';
  try {
    const head = await fetch(url, { method: 'HEAD' });
    // A dev server's SPA fallback answers a MISSING file with 200 text/html
    // (not a 404), which would otherwise paint a broken black VideoTexture over
    // the atrium. Treat a non-video content-type as "absent" so the bright
    // backdrop stays; a real hallway.mp4 (video/*) still loads normally.
    const ct = head.headers.get('content-type') ?? '';
    if (!head.ok || (ct && !ct.startsWith('video/'))) {
      bootProgress.resolve('video'); // absent → keep the bright atrium backdrop
      return;
    }
  } catch {
    bootProgress.resolve('video'); // network/HEAD failure → silent no-op
    return;
  }

  const video = document.createElement('video');
  video.src = url;
  video.loop = true;
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.crossOrigin = 'anonymous';

  const tex = new THREE.VideoTexture(video);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;

  // Cover-fit the video into the backdrop's aspect once its size is known
  // (repeat/offset crops the longer axis, so it fills without letterboxing).
  const coverFit = (): void => {
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const planeAspect = planeW / planeH;
    const videoAspect = vw / vh;
    if (videoAspect > planeAspect) {
      const r = planeAspect / videoAspect;
      tex.repeat.set(r, 1);
      tex.offset.set((1 - r) / 2, 0);
    } else {
      const r = videoAspect / planeAspect;
      tex.repeat.set(1, r);
      tex.offset.set(0, (1 - r) / 2);
    }
  };
  video.addEventListener('loadedmetadata', coverFit);
  // Resolve the loading tracker once metadata is in (or if the element errors) —
  // one-shot either way, so the bar never hangs on the video channel.
  const resolveVideo = (): void => bootProgress.resolve('video');
  video.addEventListener('loadedmetadata', resolveVideo, { once: true });
  video.addEventListener('error', resolveVideo, { once: true });

  // Map the video: drop the flat color so the video shows true, and light it via
  // emissive (the scene barely reaches back here) so it's visible through frost.
  mat.map = tex;
  mat.color.set(0xffffff);
  mat.emissive.set(0xffffff);
  mat.emissiveMap = tex;
  mat.emissiveIntensity = 1;
  mat.needsUpdate = true;

  const tryPlay = (): void => {
    void video.play().catch(() => {
      // Autoplay blocked — retry once on the first user gesture.
      const onGesture = (): void => {
        void video.play().catch(() => {});
        removeEventListener('pointerdown', onGesture);
      };
      addEventListener('pointerdown', onGesture, { once: true });
    });
  };
  tryPlay();
}

function buildCorkboard(set: SceneSet): { group: THREE.Group; corkMat: THREE.MeshStandardMaterial; frameMat: THREE.MeshStandardMaterial } {
  const zone = set.zones.find((z) => z.id === 'corkboard')!;
  const g = new THREE.Group();
  // FIXED CORK-FACE ANCHORING: the CORK's FRONT surface sits at the group's
  // local z = 0 plane (the group ORIGIN) and the cork geometry extends
  // BACKWARD (−z, into the wall). Because a uniform scale about the origin
  // leaves the origin plane fixed, the cork face stays put at ANY scale — it
  // can never advance forward past the sticky notes resting proud of it (the
  // bulletin-board bug, where the cork crept forward under scale and swallowed
  // the notes). The frame sits slightly BEHIND the cork face and is a touch
  // larger in x/y, so it reads as a recessed border ring around the cork.
  const CORK_D = 0.14;
  const FRAME_D = 0.12;
  const corkMat = mat(0xb9925f, { roughness: 1 });
  const cork = new THREE.Mesh(new THREE.BoxGeometry(6.8, 4.4, CORK_D), corkMat);
  cork.position.z = -CORK_D / 2; // front face exactly at local z = 0
  // Round 24: a clean pale museum frame (off-white) instead of the old dark
  // wood. textures.json no longer ships a corkFrame map, so this color shows.
  const frameMat = mat(0xece3d0, { roughness: 0.6 });
  const frame = new THREE.Mesh(new THREE.BoxGeometry(7.2, 4.8, FRAME_D), frameMat);
  frame.position.z = -0.01 - FRAME_D / 2; // front face recessed 0.01 behind the cork face
  g.add(cork, frame);
  // Position the group so the (now scale-invariant) cork face lands just in
  // front of the wall and safely BEHIND the notes' resting z (the zone anchor
  // z, −4.86). Scale grows the board's thickness into −z only; the cork face
  // never moves, at any scale.
  g.position.set(zone.position[0], zone.position[1], WALL_Z + 0.07);
  return { group: shadowed(g), corkMat, frameMat };
}

function buildMonitor(screenFit?: ScreenFit): { group: THREE.Group; screen: THREE.Mesh; shellMats: THREE.MeshStandardMaterial[] } {
  const group = new THREE.Group();
  const cream = 0xd5cbb2;
  // Big CRT — the screen is the game's information hub, so it owns
  // roughly a third of the frame (reference mockup framing).
  const bodyMat = mat(cream, { roughness: 0.55 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(8.4, 6.8, 3.0), bodyMat);
  body.position.y = 3.7;
  const footMat = mat(0xc4baa0);
  const foot = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.6, 2.4), footMat);
  foot.position.y = 0.3;
  // Screen glass, clearly proud of the front face and NOT tilted — a
  // tilt on a plane this tall dips its top edge behind the body face
  // and the glass gets visibly swallowed (the old "bugged screen").
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(7.3, 5.5),
    new THREE.MeshBasicMaterial({ toneMapped: false }),
  );
  screen.position.set(0, 3.6, 1.56);
  group.add(body, foot);
  shadowed(group);
  group.add(screen); // glass drops no shadow — added after the shadow pass
  screen.userData.hotspot = 'monitor';
  body.userData.hotspot = 'monitor';

  // Optional model swap: replace the CRT's placeholder body/foot with
  // public/models/monitor.glb, but KEEP the live screen plane (keepChild) so
  // the terminal/menu/scope feed keeps rendering. After the swap, the screen
  // plane is re-fitted onto the model's screen so the canvas appears on the
  // real CRT glass; the click hotspot and camera 'screen' pose both read the
  // plane's world transform, so they track wherever it lands. Absent file →
  // silent no-op (the procedural CRT stays). A resize event is dispatched so
  // the renderer recomputes the 'screen' pose against the moved plane.
  void tryLoadModel('monitor', group, MODEL_FOOTPRINTS.monitor, {
    yaw: MODEL_ROT.monitor,
    keepChild: (c) => c === screen,
    onSwap: (model) => {
      // Layout-data screenFit (user-tunable) wins; MODEL_SCREEN is the fallback.
      fitScreenToModel(model, screen, group, screenFit ?? MODEL_SCREEN.monitor);
      dispatchEvent(new Event('resize'));
    },
  });

  return { group, screen, shellMats: [bodyMat, footMat] };
}

/**
 * Overlay the live CRT screen plane onto a swapped monitor model. Fitting
 * priority: (1) a hand-tuned per-model ScreenRect override (best — fills the
 * exact bezel opening), else (2) a mesh whose name looks like a screen
 * (/screen|display|glass|crt/i), moving + scaling the plane just proud of it
 * (and hiding that mesh so the live canvas shows with no z-fight), else
 * (3) the front-center of the model's bounding box, with a console hint.
 *
 * Working in the monitor GROUP's local frame keeps the renderer's screen-pose
 * math (which reads the plane's world transform) correct for free: scaling the
 * 7.3×5.5 plane to the target's size makes its world size match the target.
 */
function fitScreenToModel(
  model: THREE.Group,
  screen: THREE.Mesh,
  group: THREE.Group,
  override?: ScreenRect,
): void {
  const PLANE_W = 7.3;
  const PLANE_H = 5.5;

  // (1) Exact hand-tuned rect — the reliable path for single-baked-mesh models.
  if (override) {
    screen.scale.set(override.w / PLANE_W, override.h / PLANE_H, 1);
    screen.position.set(override.x, override.y, override.z);
    screen.rotation.set(override.rx ?? 0, override.ry ?? 0, override.rz ?? 0);
    return;
  }

  group.updateWorldMatrix(true, false);
  const toLocal = new THREE.Matrix4().copy(group.matrixWorld).invert();

  let target: THREE.Mesh | null = null;
  model.traverse((o) => {
    if (!target && o instanceof THREE.Mesh && /screen|display|glass|crt/i.test(o.name)) target = o;
  });

  const localBox = (obj: THREE.Object3D): THREE.Box3 => {
    obj.updateWorldMatrix(true, false);
    return new THREE.Box3().setFromObject(obj).applyMatrix4(toLocal);
  };

  if (target) {
    const box = localBox(target);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    screen.scale.set((size.x || PLANE_W) / PLANE_W, (size.y || PLANE_H) / PLANE_H, 1);
    screen.position.set(center.x, center.y, box.max.z + 0.02);
    (target as THREE.Mesh).visible = false; // live plane stands in for it
  } else {
    const box = localBox(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    // Fit ~80% width, upper-middle of the shell (where a CRT screen sits).
    screen.scale.set((size.x * 0.8) / PLANE_W, (size.y * 0.55) / PLANE_H, 1);
    screen.position.set(center.x, center.y + size.y * 0.08, box.max.z + 0.02);
    console.info(
      '[monitor.glb] no screen mesh found (looked for names matching ' +
        '/screen|display|glass|crt/i) — the live CRT canvas was parked at the ' +
        'front of the model. Name the screen mesh accordingly for an exact fit.',
    );
  }
}

/**
 * Manila folder as a flat SPRITE prop — the pilot of the "real image on a
 * plane" asset style. Two planes lie flat on the desk (rotation.x = -π/2),
 * exactly one visible at a time. Scene lighting still grades them because
 * they use MeshStandardMaterial with an alpha-tested texture map.
 *
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — folder sprite textures (PNG drop-in)
 * ══════════════════════════════════════════════════════════════════
 * Placeholder canvas textures are drawn below so the repo ships nothing.
 * To use real art, drop top-down PNGs (with transparency) into
 *   public/sprites/folder-closed.png   (~540×680 px)
 *   public/sprites/folder-open.png     (~540×1360 px)
 * They are loaded here and REPLACE the placeholder maps on success; on any
 * error the placeholder is silently kept. No other code changes needed.
 * See public/sprites/README.md.
 */
function buildFolder(): { group: THREE.Group; closedMesh: THREE.Mesh; openMesh: THREE.Mesh } {
  const group = new THREE.Group();

  const spriteMat = (map: THREE.Texture) =>
    new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.4, roughness: 0.9 });

  // Closed folder: footprint 2.7 wide (local x) × 3.4 deep.
  const closedMat = spriteMat(makeClosedFolderTexture());
  const closedMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 3.4), closedMat);
  closedMesh.rotation.x = -Math.PI / 2;
  closedMesh.position.y = 0.02;
  closedMesh.receiveShadow = true;
  closedMesh.castShadow = false;

  // Open folder: 2.7 × 6.8. Its FRONT half (local z 0±1.7) sits over the
  // closed folder's footprint; the flipped-open cover half extends to local
  // −z (world −x under the zone's y-rotation — away from where docs fan out).
  const openMat = spriteMat(makeOpenFolderTexture());
  const openMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 6.8), openMat);
  openMesh.rotation.x = -Math.PI / 2;
  openMesh.position.set(0, 0.02, -1.7); // shift back so front half covers the closed footprint
  openMesh.receiveShadow = true;
  openMesh.castShadow = false;
  openMesh.visible = false;

  closedMesh.visible = true;
  group.add(closedMesh, openMesh);
  group.traverse((o) => (o.userData.hotspot = 'folder'));

  // Attempt the real PNGs; keep the placeholder on any error.
  const loader = new THREE.TextureLoader();
  const applyPng = (mat: THREE.MeshStandardMaterial, url: string) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        mat.map = tex;
        mat.needsUpdate = true;
      },
      undefined,
      () => {
        /* no PNG present — silently keep the placeholder canvas texture */
      },
    );
  };
  applyPng(closedMat, 'sprites/folder-closed.png');
  applyPng(openMat, 'sprites/folder-open.png');

  return { group, closedMesh, openMesh };
}

/** Placeholder: a closed manila folder seen top-down (rounded rect + tab). */
function makeClosedFolderTexture(): THREE.CanvasTexture {
  const W = 270;
  const H = 340;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  roundRect(g, 18, 40, W - 36, H - 58, 14, '#d8b878');
  // Subtle darker edge shading (a bevel along the right + bottom edges).
  g.strokeStyle = 'rgba(120, 90, 40, 0.5)';
  g.lineWidth = 3;
  strokeRoundRect(g, 18, 40, W - 36, H - 58, 14);
  g.fillStyle = 'rgba(150, 115, 55, 0.28)';
  g.fillRect(18, H - 34, W - 36, 16);
  // Tab along the top edge.
  roundRect(g, 40, 22, 96, 34, 10, '#e2c488');
  g.strokeStyle = 'rgba(120, 90, 40, 0.45)';
  g.lineWidth = 2;
  strokeRoundRect(g, 40, 22, 96, 34, 10);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Placeholder: an open folder — flipped-outside cover panel (back half,
 *  darker) adjacent to the lighter interior panel (front half). */
function makeOpenFolderTexture(): THREE.CanvasTexture {
  const W = 270;
  const H = 680;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const half = H / 2;
  // BACK half (top of the canvas → local −z): flipped-open outside cover, darker.
  roundRect(g, 18, 20, W - 36, half - 26, 14, '#c9a869');
  g.fillStyle = 'rgba(120, 90, 40, 0.22)';
  g.fillRect(18, 20, W - 36, half - 26);
  // FRONT half (bottom of the canvas → local +z): lighter interior panel.
  roundRect(g, 18, half + 6, W - 36, half - 26, 14, '#e6cf94');
  // Faint interior paper-line texture on the front panel.
  g.strokeStyle = 'rgba(120, 95, 45, 0.16)';
  g.lineWidth = 1.5;
  for (let y = half + 40; y < H - 30; y += 26) {
    g.beginPath();
    g.moveTo(40, y);
    g.lineTo(W - 40, y);
    g.stroke();
  }
  // Crease/hinge line where the two panels meet.
  g.strokeStyle = 'rgba(105, 78, 35, 0.55)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(18, half);
  g.lineTo(W - 18, half);
  g.stroke();
  // Outer edge shading on both panels.
  g.strokeStyle = 'rgba(120, 90, 40, 0.4)';
  g.lineWidth = 3;
  strokeRoundRect(g, 18, 20, W - 36, half - 26, 14);
  strokeRoundRect(g, 18, half + 6, W - 36, half - 26, 14);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Filled rounded rectangle helper for the placeholder canvases. */
function roundRect(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
}

function strokeRoundRect(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  g.stroke();
}

/**
 * The scene's key-light SpotLight rig. Round 20 removed the visible lamp OBJECT
 * (base/arm/shade/bulb meshes); ONLY this invisible rig remains, at the exact
 * position/target/intensity the old lamp's bulb held — so the lighting is
 * unchanged. It lives on a group positioned at the lamp anchor and stays
 * position-editable in Layout Mode; the lighting sliders still drive its
 * intensity (renderer.setLighting → refs.lampLight.intensity).
 */
function buildLamp(
  lampWorldPos: THREE.Vector3,
  keyIntensity: number,
): { group: THREE.Group; light: THREE.SpotLight } {
  const group = new THREE.Group();

  // Local head position where the old lamp's bulb sat (kept identical so the
  // key light lands in exactly the same place).
  const head = new THREE.Vector3(-2.6, 3.3, 1.3);
  const aimLocal = LAMP_AIM.clone().sub(lampWorldPos);
  const dir = aimLocal.clone().sub(head).normalize();

  // The key light — a wide, very soft SUPPORTING cone over the desk (Round 24:
  // a neutral daylight tone, not the old warm tungsten, so it lifts the scene
  // instead of pooling it). Intensity comes from layout.json lighting.key.
  const light = new THREE.SpotLight(0xf3f1ea, keyIntensity, 45, 1.0, 0.85, 1.6);
  light.position.copy(head).addScaledVector(dir, 0.2);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = 0.02;
  light.target.position.copy(aimLocal);
  group.add(light, light.target);

  return { group, light };
}

/**
 * The TUBE ANALYZER — a small procedural benchtop lab device: a rounded box
 * shell, a tube-sized round slot well on top, a status LED, and a mini display
 * screen on its front (an AnalyzerScreen CanvasTexture). The renderer drives the
 * LED + screen through its analyzer state machine. Swap in `analyzer.glb`
 * (footprint 1.6) to replace the shell (it exercises the model drop-in like any
 * other prop); the `analyzerShell` surface id stays registered for texturing.
 */
function buildAnalyzer(): {
  group: THREE.Group;
  shellMats: THREE.MeshStandardMaterial[];
  accentMat: THREE.MeshStandardMaterial;
  ledMat: THREE.MeshStandardMaterial;
  screen: AnalyzerScreen;
} {
  const g = new THREE.Group();
  // Clean CREAM lab-instrument shell (Round 24) + a soft warm-gray top deck. A
  // cool cyan emissive (intensity 0) is pulsed up by the renderer for the drop
  // highlight.
  const shell = mat(0xf0ece2, { roughness: 0.5, metalness: 0.1, emissive: 0x2f7d8a, emissiveIntensity: 0 });
  const deck = mat(0xbfc0ba, { roughness: 0.5, metalness: 0.15, emissive: 0x2f7d8a, emissiveIntensity: 0 });

  const W = 1.3;
  const Dp = 1.0;
  const bodyH = 0.72;
  const body = new THREE.Mesh(new THREE.BoxGeometry(W, bodyH, Dp), shell);
  body.position.y = bodyH / 2;
  g.add(body);

  // Round 24: a colorful accent stripe across the front of the shell — plum by
  // default (theme.analyzerAccent, live-tunable via the Colors section).
  const accentMat = mat(new THREE.Color(THEME_DEFAULTS.analyzerAccent).getHex(), {
    roughness: 0.45,
    metalness: 0.1,
  });
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(W + 0.004, 0.09, Dp + 0.004), accentMat);
  stripe.position.y = bodyH - 0.16;
  g.add(stripe);

  // Top deck plate (slightly inset, darker) — the slot well sits in it.
  const top = new THREE.Mesh(new THREE.BoxGeometry(W - 0.14, 0.06, Dp - 0.14), deck);
  top.position.y = bodyH + 0.03;
  g.add(top);

  // Round slot well (a shallow dark cylinder recess) sized for a tube, toward
  // the back so a seated tube stands clear of the front display.
  const wellOuter = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.2, 0.12, 20),
    mat(0x6d7274, { roughness: 0.5, metalness: 0.2 }),
  );
  wellOuter.position.set(0, bodyH + 0.02, -0.18);
  g.add(wellOuter);
  const wellHole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.15, 0.15, 0.14, 20),
    new THREE.MeshStandardMaterial({ color: 0x101413, roughness: 0.9 }),
  );
  wellHole.position.set(0, bodyH + 0.03, -0.18);
  g.add(wellHole);

  // Status LED — a small dome on the top deck. Its material's color/emissive are
  // driven by the renderer (off / amber blink / solid green).
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x223027,
    roughness: 0.35,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), ledMat);
  led.position.set(W / 2 - 0.18, bodyH + 0.06, 0.26);
  g.add(led);

  // Mini display screen on the front face, tilted up slightly to read from the
  // player's eye level. Uses the AnalyzerScreen CanvasTexture (own little look).
  const screen = new AnalyzerScreen();
  const screenMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.82, 0.49),
    new THREE.MeshBasicMaterial({ map: screen.texture, toneMapped: false }),
  );
  screenMesh.position.set(0, bodyH * 0.55, Dp / 2 + 0.001);
  screenMesh.rotation.x = -0.12;
  // A thin dark bezel behind the screen.
  const bezel = new THREE.Mesh(
    new THREE.PlaneGeometry(0.92, 0.58),
    new THREE.MeshStandardMaterial({ color: 0x14181a, roughness: 0.7 }),
  );
  bezel.position.set(0, bodyH * 0.55, Dp / 2 - 0.002);
  bezel.rotation.x = -0.12;

  shadowed(g);
  g.add(bezel); // dark bezel behind, then the live screen just proud of it
  g.add(screenMesh);

  return { group: g, shellMats: [shell, deck], accentMat, ledMat, screen };
}

/**
 * Molded lab-green plastic slide TRAY (Round 23 — reference: Thirth's real
 * slide-tray photos). A low base slab, two long side walls, and a DENSE COMB of
 * fine groove ribs the glass slides stand LANDSCAPE (long edge down) inside,
 * packed edge-to-edge. The rib pitch must match the 'row' arranger pitch
 * (RACK_PITCH) so the physical grooves and the slide placements can never drift
 * (see arrangers.ts); slides occupy the MIDDLE N of the RACK_SLOTS grooves.
 *
 * The material family matches the teal tube rack: MeshPhysicalMaterial (a
 * MeshStandardMaterial subclass, so the texture registry still accepts it) tuned
 * to smooth injection-molded polypropylene — non-metallic, mid roughness, a thin
 * clearcoat sheen — in classic lab green. The `slideBox` surface id stays
 * registered so a texture drop-in can still re-skin it, and a `rack.glb` swap
 * replaces the whole tray. Walls are LOW so the packed slides stand proud of the
 * comb, matching the photos.
 */
function buildSlideTray(): { group: THREE.Group; mats: THREE.MeshStandardMaterial[] } {
  const g = new THREE.Group();
  const plastic = (color: number, roughness: number): THREE.MeshPhysicalMaterial =>
    new THREE.MeshPhysicalMaterial({
      color,
      roughness,
      metalness: 0,
      clearcoat: 0.4,
      clearcoatRoughness: 0.3,
    });
  const green = plastic(0x2e8b4a, 0.42); // classic lab green body
  const greenDark = plastic(0x24713b, 0.46); // slightly darker base + ribs
  // Shared with the 'row' arranger so the physical grooves and the slide
  // placements can never drift (see arrangers.ts).
  const PITCH = RACK_PITCH; // 0.22
  const SLOTS = RACK_SLOTS; // 10
  const len = SLOTS * PITCH + 0.28; // x length ≈ 2.48 (packed comb + margin)
  const depth = 1.4; // z — holds the 1.1-deep landscape slides
  const wallH = 0.34; // low side walls (slides stand proud)
  const ribH = 0.3; // groove ribs a touch below the walls

  // Base slab.
  const base = new THREE.Mesh(new THREE.BoxGeometry(len, 0.1, depth), greenDark);
  base.position.y = 0.05;
  g.add(base);
  // Two long side walls (front/back, running along x).
  for (const zs of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(len, wallH, 0.07), green);
    wall.position.set(0, wallH / 2, zs * (depth / 2 - 0.035));
    g.add(wall);
  }
  // Dense comb of groove ribs (RACK_SLOTS+1 ribs bounding RACK_SLOTS grooves).
  // Thin ribs at the tight pitch read as the packed comb; the outermost ribs
  // double as end caps. Each rib spans the tray depth (minus a small margin).
  for (let i = 0; i <= SLOTS; i++) {
    const x = (i - SLOTS / 2) * PITCH;
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.03, ribH, depth - 0.1), greenDark);
    rib.position.set(x, 0.1 + ribH / 2, 0);
    g.add(rib);
  }
  return { group: shadowed(g), mats: [green, greenDark] };
}

/**
 * Molded lab-plastic test-tube rack (polypropylene): a base slab, two end
 * panels, and two top rails that cradle the standing glass tubes (the 'tubes'
 * clue items). The tubes are separate draggable objects
 * (ObjectFactory.buildTestTube); this is just the static holder. Swap in a real
 * `tubes.glb` (footprint 2.9) to replace it.
 *
 * The material is MeshPhysicalMaterial (a MeshStandardMaterial subclass, so the
 * texture drop-in registry still accepts it) tuned to read as smooth injection-
 * molded plastic: non-metallic, mid roughness, and a thin clearcoat for the
 * faint sheen real lab racks have. A cool lab teal-blue pops against the warm
 * walnut desk. The `tubeRack` surface id stays registered, so a future texture
 * drop-in can still re-skin it.
 */
function buildTubeRack(): { group: THREE.Group; mats: THREE.MeshStandardMaterial[] } {
  const g = new THREE.Group();
  const plastic = (color: number, roughness: number): THREE.MeshPhysicalMaterial =>
    new THREE.MeshPhysicalMaterial({
      color,
      roughness,
      metalness: 0,
      clearcoat: 0.45,
      clearcoatRoughness: 0.3,
    });
  const wood = plastic(0x2f7d8a, 0.35); // lab teal-blue body
  const woodDark = plastic(0x256571, 0.4); // slightly darker end panels
  // Base slab.
  const base = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.12, 0.7), wood);
  base.position.y = 0.06;
  g.add(base);
  // Two end panels.
  for (const xs of [-1, 1]) {
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.95, 0.7), woodDark);
    panel.position.set(xs * (2.7 / 2 - 0.07), 0.5, 0);
    g.add(panel);
  }
  // Two top rails at y ≈ 0.82 that the tube necks pass between.
  for (const zs of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.09, 0.1), wood);
    rail.position.set(0, 0.82, zs * 0.22);
    g.add(rail);
  }
  return { group: shadowed(g), mats: [wood, woodDark] };
}

/** Vintage brass microscope; scoped slides rest on its stage. The two
 *  brass materials carry a warm emissive (intensity 0) that the renderer
 *  pulses up when a slide is dragged over it (the "inspect here" cue).
 *  The eyepiece mesh is returned separately — it becomes its own hotspot
 *  (clicking it with a slide scoped opens the first-person eyepiece view). */
function buildMicroscope(): {
  group: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  eyepiece: THREE.Mesh;
} {
  const g = new THREE.Group();
  const brass = mat(0xb08d3e, { metalness: 0.7, roughness: 0.32, emissive: 0xb08d3e, emissiveIntensity: 0 });
  const brassDark = mat(0x8a6c2c, { metalness: 0.7, roughness: 0.38, emissive: 0xb08d3e, emissiveIntensity: 0 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.25, 1.1), brassDark);
  base.position.y = 0.12;
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 1.7, 12), brass);
  pillar.position.set(-0.32, 1.05, -0.1);
  pillar.rotation.z = 0.18;
  const stage = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.08, 0.75), brassDark);
  stage.position.set(0.1, 1.05, 0.1);
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.21, 1.25, 12), brass);
  tube.position.set(0.05, 2.0, 0.05);
  tube.rotation.z = -0.35;
  const eyepiece = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.32, 10), brassDark);
  eyepiece.position.set(0.3, 2.62, 0.05);
  eyepiece.rotation.z = -0.35;
  g.add(base, pillar, stage, tube, eyepiece);
  return { group: shadowed(g), mats: [brass, brassDark], eyepiece };
}

/**
 * The coffee mug — now a small INTERACTABLE (Round 24): clicking it sips; on
 * the 3rd sip it visibly empties. The renderer drives that state through the
 * NAMED meshes here: `mugCoffee` (the full coffee surface, hidden when empty)
 * and `mugStain` (a faint dried ring, shown when empty). A mug.glb swap loses
 * the named meshes — sips still play, the visual change just no-ops.
 */
function buildMug(): THREE.Group {
  const g = new THREE.Group();
  const cream = mat(0xd9cdb4, { roughness: 0.45 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.38, 0.95, 20), cream);
  body.position.y = 0.48;
  // Full torus in the vertical XY plane, half-buried in the body wall so
  // the handle visibly attaches (the old partial arc floated apart).
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.065, 12, 24), cream);
  handle.position.set(0.5, 0.5, 0);
  const coffee = new THREE.Mesh(new THREE.CircleGeometry(0.36, 20), mat(0x3a2417, { roughness: 0.25 }));
  coffee.rotation.x = -Math.PI / 2;
  coffee.position.y = 0.9;
  coffee.name = 'mugCoffee';
  // Dried-coffee stain ring on the (empty) interior floor — hidden until the
  // 3rd sip. Sits lower than the full surface so it reads as the bottom.
  const stain = new THREE.Mesh(
    new THREE.RingGeometry(0.16, 0.3, 20),
    mat(0x5a4330, { roughness: 0.9 }),
  );
  stain.rotation.x = -Math.PI / 2;
  stain.position.y = 0.52;
  stain.name = 'mugStain';
  stain.visible = false;
  g.add(body, handle, coffee, stain);
  shadowed(g);
  g.traverse((o) => (o.userData.hotspot = 'mug'));
  return g;
}

function buildKeyboard(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.22, 1.35), mat(0xcfc6ae, { roughness: 0.6 }));
  body.position.y = 0.11;
  body.rotation.x = 0.04;
  g.add(body);
  // Key rows as thin strips (cheap, reads as a keyboard from the game camera).
  for (let r = 0; r < 4; r++) {
    const row = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.06, 0.2), mat(0xa89e86));
    row.position.set(0, 0.23, -0.45 + r * 0.3);
    g.add(row);
  }
  return shadowed(g);
}

/**
 * The mouse — retinted at boot to MATCH THE KEYBOARD's shell (theme.mouseColor,
 * seeded from the dominant color of Thirth's keyboard.glb; fine-tunable via the
 * Colors section). The build color is just the pre-theme fallback.
 */
function buildMouse(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(0.34, 16, 12),
    mat(new THREE.Color(THEME_DEFAULTS.mouseColor).getHex(), { roughness: 0.5 }),
  );
  body.scale.set(1, 0.55, 1.4);
  body.position.y = 0.18;
  g.add(body);
  return shadowed(g);
}

/**
 * Smartphone slab lying face-up — now an INTERACTABLE (Round 24): hover shows
 * a placard bubble, click tucks it off the desk edge (declutter). The
 * renderer's tuckPhone drives the slide; it stays gone until reset.
 */
function buildPhone(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.07, 1.6), mat(0x15171a, { metalness: 0.3, roughness: 0.4 }));
  body.position.y = 0.04;
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.7, 1.48),
    mat(0x0b0d11, { metalness: 0.1, roughness: 0.15 }),
  );
  screen.rotation.x = -Math.PI / 2;
  screen.position.y = 0.08;
  g.add(body, screen);
  shadowed(g);
  g.traverse((o) => (o.userData.hotspot = 'phone'));
  return g;
}

// ── Round 24 wonder props (decorative Utopian Scholastic set dressing) ──

/**
 * A small ANTIQUE DESK GLOBE on a stand — parchment sphere with seeded sepia
 * continents (canvas texture), a thin meridian arc, tilted axis, wooden base.
 */
function buildGlobe(): THREE.Group {
  const g = new THREE.Group();
  const wood = mat(0x8a6b45, { roughness: 0.6 });
  const brassM = mat(0xa8873e, { metalness: 0.65, roughness: 0.35 });
  // Base + stem.
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.1, 18), wood);
  base.position.y = 0.05;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.28, 10), brassM);
  stem.position.y = 0.22;
  g.add(base, stem);
  // Tilted globe assembly (sphere + axis + meridian ring) on the classic 23.5°.
  const assembly = new THREE.Group();
  assembly.position.y = 0.82;
  assembly.rotation.z = -0.41;
  const sphereMat = new THREE.MeshStandardMaterial({
    map: makeGlobeTexture(),
    roughness: 0.55,
    metalness: 0,
  });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.42, 24, 18), sphereMat);
  const axis = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.06, 8), brassM);
  const meridian = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.018, 8, 32), brassM);
  meridian.rotation.y = Math.PI / 2;
  assembly.add(sphere, axis, meridian);
  g.add(assembly);
  return shadowed(g);
}

/** Parchment globe texture: sepia sea + seeded darker-sepia continent blobs. */
function makeGlobeTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#dcc79b'; // aged parchment sea
  g.fillRect(0, 0, W, H);
  // Faint latitude lines.
  g.strokeStyle = 'rgba(120, 95, 55, 0.25)';
  g.lineWidth = 1;
  for (let i = 1; i < 6; i++) {
    g.beginPath();
    g.moveTo(0, (H / 6) * i);
    g.lineTo(W, (H / 6) * i);
    g.stroke();
  }
  // Seeded continent blobs (deterministic — same globe every boot).
  let seed = 47;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  g.fillStyle = '#9c7a48';
  for (let i = 0; i < 14; i++) {
    const cx = rand() * W;
    const cy = H * 0.15 + rand() * H * 0.7;
    g.beginPath();
    for (let a = 0; a < Math.PI * 2; a += 0.5) {
      const r = 8 + rand() * 16;
      const x = cx + Math.cos(a) * r * 1.6;
      const y = cy + Math.sin(a) * r * 0.8;
      a === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.closePath();
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * A stack of three ENCYCLOPEDIA volumes — cream page blocks with vivid
 * colorful spines (red / yellow / plum), slightly rotated like a real pile.
 */
function buildBooks(): THREE.Group {
  const g = new THREE.Group();
  const pages = mat(0xefe6cf, { roughness: 0.85 });
  const spines = [0xd6402f, 0xe8a80c, 0x7a4fc0];
  const H_BOOK = 0.22;
  const rots = [0.12, -0.09, 0.22];
  for (let i = 0; i < 3; i++) {
    const book = new THREE.Group();
    const w = 1.5 - i * 0.08;
    const d = 1.05 - i * 0.05;
    // Page block.
    const block = new THREE.Mesh(new THREE.BoxGeometry(w, H_BOOK, d), pages);
    // Cover: a slightly larger, thin colored slab top + bottom + spine edge.
    const coverMat = mat(spines[i], { roughness: 0.5 });
    const top = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.025, d + 0.06), coverMat);
    top.position.y = H_BOOK / 2;
    const bottom = top.clone();
    bottom.position.y = -H_BOOK / 2;
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.05, H_BOOK + 0.05, d + 0.06), coverMat);
    spine.position.x = -(w / 2 + 0.02);
    book.add(block, top, bottom, spine);
    book.position.y = H_BOOK / 2 + 0.03 + i * (H_BOOK + 0.03);
    book.rotation.y = rots[i];
    g.add(book);
  }
  return shadowed(g);
}

/**
 * A small AMETHYST-style crystal cluster on a gray stone base — translucent
 * plum shards (the museum mineral-sample icon).
 */
function buildCrystal(): THREE.Group {
  const g = new THREE.Group();
  const rock = new THREE.Mesh(
    new THREE.DodecahedronGeometry(0.28, 0),
    mat(0x8d8a84, { roughness: 0.95 }),
  );
  rock.position.y = 0.16;
  rock.scale.y = 0.6;
  g.add(rock);
  const crystalMat = new THREE.MeshPhysicalMaterial({
    color: 0x8a5fd0,
    roughness: 0.15,
    metalness: 0,
    transmission: 0.55,
    ior: 1.55,
    thickness: 0.3,
  });
  const shards: [number, number, number, number, number][] = [
    // [x, z, height, radius, lean]
    [0, 0, 0.66, 0.11, 0],
    [0.14, 0.08, 0.44, 0.08, 0.35],
    [-0.13, 0.06, 0.5, 0.09, -0.3],
    [0.02, -0.14, 0.38, 0.07, 0.18],
  ];
  for (const [x, z, h, r, lean] of shards) {
    const shard = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6), crystalMat);
    shard.position.set(x, 0.22 + h / 2, z);
    shard.rotation.z = lean;
    g.add(shard);
  }
  return shadowed(g);
}

/** A pen lying on the desk (pure décor, cheap). */
function buildPen(color: number): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 8), mat(color, { metalness: 0.4, roughness: 0.4 }));
  body.rotation.z = Math.PI / 2;
  body.position.y = 0.04;
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.12, 8), mat(0x83868c, { metalness: 0.5, roughness: 0.35 }));
  tip.rotation.z = -Math.PI / 2;
  tip.position.set(0.61, 0.04, 0);
  g.add(body, tip);
  return shadowed(g);
}
