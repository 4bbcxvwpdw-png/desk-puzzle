/**
 * Three.js implementation of SceneRendererAPI.
 *
 * Why real-time 3D (approach A): one camera, one light rig, and one
 * shadow map mean every object shares perspective, lighting, and
 * shadows BY CONSTRUCTION — flat-overlay incoherence (the failure mode
 * of the previous DOM-collage attempt) is structurally impossible.
 *
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: RENDERING — lights, camera, post, quality knobs
 * live here. EXTENSION POINT: ASSETS — meshes come from
 * DeskEnvironment.ts / ObjectFactory.ts; swap those for GLTF loads.
 * ══════════════════════════════════════════════════════════════════
 */
import * as THREE from 'three';
import type {
  SceneRendererAPI,
  Hotspot,
  ScopeInfo,
  PanelAnchor,
  ScreenMode,
  ScreenMenuModel,
  CameraPose,
} from '../SceneRenderer';
import type { PuzzleCase, PuzzleItem, ZoneId } from '../../content/types';
import type {
  SceneSet,
  ZoneDef,
  ItemStyle,
  LightingSettings,
  SeatOffset,
  ScatterRegion,
} from '../../content/sceneLayout';
import {
  DESK_W,
  DESK_D,
  LIGHTING_DEFAULTS,
  ITEM_SCALES_DEFAULTS,
  MICROSCOPE_SEAT_DEFAULT,
  ANALYZER_SEAT_DEFAULT,
  CORK_SCATTER_DEFAULT,
  THEME_DEFAULTS,
  type ThemeSettings,
} from '../../content/sceneLayout';
import { buildDeskEnvironment, applyFloorChecker, type DeskRefs } from './DeskEnvironment';
import { loadTextureManifest } from './textureDropIn';
import { buildClueObject, FACE_SIZES } from './ObjectFactory';
import { arrange, scatterStickies, type LocalPlacement } from './arrangers';
import { ScreenSurface } from './ScreenSurface';
import { Spring, Spring3, SPRINGS } from '../../animation/spring';
import { Animator } from '../../animation/animator';
import { prefersReducedMotion } from '../../animation/reducedMotion';

const DRAG_HEIGHT = 1.7; // world y of the drag plane
/** Straight-up lift a slide/tube rises out of its rack before chasing the cursor. */
const ASCENT_CLEARANCE = 1.5;
/** Slack above the natural carry height a carried clue's y-target may never exceed. */
const MAX_CARRY_MARGIN = 0.3;
const HOVER_LIFT = 0.16;
/**
 * Round 23b hover choreography for tray slides — RISE, then FACE, and the
 * exact reverse on unhover (never rotating inside the packed comb):
 *  1. 'rising': the hovered slide goes straight UP, still edge-on.
 *  2. 'faced': once its bottom edge clears the neighbors' top edge (+ margin,
 *     gated in the frame loop) it turns fully FACE-ON to the viewer — yaw
 *     computed toward the CAMERA'S actual position (atan2 from the slide, not
 *     a fixed angle).
 *  3. 'returning': unhover turns it back edge-on while still up top; only when
 *     the yaw is near-home again does it drop into its groove.
 * SLIDE_HOVER_LIFT is 0.6 (up from the Round-23 0.45): at 0.45 a face-on
 * slide's bottom edge (0.79 − ~0.27 half-height) sat BELOW the neighbors' top
 * edge (0.59), so the turn would sweep through their corners; 0.6 clears it.
 * Because a face-on transmissive plate ghosts out (the letter washes away),
 * hover ALSO springs the clear glass toward a SOLID look — transmission→0,
 * roughness up to the value below — via the per-tile glassSolid spring in the
 * frame loop; unhover/settle restores the full-transmission glass.
 */
const SLIDE_HOVER_LIFT = 0.6; // slides pop up clear of the tray comb on hover
const SLIDE_HOVER_SOLID_ROUGHNESS = 0.4; // hovered glass roughness (rest 0.06)
/** Extra clearance above the neighbors' top edge before the face-on turn. */
const SLIDE_TURN_MARGIN = 0.02;
/** Yaw proximity to home (rad) at which a returning slide may descend. */
const SLIDE_RETURN_YAW_EPS = 0.06;
const TUBE_HOVER_LIFT = 0.4; // tubes lift up out of the rack on hover
/** Depth in front of the camera at which billboarded panel items float. */
const PANEL_DEPTH = 5;
/** Cap on a billboarded item's on-screen height (px) so tall docs don't loom. */
const PANEL_MAX_HPX = 120;

/** Orientation that shows the label face-up (on the scope stage). */
const FLAT_ROT: Record<ItemStyle, [number, number, number]> = {
  sticky: [-Math.PI / 2, 0, 0],
  document: [0, 0, 0], // label baked facing up
  tile: [-Math.PI / 2, 0, 0],
  tube: [0, 0, 0], // carried upright (a tube on its side would spill)
  card: [-Math.PI / 2, 0, 0],
};

/**
 * Orientation while an item is being CARRIED / staged. Stickies and slides
 * stay UPRIGHT (face the camera) the whole way — no face-up flip on pickup
 * followed by a billboard flip at the panel. Documents, tubes, and desk cards
 * keep their FLAT_ROT carry pose (tubes are already upright; docs/cards read
 * fine held flat).
 */
const CARRY_ROT: Record<ItemStyle, [number, number, number]> = {
  sticky: [0, 0, 0], // upright, facing the camera
  document: [0, 0, 0], // from FLAT_ROT
  tile: [0, 0, 0], // upright, facing the camera
  tube: [0, 0, 0], // from FLAT_ROT (already upright)
  card: [-Math.PI / 2, 0, 0], // from FLAT_ROT
};

/** Orientation that maps each style's LABEL face onto +z (toward the camera). */
const WALL_ROT: Record<ItemStyle, [number, number, number]> = {
  sticky: [0, 0, 0],
  document: [Math.PI / 2, 0, 0],
  tile: [0, 0, 0],
  tube: [0, 0, 0],
  card: [0, 0, 0],
};

type ItemState = 'home' | 'drag' | 'scoped' | 'analyzed' | 'staged' | 'solved';

/**
 * Canonicalize a rotation that is EFFECTIVELY a pure yaw into the (0, yaw, 0)
 * euler form. Euler.setFromQuaternion may hand back the equivalent
 * (π, π−yaw, π) representation — the identical ORIENTATION, but components
 * that ambush any math editing the yaw alone: the Round-23b face-on turn kept
 * home x/z (both π) and swapped in a camera-bearing y, which effectively
 * yawed to π−bearing — the player saw the slide's BACK (its single-sided
 * frost/smear planes invisible, a blank plate). Non-pure-yaw rotations are
 * returned unchanged.
 */
function pureYawEuler(rot: THREE.Euler): THREE.Euler {
  const q = new THREE.Quaternion().setFromEuler(rot);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const z = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  const isPureYaw = Math.abs(up.x) < 1e-6 && Math.abs(up.z) < 1e-6 && Math.abs(z.y) < 1e-6;
  return isPureYaw ? new THREE.Euler(0, Math.atan2(z.x, z.z), 0) : rot;
}

interface ItemVisual {
  id: string;
  item: PuzzleItem;
  style: ItemStyle;
  zone: ZoneDef;
  /** Slot index of this item within its zone (for slotOverrides lookup). */
  slotIndex: number;
  group: THREE.Group;
  glowMats: THREE.MeshStandardMaterial[];
  // Home placement (folder items carry both closed and open variants).
  homePos: THREE.Vector3;
  homeRot: THREE.Euler;
  openPos?: THREE.Vector3;
  openRot?: THREE.Euler;
  /** Base scale for this item — the per-TYPE itemScales value (global, uniform). */
  baseScale: number;
  // Springs drive ALL motion. `scale` is a MULTIPLIER over baseScale; the
  // rendered scale is `baseScale * scale.value` (billboard math divides
  // baseScale back out so on-screen panel sizing stays correct).
  pos: Spring3;
  rot: Spring3;
  scale: Spring;
  glow: Spring;
  state: ItemState;
  /** Tile-slide return: fly to an above-slot waypoint, then descend. */
  pendingDescent?: boolean;
  /**
   * Grab clearance (mirror of pendingDescent): a slide/tube lifted from its
   * rack/box first rises STRAIGHT UP to an above-slot waypoint before it may
   * chase the cursor — so the pickup path never slices through the rails/walls.
   * While set, dragItemTo stashes the cursor's desired (x,z) here without
   * retargeting the position spring.
   */
  pendingAscent?: boolean;
  ascentStash?: { x: number; z: number };
  /**
   * Corkboard return: a wall sticky settles first to a waypoint just IN FRONT
   * of the board, then to its true home — so the settle overshoot can't punch
   * the sticky face behind the cork plane.
   */
  pendingWallApproach?: boolean;
  /**
   * Staged/solved items are reparented INTO the camera (camera.attach) and
   * given CONSTANT camera-local targets, so they are structurally rigid
   * against camera parallax — no per-frame chasing, no pinning flag. This is
   * true while the item lives under the camera; leaving staged/solved
   * reparents it back to the scene (scene.attach).
   */
  inCameraSpace?: boolean;
  /**
   * Tile slides only (Round 23b): the clear-glass MeshPhysicalMaterial and the
   * spring that drives it between the full-transmission rest look (0) and the
   * solid readable hover look (1). Target derived per frame from hover/focus +
   * home state, so every state transition (drag/scope/stage/settle) restores
   * the glass automatically.
   */
  glassMat?: THREE.MeshPhysicalMaterial;
  glassSolid?: Spring;
  /**
   * Round 23b slide-hover choreography phase (tile + state 'home' only):
   * 'rising' = going straight up, still edge-on (face-on turn deferred until
   * the bottom edge clears the neighbors — gated in the frame loop);
   * 'faced' = up top, turned face-on to the camera;
   * 'returning' = unhovered: turning back edge-on up top, drops into the
   * groove once the yaw is near-home. Cleared by every state transition.
   */
  hoverPhase?: 'rising' | 'faced' | 'returning';
}

export class ThreeSceneRenderer implements SceneRendererAPI {
  private renderer!: THREE.WebGLRenderer;
  private frameIntervalMs = 1000 / 60;
  private lastFrameMs = 0;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private refs!: DeskRefs;
  private set!: SceneSet;
  private screen!: ScreenSurface;
  private spill!: THREE.PointLight;
  // Lighting rig references, kept so Layout Mode can tune them live (setLighting).
  private hemiLight!: THREE.HemisphereLight;
  private ambientLight!: THREE.AmbientLight;
  private fillLight!: THREE.DirectionalLight;
  private wallGlowLight!: THREE.PointLight;
  private items = new Map<string, ItemVisual>();
  /** The mounted puzzle's id — seeds the corkboard scatter (Round 22). */
  private puzzleId = '';
  // ── Round 24: theme + small desk interactables ──
  /** The live theme (layout `theme` merged over defaults). */
  private theme: ThemeSettings = { ...THEME_DEFAULTS };
  /** Sips taken from the mug (3rd empties it). */
  private mugSips = 0;
  /** True once the phone has been tucked off the desk. */
  private phoneTucked = false;
  /** The phone group's home transform, captured at mount (for reset). */
  private phoneHome: { pos: THREE.Vector3; rotY: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private animator = new Animator();
  private clock = new THREE.Clock();
  private container: HTMLElement | null = null;
  private rafId = 0;

  // ── Round 19: boot loading screen ──
  /** True while the CRT shows the 'loading' bar; the loop watches for completion. */
  private loadingActive = false;
  /** Fired once (then cleared) when the eased loading bar has run out. */
  private onLoadingDone: (() => void) | null = null;

  private hoverId: string | null = null;
  private focusId: string | null = null;
  private scopedId: string | null = null;

  // ── Round 20: the tube analyzer state machine ──
  /** The tube currently seated in the analyzer, or null. */
  private analyzerId: string | null = null;
  /** idle → busy (processing) → done (readout shown). */
  private analyzerPhase: 'idle' | 'busy' | 'done' = 'idle';
  /** Seconds elapsed in the current 'busy' process (fires 'done' at 2.0s). */
  private analyzerTimer = 0;
  /** LED blink accumulator (amber blink while busy). */
  private analyzerBlink = 0;
  /** Readout lines to type out once the process completes. */
  private analyzerLines: string[] = [];
  /** Wired by the game (bootGame) — fires when a process completes. */
  private onAnalyzerDoneCb: ((id: string) => void) | null = null;
  /** Shell emissive glow for the drop highlight (mirror of scopeGlow). */
  private analyzerGlow = new Spring(0, SPRINGS.medium);
  private static readonly ANALYZER_PROCESS_SEC = 2.0;
  /**
   * Keep-out AABBs (world XZ footprint + top Y) for tall seated props — the
   * monitor and microscope. A carried clue whose target (x,z) lands inside a
   * footprint is lifted OVER the prop's top instead of dragged through it (no
   * physics engine). Recomputed at each pickup (liftItem) so it tracks any
   * live Layout-Mode move or the async model swap.
   */
  private obstacles: { minX: number; maxX: number; minZ: number; maxZ: number; topY: number }[] = [];
  private folderOpen = false;
  /** Screen-space (CSS px) anchor per staged/solved item, from the HUD. */
  private panelAnchors = new Map<string, PanelAnchor>();
  /**
   * Cached CAMERA-LOCAL targets (position + scale) per staged/solved item.
   * Recomputed only when the anchor map or canvas size changes — never per
   * frame. Because the targets are constant in camera space, the springs
   * converge and the item rides rigidly with the camera (zero parallax).
   */
  private camLocalTargets = new Map<string, { pos: THREE.Vector3; scale: number }>();
  /** Per-style quaternion that turns the item's label face toward +z. */
  private preQ: Record<ItemStyle, THREE.Quaternion> = {} as Record<ItemStyle, THREE.Quaternion>;
  /** Warm-brass emissive intensity for the microscope drop highlight. */
  private scopeGlow = new Spring(0, SPRINGS.medium);
  private camBase = new THREE.Vector3();
  // Near eye-level framing (reference photo sits just above the desk plane).
  private camLook = new THREE.Vector3(0, 2.2, -0.6);
  /** The look point the camera is currently aimed at (tracked for tweens). */
  private camLookCurrent = new THREE.Vector3(0, 2.2, -0.6);

  // ── Round 10: camera poses + zoom transitions ──────────────────────
  /** 'screen' pose: dead in front of the CRT, screen overfilling the viewport. */
  private camScreenPos = new THREE.Vector3();
  private camScreenLook = new THREE.Vector3();
  private camScreenDist = 0;
  /** 'eyepiece' pose (Round 21): hovering at the microscope's eyepiece. */
  private camEyePos = new THREE.Vector3();
  private camEyeLook = new THREE.Vector3();
  private poseMode: CameraPose = 'desk';
  /** Active eased camera transition (null when static). */
  private camTween: {
    fromPos: THREE.Vector3;
    toPos: THREE.Vector3;
    fromLook: THREE.Vector3;
    toLook: THREE.Vector3;
    t: number; // 0..1 (normalized)
    dur: number; // seconds
    staticStart: number; // seconds into the tween
    staticDur: number; // seconds
    staticFired: boolean;
    staticEnded: boolean;
    targetPose: CameraPose;
    /** Screen mode to swap to UNDER static cover (menu ↔ terminal), if any. */
    pendingMode?: ScreenMode;
    onDone?: () => void;
  } | null = null;

  /**
   * Audio hook fired at the exact instant a static burst begins — the same
   * synchronous call that turns the static VISUAL on. Wired by main.ts to
   * audio.playStatic(dur) so sound + visual are one atomic beat.
   */
  private staticAudioHook: ((durationSec: number) => void) | null = null;
  /** DEV: true only when a burst-start ran both the visual + the audio hook. */
  lastBurstAudioSync = false;
  /** DEV: ordered {t, event} log for ONE transition (staticOn/modeSwap/staticOff). */
  transitionLog: { t: number; event: string }[] = [];
  /** Aspect-dependent menu safe rect (canvas px) — the visible sub-rect of the overfilled screen. */
  private menuSafeRectPx: { x0: number; y0: number; x1: number; y1: number } | null = null;

  // ── lifecycle ─────────────────────────────────────────────────────

  mount(container: HTMLElement, set: SceneSet, puzzle: PuzzleCase): void {
    this.container = container;
    this.set = set;

    const device = navigator as Navigator & { deviceMemory?: number };
    const lowPower =
      (device.hardwareConcurrency > 0 && device.hardwareConcurrency <= 4) ||
      (device.deviceMemory !== undefined && device.deviceMemory <= 4);
    this.frameIntervalMs = 1000 / (lowPower ? 30 : 60);
    this.renderer = new THREE.WebGLRenderer({
      antialias: !lowPower,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, lowPower ? 1 : 1.5));
    // Soft PCF shadows and DPR 2 were the two largest continuous GPU costs.
    // Low-power devices keep the scene lighting but skip dynamic shadows.
    this.renderer.shadowMap.enabled = !lowPower;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Lighting values come from layout.json (set.lighting), falling back to
    // the hand-tuned defaults. Persisted + tunable live in Layout Mode.
    const lighting: LightingSettings = { ...LIGHTING_DEFAULTS, ...(set.lighting ?? {}) };
    this.renderer.toneMappingExposure = lighting.exposure;
    this.renderer.domElement.className = 'scene-canvas';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Utopian Scholastic (Round 24): a bright museum-morning WARM CREAM ground,
    // not the old moody near-black (re-warmed per Thirth — "too white/cool").
    this.scene.background = new THREE.Color(0xece5d3);
    this.camera = new THREE.PerspectiveCamera(41, 1, 0.1, 100);
    // The camera must live IN the scene graph: staged/solved items are
    // reparented into it (camera.attach) and only render as camera
    // descendants if the camera is itself a descendant of the scene. Without
    // this, renderer.render walks the scene and skips camera children
    // entirely — the staged items vanish even though raycasts still hit them
    // (itemAt tests an explicit object list, not the render tree).
    this.scene.add(this.camera);

    // ── light rig (RENDERING extension point) ──────────────────────
    // Utopian Scholastic (Round 24): high-key museum daylight. A cool sky over
    // a warm pale-maple bounce, a warm neutral ambient, and a soft fill keep
    // shadows soft, light, and low-contrast — the lamp spot is only a gentle
    // supporting key now (see buildLamp).
    this.hemiLight = new THREE.HemisphereLight(0xf2eee2, 0xd8ccb0, lighting.hemisphere);
    this.scene.add(this.hemiLight);
    this.ambientLight = new THREE.AmbientLight(0xfaf6ec, lighting.ambient);
    this.scene.add(this.ambientLight);
    this.fillLight = new THREE.DirectionalLight(0xf4f0e4, lighting.fill);
    this.fillLight.position.set(-8, 7, 10);
    this.scene.add(this.fillLight);
    // Soft cool daylight wash on the wall behind the lamp (was a warm amber
    // pool) — reads as bright atrium light spilling in, not a lamp glow.
    this.wallGlowLight = new THREE.PointLight(0xf1ece0, lighting.wallGlow, 16, 2.0);
    this.wallGlowLight.position.set(6.0, 4.2, -3.3);
    this.scene.add(this.wallGlowLight);

    this.refs = buildDeskEnvironment(set, lighting.key);
    this.scene.add(this.refs.root);
    this.scene.updateMatrixWorld(true);

    // Environment-owned per-frame animations (the hallway silhouettes behind
    // the frosted wall). Each tick handles reduced-motion internally.
    for (const tick of this.refs.frameTicks) this.animator.add(tick);

    // TEXTURE PIPELINE: paint any shipped textures.json over the procedural
    // surfaces (404-tolerant), THEN in DEV apply IndexedDB overrides from the
    // Asset Studio so dev previews win over the committed manifest. Async
    // pop-in is fine; the scene renders procedurally until maps arrive.
    void loadTextureManifest(this.refs, this.scene).then(() => {
      if (import.meta.env.DEV) {
        void import('../../dev/textureStore')
          .then((m) => m.applyDevTextureOverrides(this.refs, this.scene))
          .catch(() => {});
      }
    });

    // Soft light spill from the CRT — off until the screen powers on. Round 24:
    // the screen is a cream Encarta-era multimedia UI now, so the cast is a warm
    // paper-white, not the old phosphor green.
    this.spill = new THREE.PointLight(0xf2ecd8, 0, 9, 1.8);
    this.spill.position.copy(this.refs.monitorGroup.localToWorld(new THREE.Vector3(0, 3.6, 2.2)));
    this.scene.add(this.spill);

    this.screen = new ScreenSurface();
    (this.refs.screenMesh.material as THREE.MeshBasicMaterial).map = this.screen.texture;

    // THEME (Round 24): push the layout theme (or defaults) into the CRT canvas,
    // the analyzer mini-screen, the themed scene materials, and the CSS vars.
    this.applyTheme(set.theme ?? {});
    // Capture the phone's home transform so resetDeskProps can bring it back
    // after a tuck (the group transform survives a phone.glb model swap).
    const phoneG = this.refs.editable.get('prop:phone');
    this.phoneHome = phoneG
      ? { pos: phoneG.position.clone(), rotY: phoneG.rotation.y }
      : null;

    // Precompute the per-style "label face → +z" quaternion (from WALL_ROT);
    // the billboard loop composes it with the camera quaternion.
    for (const style of Object.keys(WALL_ROT) as ItemStyle[]) {
      this.preQ[style] = new THREE.Quaternion().setFromEuler(new THREE.Euler(...WALL_ROT[style]));
    }

    this.buildItems(puzzle);

    addEventListener('resize', this.onResize);
    this.onResize();
    this.loop();
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    removeEventListener('resize', this.onResize);
    // Editor previews rebuild this renderer repeatedly. Dispose the actual
    // scene resources, not only the WebGLRenderer wrapper, or every rebuild
    // leaves geometries/materials/textures resident in GPU memory.
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return;
      if (object.geometry) geometries.add(object.geometry as THREE.BufferGeometry);
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of objectMaterials) {
        if (!material) continue;
        materials.add(material);
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) textures.add(value);
        }
      }
    });
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    for (const geometry of geometries) geometry.dispose();
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  /**
   * DEV ONLY — internals for the Layout-Mode editor (src/dev/layoutEditor.ts).
   * This is RENDERER-SPECIFIC on purpose: the editor is a dev tool that
   * imports the concrete ThreeSceneRenderer, not the SceneRendererAPI
   * interface, so it can reach the scene graph, camera, and DeskRefs
   * (editable/zoneBodies/gizmoGroup) directly. Never used in production.
   */
  devInternals(): {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    canvas: HTMLCanvasElement;
    refs: DeskRefs;
  } {
    return {
      scene: this.scene,
      camera: this.camera,
      canvas: this.renderer.domElement,
      refs: this.refs,
    };
  }

  /**
   * DEV ONLY — apply a partial lighting change live (used by the Layout-Mode
   * Lighting panel). Each key maps to one light intensity or the tone-mapping
   * exposure; omitted keys are left untouched.
   */
  setLighting(partial: Partial<LightingSettings>): void {
    if (partial.key !== undefined) this.refs.lampLight.intensity = partial.key;
    if (partial.hemisphere !== undefined) this.hemiLight.intensity = partial.hemisphere;
    if (partial.ambient !== undefined) this.ambientLight.intensity = partial.ambient;
    if (partial.fill !== undefined) this.fillLight.intensity = partial.fill;
    if (partial.wallGlow !== undefined) this.wallGlowLight.intensity = partial.wallGlow;
    if (partial.exposure !== undefined) this.renderer.toneMappingExposure = partial.exposure;
  }

  /**
   * THEME (Round 24) — apply a partial theme change everywhere it reads:
   * the CRT canvas, the analyzer mini-screen, the floor checker, the back
   * wall, the analyzer shell/stripe, the desk-skirt tint, the mouse shell,
   * and the placard CSS vars (--accent/--serif/--sans). Called at mount with
   * the layout theme and live from Layout Mode's Colors section (devSetTheme).
   */
  applyTheme(partial: Partial<ThemeSettings>): void {
    this.theme = { ...this.theme, ...partial };
    const t = this.theme;
    // Screen canvases (shared module palette; both repaint on their next frame).
    this.screen.setTheme(t);
    this.refs.analyzerScreen.setTheme(t);
    // Floor checkerboard (no-op if a texture drop-in replaced the checker).
    for (const m of this.refs.surfaces.get('floor') ?? []) applyFloorChecker(m, t.floorA, t.floorB);
    // Back wall (plain themed wall; on the dormant frost wall this just tints).
    for (const m of this.refs.surfaces.get('wall') ?? []) m.color.set(t.wallColor);
    // Analyzer shell (first mat is the shell; the deck keeps its own gray).
    const shellMats = this.refs.surfaces.get('analyzerShell') ?? [];
    if (shellMats[0]) shellMats[0].color.set(t.analyzerShell);
    for (const m of this.refs.surfaces.get('analyzerAccent') ?? []) m.color.set(t.analyzerAccent);
    // Desk-skirt tint: update the stored map tint AND the live color when the
    // shared wood map is already painted (textureDropIn reads __mapTint).
    for (const m of this.refs.surfaces.get('skirt') ?? []) {
      m.userData.__mapTint = new THREE.Color(t.skirtTint).getHex();
      if (m.map) m.color.set(t.skirtTint);
    }
    // Mouse shell — matched to the keyboard model (fine-tunable knob).
    for (const m of this.refs.surfaces.get('mouse') ?? []) m.color.set(t.mouseColor);
    // Placard CSS vars — the HUD/bubbles/overlays read the same theme voice.
    const root = document.documentElement.style;
    root.setProperty('--accent', t.screenAccent);
    root.setProperty('--serif', t.fontDisplay);
    root.setProperty('--sans', t.fontSans);
  }

  /** DEV ONLY — Layout-Mode Colors section live-apply (alias of applyTheme). */
  devSetTheme(partial: Partial<ThemeSettings>): void {
    this.applyTheme(partial);
  }

  /**
   * DEV ONLY — live-move/resize the CRT screen plane (Layout Mode "Screen fit").
   * Applies the rect in the monitor GROUP's local frame exactly as
   * fitScreenToModel does (the 7.3×5.5 plane scaled to w/h, placed at x/y/z), then
   * dispatches a resize so the camera 'screen' pose + menu safe-rect recompute
   * from the moved plane. The click hotspot reads the plane's world transform at
   * raycast time, so it tracks automatically.
   */
  devSetScreenFit(fit: {
    x: number;
    y: number;
    z: number;
    w: number;
    h: number;
    rx?: number;
    ry?: number;
    rz?: number;
  }): void {
    const PLANE_W = 7.3;
    const PLANE_H = 5.5;
    const s = this.refs.screenMesh;
    s.scale.set(fit.w / PLANE_W, fit.h / PLANE_H, 1);
    s.position.set(fit.x, fit.y, fit.z);
    s.rotation.set(fit.rx ?? 0, fit.ry ?? 0, fit.rz ?? 0);
    // Recompute the screen pose / safe-rect / panel targets against the new rect
    // (onResize reads the plane's world normal, so a rotated panel stays
    // straight-on for the menu overfill).
    dispatchEvent(new Event('resize'));
  }

  /**
   * DEV ONLY — live-set the frosted wall's roughness (Layout Mode "Frost blur").
   * Higher roughness = the hallway/video behind it reads more smeared.
   */
  devSetFrostBlur(roughness: number): void {
    const wallMats = this.refs.surfaces.get('wall');
    if (!wallMats) return;
    for (const m of wallMats) {
      m.roughness = roughness;
      m.needsUpdate = true;
    }
  }

  // ── DEV: seat-point editing (Layout Mode "Seat points") ───────────

  /** Ghost markers (semi-transparent slide/tube shapes) parented INTO each
   *  device group at the seat offset — so moving the device carries the ghost
   *  (the visual proof the seat is device-locked). Created lazily. */
  private seatGhosts = new Map<'microscope' | 'analyzer', THREE.Object3D>();

  private makeSeatGhost(device: 'microscope' | 'analyzer'): THREE.Object3D {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe8c86a,
      transparent: true,
      opacity: 0.45,
      depthTest: false,
    });
    // Slide-shaped (flat) for the microscope; tube-shaped for the analyzer.
    const mesh =
      device === 'microscope'
        ? new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 1.35), mat)
        : new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.1, 14), mat);
    mesh.renderOrder = 1002;
    return mesh;
  }

  /**
   * DEV ONLY — show/hide the seat ghost for a device. The ghost is a CHILD of
   * the device group at the seat's LOCAL offset, so any Layout-Mode drag of the
   * device visibly carries the seat marker with it.
   */
  devSeatGhost(device: 'microscope' | 'analyzer', on: boolean): void {
    let ghost = this.seatGhosts.get(device);
    if (!ghost && on) {
      ghost = this.makeSeatGhost(device);
      this.seatGhosts.set(device, ghost);
      this.seatGroup(device).add(ghost);
    }
    if (ghost) {
      ghost.visible = on;
      ghost.position.set(...this.seatLocal(device));
    }
  }

  /**
   * DEV ONLY — live-set a device's seat offset (device-local). Mutates the live
   * set (so placements read the new value), moves the ghost, and re-targets any
   * item currently seated on that device.
   */
  devSetSeatOffset(device: 'microscope' | 'analyzer', offset: SeatOffset): void {
    if (device === 'microscope') {
      this.set.microscope.seatOffset = [...offset];
    } else {
      if (this.set.analyzer) this.set.analyzer.seatOffset = [...offset];
    }
    const ghost = this.seatGhosts.get(device);
    if (ghost) ghost.position.set(...offset);
    // Re-seat a currently-placed item live.
    const seatedId = device === 'microscope' ? this.scopedId : this.analyzerId;
    if (seatedId) {
      const iv = this.items.get(seatedId);
      if (iv) {
        const seat = this.seatWorld(device);
        iv.pos.setTarget(seat.x, seat.y, seat.z);
      }
    }
  }

  /** DEV/test — the seat's CURRENT world position (follows the device). */
  debugSeatWorld(device: 'microscope' | 'analyzer'): { x: number; y: number; z: number } {
    const v = this.seatWorld(device);
    return { x: v.x, y: v.y, z: v.z };
  }

  // ── corkboard sticky scatter (Round 22) ───────────────────────────

  /** Min CENTER distance between scattered stickies: world size + padding. */
  private stickyMinDist(): number {
    return FACE_SIZES.sticky.w * this.itemScaleFor('sticky') + 0.15;
  }

  private corkZone(): ZoneDef | undefined {
    return this.set.zones.find((z) => z.id === 'corkboard');
  }

  /** The current scatter placements for the cork zone's items, in slot order. */
  private corkScatterPlacements(): { items: ItemVisual[]; placements: LocalPlacement[] } {
    const zone = this.corkZone();
    if (!zone) return { items: [], placements: [] };
    const items = [...this.items.values()]
      .filter((iv) => iv.zone.id === 'corkboard')
      .sort((a, b) => a.slotIndex - b.slotIndex);
    const placements = scatterStickies(
      this.puzzleId,
      items.map((iv) => iv.id),
      zone.scatterRegion ?? CORK_SCATTER_DEFAULT,
      zone.scale ?? 1,
      this.stickyMinDist(),
    );
    return { items, placements };
  }

  /** Zone-local placement → world pose (the buildItems anchor math). */
  private zoneLocalToWorld(
    zone: ZoneDef,
    p: LocalPlacement,
    ov?: { position?: [number, number, number]; rotation?: [number, number, number] },
  ): { pos: THREE.Vector3; rot: THREE.Euler } {
    const zScale = zone.scale ?? 1;
    const anchor = new THREE.Object3D();
    anchor.position.set(...zone.position);
    anchor.rotation.set(...zone.rotation);
    anchor.updateMatrixWorld(true);
    const child = new THREE.Object3D();
    child.position.set(p.position[0] * zScale, p.position[1] * zScale, p.position[2] * zScale);
    child.rotation.set(...p.rotation);
    if (ov?.position) child.position.add(new THREE.Vector3(...ov.position));
    if (ov?.rotation) {
      child.rotation.x += ov.rotation[0];
      child.rotation.y += ov.rotation[1];
      child.rotation.z += ov.rotation[2];
    }
    anchor.add(child);
    child.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    child.getWorldPosition(pos);
    child.getWorldQuaternion(quat);
    return { pos, rot: new THREE.Euler().setFromQuaternion(quat) };
  }

  /**
   * DEV ONLY — live-set the corkboard scatter region: mutates the live set,
   * moves the region outline, and re-scatters every override-less resting
   * sticky. `overriddenSlots` names the slots the EDITOR currently holds
   * explicit overrides for (the editor's workingLayout is the truth mid-
   * session, not this renderer's boot-time set) — those notes stay put.
   */
  devSetScatterRegion(region: ScatterRegion, overriddenSlots: number[] = []): void {
    const zone = this.corkZone();
    if (!zone) return;
    zone.scatterRegion = { ...region };
    this.positionScatterOutline();
    const skip = new Set(overriddenSlots);
    const { items, placements } = this.corkScatterPlacements();
    items.forEach((iv, i) => {
      if (skip.has(iv.slotIndex)) return; // explicit placement wins
      if (this.set.slotOverrides?.corkboard?.[iv.slotIndex]) return; // boot-time overrides too
      if (iv.state !== 'home') return;
      const w = this.zoneLocalToWorld(iv.zone, placements[i]);
      iv.homePos.copy(w.pos);
      iv.homeRot.copy(w.rot);
      iv.pos.snap(w.pos.x, w.pos.y, w.pos.z);
      iv.rot.snap(w.rot.x, w.rot.y, w.rot.z);
      iv.group.position.copy(w.pos);
      iv.group.rotation.copy(w.rot);
    });
  }

  /** The scatter-region outline (amber rect), parented INTO the board group. */
  private scatterOutline: THREE.LineLoop | null = null;

  /** DEV ONLY — show/hide the scatter-region outline on the corkboard. */
  devScatterOutline(on: boolean): void {
    if (!this.scatterOutline && on) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-0.5, -0.5, 0),
        new THREE.Vector3(0.5, -0.5, 0),
        new THREE.Vector3(0.5, 0.5, 0),
        new THREE.Vector3(-0.5, 0.5, 0),
      ]);
      const line = new THREE.LineLoop(
        geo,
        new THREE.LineBasicMaterial({ color: 0xe8c86a, transparent: true, opacity: 0.8, depthTest: false }),
      );
      line.renderOrder = 1001;
      line.raycast = () => {};
      // Parent into the board body group so it tracks board moves/scale.
      const body = this.refs.zoneBodies.get('zone:corkboard');
      (body ?? this.scene).add(line);
      this.scatterOutline = line;
      this.positionScatterOutline();
    }
    if (this.scatterOutline) this.scatterOutline.visible = on;
  }

  /** Size/place the unit-rect outline to the current region (board-local). */
  private positionScatterOutline(): void {
    if (!this.scatterOutline) return;
    const region = this.corkZone()?.scatterRegion ?? CORK_SCATTER_DEFAULT;
    this.scatterOutline.position.set(region.x, region.y, 0.06);
    this.scatterOutline.scale.set(region.w, region.h, 1);
  }

  /**
   * DEV ONLY — the delta (zone-local, SCALED units — the slotOverride frame)
   * from a cork slot's GRID base to its current SCATTER placement, plus the
   * rotation-z delta. Used to seed a newly-created corkboard slotOverride so
   * explicit placement takes over exactly where the scattered note sits.
   */
  devCorkScatterDelta(
    slotIndex: number,
  ): { position: [number, number, number]; rotation: [number, number, number] } | null {
    const zone = this.corkZone();
    if (!zone) return null;
    const { items, placements } = this.corkScatterPlacements();
    const i = items.findIndex((iv) => iv.slotIndex === slotIndex);
    if (i < 0) return null;
    const zScale = zone.scale ?? 1;
    const scatter = placements[i];
    const grid = arrange('grid', i, items.length);
    return {
      position: [
        (scatter.position[0] - grid.position[0]) * zScale,
        (scatter.position[1] - grid.position[1]) * zScale,
        (scatter.position[2] - grid.position[2]) * zScale,
      ],
      rotation: [0, 0, scatter.rotation[2] - grid.rotation[2]],
    };
  }

  // ── "Show all slots" ghost view (Round 22) ────────────────────────

  private ghostGroup: THREE.Group | null = null;

  /**
   * DEV ONLY — translucent ghost placeholders at EVERY possible clue position
   * across all zones at MAX capacity (corkboard via the scatter engine seeded
   * with the current puzzle, folder fanned open, rack/tubes/deskCards via
   * their arrangers, slotOverrides applied where they exist). Pure seeing
   * tool: non-interactive (raycast no-op), ~35% opacity, no textures.
   */
  devShowAllSlots(on: boolean): void {
    if (!on) {
      if (this.ghostGroup) {
        this.scene.remove(this.ghostGroup);
        this.ghostGroup.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.geometry.dispose();
            (o.material as THREE.Material).dispose();
          }
        });
        this.ghostGroup = null;
      }
      return;
    }
    if (this.ghostGroup) return; // already showing

    const g = new THREE.Group();
    const ghostMat = () =>
      new THREE.MeshBasicMaterial({
        color: 0xe8c86a,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    // Style-appropriate ghost geometry, in the item's LOCAL frame (the
    // placement rotation orients it exactly like a real clue's group).
    const ghostMesh = (style: ItemStyle): THREE.Mesh => {
      const f = FACE_SIZES[style];
      let geo: THREE.BufferGeometry;
      if (style === 'tube') geo = new THREE.CylinderGeometry(f.w / 2, f.w / 2, f.h, 12);
      else if (style === 'tile') geo = new THREE.BoxGeometry(f.w, f.h, 0.04);
      else geo = new THREE.PlaneGeometry(f.w, f.h);
      const m = new THREE.Mesh(geo, ghostMat());
      // Documents lie flat with their label up (their geometry is baked flat).
      if (style === 'document') m.rotation.x = -Math.PI / 2;
      m.raycast = () => {}; // never hit by ANY raycast (game or editor)
      m.renderOrder = 500;
      return m;
    };

    for (const zone of this.set.zones) {
      const cap = zone.capacity;
      // Corkboard ghosts: the scatter engine at FULL capacity — real item ids
      // first (so filled slots match the live notes), synthetic ids after.
      let corkGhostPlacements: LocalPlacement[] | null = null;
      if (zone.id === 'corkboard') {
        const realIds = [...this.items.values()]
          .filter((iv) => iv.zone.id === 'corkboard')
          .sort((a, b) => a.slotIndex - b.slotIndex)
          .map((iv) => iv.id);
        const ids = Array.from({ length: cap }, (_, i) => realIds[i] ?? `slot-${i}`);
        corkGhostPlacements = scatterStickies(
          this.puzzleId,
          ids,
          zone.scatterRegion ?? CORK_SCATTER_DEFAULT,
          zone.scale ?? 1,
          this.stickyMinDist(),
        );
      }
      for (let i = 0; i < cap; i++) {
        const ov = this.set.slotOverrides?.[zone.id]?.[i];
        const base =
          zone.arranger === 'fan'
            ? arrange('fan', i, cap) // fanned-open census, even when closed
            : corkGhostPlacements && !ov
              ? corkGhostPlacements[i]
              : arrange(zone.arranger, i, cap);
        const w = this.zoneLocalToWorld(zone, base, ov);
        const mesh = ghostMesh(zone.itemStyle);
        const s = this.itemScaleFor(zone.itemStyle);
        mesh.scale.multiplyScalar(s);
        // Compose the placement rotation with the mesh's own base rotation.
        const holder = new THREE.Group();
        holder.add(mesh);
        holder.position.copy(w.pos);
        holder.rotation.copy(w.rot);
        g.add(holder);
      }
    }
    this.ghostGroup = g;
    this.scene.add(g);
  }

  /** DEV/test — ghost census (count + world positions) for verification. */
  debugGhostCensus(): { count: number; positions: [number, number, number][] } {
    const positions: [number, number, number][] = [];
    if (this.ghostGroup) {
      for (const holder of this.ghostGroup.children) {
        positions.push([holder.position.x, holder.position.y, holder.position.z]);
      }
    }
    return { count: positions.length, positions };
  }

  /** DEV/test — world home positions of the cork stickies, in slot order. */
  debugCorkHomes(): [number, number, number][] {
    return [...this.items.values()]
      .filter((iv) => iv.zone.id === 'corkboard')
      .sort((a, b) => a.slotIndex - b.slotIndex)
      .map((iv) => [iv.homePos.x, iv.homePos.y, iv.homePos.z]);
  }

  /**
   * DEV ONLY — clue-item handles for Layout Mode. Each handle carries the
   * item's live group, its zone id, and its slot index so the editor can
   * raycast/select individual clues and move them. Never used in production.
   */
  devItemHandles(): {
    id: string;
    zoneId: string;
    slotIndex: number;
    group: THREE.Group;
  }[] {
    return [...this.items.values()].map((iv) => ({
      id: iv.id,
      zoneId: iv.zone.id,
      slotIndex: iv.slotIndex,
      group: iv.group,
    }));
  }

  /**
   * DEV ONLY — a zone gizmo/body moved by `delta` (world units): shift every
   * 'home' clue item of that zone by the same delta so items follow their
   * zone LIVE. Mutates homePos/openPos, snaps the springs, and moves the
   * group. Zone ROTATION still reflows only on reload (see the editor banner).
   */
  devMoveZoneItems(zoneId: string, delta: THREE.Vector3): void {
    for (const iv of this.items.values()) {
      if (iv.zone.id !== zoneId || iv.state !== 'home') continue;
      iv.homePos.add(delta);
      iv.openPos?.add(delta);
      iv.pos.snap(iv.pos.x.value + delta.x, iv.pos.y.value + delta.y, iv.pos.z.value + delta.z);
      iv.group.position.set(iv.pos.x.value, iv.pos.y.value, iv.pos.z.value);
    }
  }

  /** The uniform per-TYPE scale for a clue style (itemScales, default 1). */
  private itemScaleFor(style: ItemStyle): number {
    return this.set.itemScales?.[style] ?? ITEM_SCALES_DEFAULTS[style] ?? 1;
  }

  /**
   * DEV ONLY — set the uniform scale for a clue TYPE and live-apply it to every
   * item of that style (snap the base scale + group scale). Used by Layout
   * Mode's scroll-to-scale + "Item sizes" sliders. Mutates the live set so new
   * items and re-anchors read the new value too.
   */
  devSetItemScale(style: ItemStyle, scale: number): void {
    (this.set.itemScales ??= { ...ITEM_SCALES_DEFAULTS })[style] = scale;
    for (const iv of this.items.values()) {
      if (iv.style !== style) continue;
      iv.baseScale = scale;
      iv.group.scale.setScalar(Math.max(0.01, iv.baseScale * iv.scale.value));
    }
    // Staged/solved items pin to their DOM slot; refresh their cached targets
    // so the scale divisor stays correct.
    this.rebuildCamLocalTargets();
  }

  /**
   * DEV ONLY — recompute a single clue's home pose from a zone-local override
   * and live-apply it (snap springs + update homePos/openPos). `posOffset`
   * and `rotOffset` are the FULL zone-local offsets for this slot (not deltas).
   * Folder items get the same offset on both the closed and open placements.
   * (Per-slot SCALE is deprecated — item size is per-TYPE via devSetItemScale.)
   */
  devApplySlotOverride(
    zoneId: string,
    slotIndex: number,
    posOffset: [number, number, number],
    rotOffset: [number, number, number],
  ): void {
    const iv = [...this.items.values()].find((v) => v.zone.id === zoneId && v.slotIndex === slotIndex);
    if (!iv) return;
    const zone = this.set.zones.find((z) => z.id === zoneId);
    if (!zone) return;

    // Count items in this zone (arrangers need the total).
    const count = [...this.items.values()].filter((v) => v.zone.id === zoneId).length;
    // Match buildItems: arranger positions scale with the zone body scale.
    const zScale = zone.scale ?? 1;

    const anchor = new THREE.Object3D();
    anchor.position.set(...zone.position);
    anchor.rotation.set(...zone.rotation);
    anchor.updateMatrixWorld(true);

    const place = (p: { position: [number, number, number]; rotation: [number, number, number] }) => {
      const child = new THREE.Object3D();
      child.position.set(p.position[0] * zScale, p.position[1] * zScale, p.position[2] * zScale);
      child.rotation.set(...p.rotation);
      child.position.add(new THREE.Vector3(...posOffset));
      child.rotation.x += rotOffset[0];
      child.rotation.y += rotOffset[1];
      child.rotation.z += rotOffset[2];
      anchor.add(child);
      child.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      child.getWorldPosition(pos);
      child.getWorldQuaternion(quat);
      anchor.remove(child);
      return { pos, rot: new THREE.Euler().setFromQuaternion(quat) };
    };

    if (zone.arranger === 'fan') {
      const home = place(this.folderClosedPlacement(slotIndex));
      const open = place(arrange('fan', slotIndex, count));
      iv.homePos.copy(home.pos);
      iv.homeRot.copy(home.rot);
      iv.openPos?.copy(open.pos);
      iv.openRot?.copy(open.rot);
    } else {
      const home = place(arrange(zone.arranger, slotIndex, count));
      if (iv.style === 'card' || iv.style === 'document') home.pos.y += 0.04;
      iv.homePos.copy(home.pos);
      // Tray slides keep the pure-yaw euler form (see pureYawEuler/buildItems).
      iv.homeRot.copy(iv.style === 'tile' ? pureYawEuler(home.rot) : home.rot);
    }

    // Live-apply: snap to the current home variant so the move reads instantly.
    const useOpen = this.folderOpen && iv.zone.arranger === 'fan' && iv.openPos && iv.openRot;
    const pos = useOpen ? iv.openPos! : iv.homePos;
    const rot = useOpen ? iv.openRot! : iv.homeRot;
    iv.pos.snap(pos.x, pos.y, pos.z);
    iv.rot.snap(rot.x, rot.y, rot.z);
    iv.group.position.copy(pos);
    iv.group.rotation.copy(rot);
    iv.group.scale.setScalar(iv.baseScale);
  }

  private buildItems(puzzle: PuzzleCase): void {
    // The puzzle id seeds the corkboard scatter (deterministic per puzzle).
    this.puzzleId = puzzle.id;
    // Group items per zone so arrangers know each zone's count.
    const perZone = new Map<ZoneId, PuzzleItem[]>();
    for (const item of puzzle.items) {
      if (!perZone.has(item.zone)) perZone.set(item.zone, []);
      perZone.get(item.zone)!.push(item);
    }

    const anchor = new THREE.Object3D(); // scratch node for local→world math
    for (const zone of this.set.zones) {
      const zoneItems = perZone.get(zone.id) ?? [];
      anchor.position.set(...zone.position);
      anchor.rotation.set(...zone.rotation);
      anchor.updateMatrixWorld(true);

      // Per-item placement tweaks authored in Layout Mode (zone-local space).
      const zoneOverrides = this.set.slotOverrides?.[zone.id];
      // Zone body scale (default 1): arranger LOCAL positions scale WITH the
      // body so a bigger board/box/rack spreads its items across it (and the
      // slide-box row pitch stays matched to the box's scaled divider pitch).
      // Item SIZE is unaffected; slotOverrides stay UNSCALED absolute offsets.
      const zScale = zone.scale ?? 1;

      // Corkboard: seeded SCATTER placements (Round 22) — computed for the
      // whole zone up front so the non-overlap sampling sees every note.
      // Slots WITH a slotOverride keep the classic grid base (explicit
      // placement beats randomness — and matches devApplySlotOverride).
      const corkScatter =
        zone.id === 'corkboard'
          ? scatterStickies(
              this.puzzleId,
              zoneItems.map((it) => it.id),
              zone.scatterRegion ?? CORK_SCATTER_DEFAULT,
              zScale,
              this.stickyMinDist(),
            )
          : null;

      zoneItems.forEach((item, i) => {
        const built = buildClueObject(item, zone.itemStyle, i);
        built.group.traverse((o) => (o.userData.itemId = item.id));

        // A slotOverride offsets this slot's placement in ZONE-LOCAL space,
        // applied ON TOP of the arranger's placement (see sceneLayout.ts).
        const ov = zoneOverrides?.[i];
        const place = (p: { position: [number, number, number]; rotation: [number, number, number] }) => {
          const child = new THREE.Object3D();
          // Scale the arranger position by the zone scale BEFORE slotOverrides.
          child.position.set(p.position[0] * zScale, p.position[1] * zScale, p.position[2] * zScale);
          child.rotation.set(...p.rotation);
          if (ov?.position) child.position.add(new THREE.Vector3(...ov.position));
          if (ov?.rotation) {
            child.rotation.x += ov.rotation[0];
            child.rotation.y += ov.rotation[1];
            child.rotation.z += ov.rotation[2];
          }
          anchor.add(child);
          child.updateWorldMatrix(true, false);
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          child.getWorldPosition(pos);
          child.getWorldQuaternion(quat);
          anchor.remove(child);
          return { pos, rot: new THREE.Euler().setFromQuaternion(quat) };
        };

        let home: { pos: THREE.Vector3; rot: THREE.Euler };
        let open: { pos: THREE.Vector3; rot: THREE.Euler } | undefined;
        if (zone.arranger === 'fan') {
          // Folder docs: closed = tucked stack under the cover; open = fan.
          // The same slotOverride applies to BOTH placements (via `place`).
          home = place(this.folderClosedPlacement(i));
          open = place(arrange('fan', i, zoneItems.length));
        } else {
          // Corkboard scatter is the base placement UNLESS this slot carries
          // an override (overrides ride the stable grid base — see above).
          const base =
            corkScatter && !ov ? corkScatter[i] : arrange(zone.arranger, i, zoneItems.length);
          home = place(base);
          // Lift items that sit ON surfaces so they rest, not intersect.
          if (zone.itemStyle === 'card' || zone.itemStyle === 'document') home.pos.y += 0.04;
          // Tray slides: canonicalize to the pure-yaw euler form so the
          // Round-23b face-on turn (which edits yaw alone) can never flip
          // the slide's back to the player — see pureYawEuler.
          if (zone.itemStyle === 'tile') home.rot = pureYawEuler(home.rot);
        }
        // KNOWN ARTIFACT: because zScale multiplies the arranger's local y too,
        // a scaled slide box (row) or tube rack (tubes) floats its items
        // slightly in y (the slide/tube rest height scales with the body).
        // Positions must
        // scale for the horizontal spread to track the body, and the vertical
        // drift is small and acceptable — we do not special-case it out.

        // Base scale is per-TYPE (itemScales), so every item of a style renders
        // uniformly. Any legacy per-slot `ov.scale` is DEPRECATED and ignored.
        const baseScale = this.itemScaleFor(zone.itemStyle);

        // Tile slides: the clear-glass material, exposed by buildGlassSlide so
        // hover can spring it solid (Round 23b — see the frame loop).
        const glassMat = built.group.userData.tileGlassMat as
          | THREE.MeshPhysicalMaterial
          | undefined;

        const iv: ItemVisual = {
          id: item.id,
          item,
          style: zone.itemStyle,
          zone,
          slotIndex: i,
          group: built.group,
          glowMats: built.glowMaterials,
          homePos: home.pos,
          homeRot: home.rot,
          openPos: open?.pos,
          openRot: open?.rot,
          baseScale,
          pos: new Spring3(home.pos.x, home.pos.y, home.pos.z, SPRINGS.medium),
          rot: new Spring3(home.rot.x, home.rot.y, home.rot.z, SPRINGS.medium),
          scale: new Spring(1, SPRINGS.snappy),
          glow: new Spring(0, SPRINGS.snappy),
          state: 'home',
          glassMat,
          glassSolid: glassMat ? new Spring(0, SPRINGS.snappy) : undefined,
        };
        built.group.position.copy(home.pos);
        built.group.rotation.copy(home.rot);
        built.group.scale.setScalar(baseScale);
        // Folder docs are tucked inside the CLOSED folder at boot — hidden
        // until the folder is opened (see toggleFolder). The closed sprite
        // stands in for them visually.
        if (zone.arranger === 'fan') built.group.visible = false;
        this.scene.add(built.group);
        this.items.set(item.id, iv);
      });
    }
  }

  /** Closed-folder placement: a tight stack tucked at the folder's center. */
  private folderClosedPlacement(i: number): {
    position: [number, number, number];
    rotation: [number, number, number];
  } {
    return {
      position: [0.02 * (i % 2 ? 1 : -1), 0.09 + i * 0.02, -0.15 + i * 0.03],
      rotation: [0, (i % 2 ? 1 : -1) * 0.03, 0],
    };
  }

  // ── hit-testing ───────────────────────────────────────────────────

  private setPointer(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
  }

  itemAt(clientX: number, clientY: number): string | null {
    this.setPointer(clientX, clientY);
    const groups = [...this.items.values()]
      // 'staged' items are billboarded above their slots and clickable
      // (click sends them back); 'scoped'/'analyzed' items are clickable to
      // return them; 'solved' items are not. 'drag' excluded.
      .filter(
        (iv) =>
          iv.state === 'home' ||
          iv.state === 'scoped' ||
          iv.state === 'analyzed' ||
          iv.state === 'staged',
      )
      // Docs tucked inside the CLOSED folder are not pickable — otherwise
      // clicking the folder would grab a hidden document through the cover.
      .filter((iv) => !(iv.zone.arranger === 'fan' && !this.folderOpen && iv.state === 'home'))
      .map((iv) => iv.group);
    const hit = this.raycaster.intersectObjects(groups, true)[0];
    if (!hit) return null;
    let o: THREE.Object3D | null = hit.object;
    while (o) {
      if (typeof o.userData.itemId === 'string') return o.userData.itemId;
      o = o.parent;
    }
    return null;
  }

  hotspotAt(clientX: number, clientY: number): Hotspot | null {
    this.setPointer(clientX, clientY);
    const targets: THREE.Object3D[] = [
      this.refs.folderGroup,
      this.refs.monitorGroup,
      this.refs.microscopeGroup,
      this.refs.analyzerGroup,
    ];
    // Round 24 interactables: the mug (sip) and the phone (tuck; skipped once
    // it's gone). Their groups carry userData.hotspot from their builders.
    const mugG = this.refs.editable.get('prop:mug');
    if (mugG) targets.push(mugG);
    const phoneG = this.refs.editable.get('prop:phone');
    if (phoneG && !this.phoneTucked) targets.push(phoneG);
    const hit = this.raycaster.intersectObjects(targets, true)[0];
    if (!hit) return null;
    let o: THREE.Object3D | null = hit.object;
    while (o) {
      if (typeof o.userData.hotspot === 'string') return o.userData.hotspot as Hotspot;
      o = o.parent;
    }
    return null;
  }

  /**
   * Project an item's CURRENT world position to viewport CSS pixels and derive
   * its on-screen height (from FACE_SIZES × rendered scale, distance-correct).
   * Works for home/lifted/staged (camera-space) items — a defensive
   * updateMatrixWorld keeps a mid-frame call honest.
   */
  itemScreenAnchor(id: string): { x: number; y: number; hPx: number } | null {
    const iv = this.items.get(id);
    if (!iv) return null;
    this.camera.updateMatrixWorld();
    const world = new THREE.Vector3();
    iv.group.getWorldPosition(world);
    const proj = world.clone().project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = rect.left + ((proj.x + 1) / 2) * rect.width;
    const y = rect.top + ((1 - proj.y) / 2) * rect.height;
    // On-screen height: the item's world face-height at its distance, mapped
    // to pixels through the vertical FOV.
    const face = FACE_SIZES[iv.style];
    const worldH = face.h * Math.max(0.01, iv.baseScale * iv.scale.value);
    const dist = Math.max(0.01, this.camera.position.distanceTo(world));
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hPx = (worldH / (2 * dist * Math.tan(vFov / 2))) * rect.height;
    return { x, y, hPx };
  }

  // ── keep-out obstacles (monitor / microscope) ─────────────────────

  /** Rebuild the keep-out AABBs from the current world bounds of tall props. */
  private computeObstacles(): void {
    this.obstacles = [];
    const add = (g: THREE.Object3D, margin: number): void => {
      const box = new THREE.Box3().setFromObject(g);
      if (!isFinite(box.min.x) || !isFinite(box.max.x)) return; // empty group
      this.obstacles.push({
        minX: box.min.x - margin,
        maxX: box.max.x + margin,
        minZ: box.min.z - margin,
        maxZ: box.max.z + margin,
        topY: box.max.y,
      });
    };
    add(this.refs.monitorGroup, 0.4);
    add(this.refs.microscopeGroup, 0.25);
    add(this.refs.analyzerGroup, 0.25);
  }

  /**
   * Toggle camera-space "draw on top" for a staged/solved item's meshes: while
   * an item rides in the camera (attachToPanel), its short flight can visually
   * clip the monitor. depthTest off + a high renderOrder keeps it drawn over the
   * 3D scene (the DOM HUD sits above the canvas regardless). Restored to normal
   * depth the moment it returns to scene space (detachFromPanel).
   */
  private setCameraSpaceDraw(iv: ItemVisual, on: boolean): void {
    iv.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        (m as THREE.Material).depthTest = !on;
        (m as THREE.Material).depthWrite = !on;
      }
      o.renderOrder = on ? 900 : 0;
    });
  }

  // ── item motion ───────────────────────────────────────────────────

  liftItem(id: string): void {
    const iv = this.items.get(id);
    if (!iv || iv.state === 'solved') return;
    if (this.scopedId === id) this.clearScope();
    if (this.analyzerId === id) this.clearAnalyzer();
    // A slide/tube picked up straight from its rack/box (not from the staged
    // panel or the scope stage) rises vertically clear of the holder first.
    const fromHolder = iv.state === 'home' && (iv.style === 'tile' || iv.style === 'tube');
    this.computeObstacles(); // fresh keep-out AABBs for this carry
    iv.state = 'drag';
    iv.pendingDescent = false;
    iv.pendingAscent = false;
    iv.pendingWallApproach = false;
    iv.hoverPhase = undefined;
    this.detachFromPanel(iv); // back to scene space before world-space drag targets
    iv.pos.setConfig(SPRINGS.snappy);
    iv.rot.setTarget(...CARRY_ROT[iv.style]);
    iv.scale.setTarget(1.22);
    iv.glow.setTarget(0.4); // shadow bloom reads via the shadow map; glow sells the lift
    if (fromHolder) {
      iv.pendingAscent = true;
      iv.ascentStash = undefined;
      iv.pos.setTarget(iv.homePos.x, iv.homePos.y + ASCENT_CLEARANCE, iv.homePos.z);
    } else {
      iv.pos.setTarget(iv.pos.x.value, DRAG_HEIGHT, iv.pos.z.value);
    }
  }

  dragItemTo(id: string, clientX: number, clientY: number): void {
    const iv = this.items.get(id);
    if (!iv || iv.state !== 'drag') return;
    this.setPointer(clientX, clientY);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -DRAG_HEIGHT);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, hit)) return;
    hit.x = THREE.MathUtils.clamp(hit.x, -DESK_W / 2 + 1, DESK_W / 2 - 1);
    hit.z = THREE.MathUtils.clamp(hit.z, -DESK_D / 2 + 0.5, DESK_D / 2 + 0.6);
    // Depth clamp: a clue may never go FARTHER from the camera than its home z
    // (stickies start at the wall so they can only come forward; desk items can't
    // be shoved behind their holder toward the wall).
    hit.z = Math.max(hit.z, iv.homePos.z - 0.05);

    // Velocity tilt: the carried object banks against the direction of travel.
    const vx = hit.x - iv.pos.x.target;
    const vz = hit.z - iv.pos.z.target;
    const [bx, by, bz] = CARRY_ROT[iv.style];
    iv.rot.setTarget(
      bx + THREE.MathUtils.clamp(vz * 0.55, -0.28, 0.28),
      by,
      bz + THREE.MathUtils.clamp(-vx * 0.55, -0.28, 0.28),
    );
    // Mid-ascent: remember where the cursor wants the item, but keep the
    // position spring locked on the straight-up waypoint (the frame loop hands
    // over to normal targeting once the item clears the holder).
    if (iv.pendingAscent) {
      iv.ascentStash = { x: hit.x, z: hit.z };
      return;
    }
    // Keep-out routing (LATERAL, Round 19): if the cursor target lands inside a
    // tall prop's XZ footprint, push it OUT to the nearest footprint edge —
    // preferring +z (toward the player) — at the normal drag height, instead of
    // riding it up and over (which sent tubes/slides "sky high"). The spring
    // smooths the slide-around at the edge.
    const pushed = this.pushOutOfObstacles(hit.x, hit.z, iv);

    // Height cap: the y-target may never exceed the natural carry height + a
    // small margin. Carried clues now stay at DRAG_HEIGHT, but the cap is the
    // hard guarantee (and the pendingAscent waypoint respects it by construction).
    const ascent = iv.style === 'tile' || iv.style === 'tube' ? ASCENT_CLEARANCE : 0;
    const maxY = Math.max(DRAG_HEIGHT, iv.homePos.y + ascent) + MAX_CARRY_MARGIN;
    const y = Math.min(DRAG_HEIGHT, maxY);
    iv.pos.setTarget(pushed.x, y, pushed.z);
  }

  moveStickyHome(id: string, clientX: number, clientY: number): { u: number; v: number } | null {
    const iv = this.items.get(id);
    const zone = this.corkZone();
    if (!iv || !zone || iv.style !== 'sticky' || iv.state === 'solved') return null;

    const anchor = new THREE.Object3D();
    anchor.position.set(...zone.position);
    anchor.rotation.set(...zone.rotation);
    anchor.scale.setScalar(zone.scale ?? 1);
    anchor.updateMatrixWorld(true);
    const point = anchor.localToWorld(new THREE.Vector3(0, 0, 0));
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(anchor.matrixWorld);
    this.setPointer(clientX, clientY);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point), hit)) return null;
    const local = anchor.worldToLocal(hit.clone());
    const zoneScale = zone.scale ?? 1;
    const halfW = 3.4 - (FACE_SIZES.sticky.w * iv.baseScale) / (2 * zoneScale);
    const halfH = 2.2 - (FACE_SIZES.sticky.h * iv.baseScale) / (2 * zoneScale);
    // A release outside the cork face keeps its prior home rather than snapping
    // unexpectedly to the nearest edge.
    if (Math.abs(local.x) > 3.4 || Math.abs(local.y) > 2.2) return null;
    const u = THREE.MathUtils.clamp((local.x + halfW) / (2 * halfW), 0, 1);
    const v = THREE.MathUtils.clamp((local.y + halfH) / (2 * halfH), 0, 1);
    this.applyStickyHome(iv, u, v);
    return { u, v };
  }

  restoreStickyHomes(saved: Record<string, { u: number; v: number }>): void {
    for (const [id, p] of Object.entries(saved)) {
      const iv = this.items.get(id);
      if (iv?.style === 'sticky' && Number.isFinite(p.u) && Number.isFinite(p.v)) {
        this.applyStickyHome(iv, THREE.MathUtils.clamp(p.u, 0, 1), THREE.MathUtils.clamp(p.v, 0, 1));
      }
    }
  }

  private applyStickyHome(iv: ItemVisual, u: number, v: number): void {
    const zone = this.corkZone();
    if (!zone) return;
    const zoneScale = zone.scale ?? 1;
    const halfW = 3.4 - (FACE_SIZES.sticky.w * iv.baseScale) / (2 * zoneScale);
    const halfH = 2.2 - (FACE_SIZES.sticky.h * iv.baseScale) / (2 * zoneScale);
    const local = new THREE.Vector3(
      THREE.MathUtils.lerp(-halfW, halfW, u),
      THREE.MathUtils.lerp(-halfH, halfH, v),
      0,
    );
    const anchor = new THREE.Object3D();
    anchor.position.set(...zone.position);
    anchor.rotation.set(...zone.rotation);
    anchor.scale.setScalar(zone.scale ?? 1);
    anchor.updateMatrixWorld(true);
    const world = anchor.localToWorld(local);
    iv.homePos.copy(world);
    iv.state = 'home';
    iv.pendingAscent = iv.pendingDescent = iv.pendingWallApproach = false;
    iv.group.visible = true;
    iv.pos.snap(world.x, world.y, world.z);
    iv.rot.snap(iv.homeRot.x, iv.homeRot.y, iv.homeRot.z);
    iv.scale.setTarget(1);
    iv.glow.setTarget(0);
  }

  /**
   * If (x,z) lands inside any keep-out footprint (inflated by the carried item's
   * horizontal half-extent + a small margin), slide it OUT to the nearest edge,
   * preferring +z (toward the player) on near-ties. Returns the cleared point;
   * the item's half-extents are guaranteed to clear every AABB with margin.
   */
  private pushOutOfObstacles(x: number, z: number, iv: ItemVisual): { x: number; z: number } {
    const face = FACE_SIZES[iv.style];
    // Conservative horizontal half-extent of the carried clue (orientation-safe).
    const halfExt = 0.5 * Math.max(face.w, face.h) * iv.baseScale * iv.scale.value;
    const clear = 0.05; // extra gap beyond the item edge
    const pad = halfExt + clear;
    let ox = x;
    let oz = z;
    for (const o of this.obstacles) {
      const X0 = o.minX - pad;
      const X1 = o.maxX + pad;
      const Z0 = o.minZ - pad;
      const Z1 = o.maxZ + pad;
      if (ox <= X0 || ox >= X1 || oz <= Z0 || oz >= Z1) continue; // already clear
      const dPlusZ = Z1 - oz; // toward the player (preferred)
      const dMinusZ = oz - Z0;
      const dPlusX = X1 - ox;
      const dMinusX = ox - X0;
      const minOther = Math.min(dMinusZ, dPlusX, dMinusX);
      // Prefer +z unless another edge is meaningfully closer.
      if (dPlusZ <= minOther + 0.5) oz = Z1;
      else if (minOther === dMinusZ) oz = Z0;
      else if (minOther === dPlusX) ox = X1;
      else ox = X0;
    }
    return { x: ox, z: oz };
  }

  settleItem(id: string): void {
    const iv = this.items.get(id);
    if (!iv || iv.state === 'solved') return;
    if (this.scopedId === id) this.clearScope();
    if (this.analyzerId === id) this.clearAnalyzer();
    iv.state = 'home';
    iv.pendingAscent = false;
    iv.pendingWallApproach = false;
    iv.hoverPhase = undefined;
    this.detachFromPanel(iv); // leave camera space; resync to world before home targets
    // A folder doc returning home is tucked away (hidden) if the folder is
    // closed; otherwise it re-joins the open fan. Non-folder items always show.
    iv.group.visible = !(iv.zone.arranger === 'fan' && !this.folderOpen);
    iv.pos.setConfig(SPRINGS.medium);
    iv.rot.setConfig(SPRINGS.medium);
    iv.scale.setTarget(1);
    this.applyHomeTargets(iv);
    // Slide/tube return: the slide box and tube rack are walled/railed
    // holders, so lerping straight to the slot clips through them. Fly to a
    // waypoint 1.5 above the home slot first; the frame loop retargets to the
    // true home once the item arrives (pendingDescent), so it drops in
    // vertically without clipping the rails.
    if (iv.style === 'tile' || iv.style === 'tube') {
      iv.pendingDescent = true;
      iv.pos.setTarget(iv.homePos.x, iv.homePos.y + ASCENT_CLEARANCE, iv.homePos.z);
    } else if (iv.style === 'sticky') {
      // Corkboard return: approach from IN FRONT of the board first, then the
      // frame loop retargets to the true home with a damped final leg so the
      // overshoot can't push the sticky behind the cork plane.
      iv.pendingWallApproach = true;
      iv.pos.setTarget(iv.homePos.x, iv.homePos.y, iv.homePos.z + 0.6);
    }
  }

  pressItem(id: string): void {
    this.items.get(id)?.scale.impulse(-2.2);
  }

  /** Mark an item staged. The HUD owns the staged representation as an
   * opaque labeled slot, avoiding 3D/desk occlusion and billboard overhead. */
  stageToPanel(id: string): void {
    const iv = this.items.get(id);
    if (!iv || iv.state === 'solved') return;
    if (this.scopedId === id) this.clearScope();
    if (this.analyzerId === id) this.clearAnalyzer();
    iv.state = 'staged';
    iv.pendingDescent = false;
    iv.pendingAscent = false;
    iv.pendingWallApproach = false;
    iv.hoverPhase = undefined;
    this.detachFromPanel(iv);
    iv.group.visible = false;
    iv.glow.setTarget(0);
  }

  /** Mark items solved IN PLACE — no movement, just a brief reveal flash. */
  lockItems(itemIds: string[]): void {
    for (const id of itemIds) {
      const iv = this.items.get(id);
      if (!iv) continue;
      if (this.scopedId === id) this.clearScope();
      if (this.analyzerId === id) this.clearAnalyzer();
      iv.state = 'solved';
      iv.pendingDescent = false;
      iv.pendingAscent = false;
      iv.pendingWallApproach = false;
      iv.hoverPhase = undefined;
      iv.group.visible = false;
      iv.glow.snap(0.9); // reveal flash
      iv.glow.setTarget(0.12);
    }
  }

  setPanelAnchors(anchors: Map<string, PanelAnchor>): void {
    this.panelAnchors = anchors;
    // Anchor set changed → recompute the cached camera-local targets once.
    this.rebuildCamLocalTargets();
  }

  resetItems(): void {
    this.clearScope();
    this.clearAnalyzer();
    this.panelAnchors.clear();
    this.camLocalTargets.clear();
    if (this.folderOpen) this.toggleFolder(); // close the folder first
    for (const iv of this.items.values()) {
      iv.state = 'home';
      iv.pendingDescent = false;
      iv.pendingAscent = false;
      iv.pendingWallApproach = false;
      iv.hoverPhase = undefined;
      this.detachFromPanel(iv); // any camera-parented item returns to the scene
      iv.pos.setConfig(SPRINGS.medium);
      iv.rot.setConfig(SPRINGS.medium);
      iv.scale.setTarget(1);
      iv.glow.setTarget(0);
      this.applyHomeTargets(iv);
      // Folder docs stay tucked (hidden) with the folder closed; the closed
      // sprite stands in for them. Everything else is visible.
      iv.group.visible = !(iv.zone.arranger === 'fan');
    }
  }

  // ── small desk interactables (Round 24) ───────────────────────────

  sipMug(): 'sip' | 'burp' | 'empty' {
    if (this.mugSips >= 3) return 'empty';
    this.mugSips++;
    if (this.mugSips < 3) return 'sip';
    // Third sip: the mug visibly empties (named meshes; a mug.glb swap no-ops).
    const mug = this.refs.editable.get('prop:mug');
    const coffee = mug?.getObjectByName('mugCoffee');
    const stain = mug?.getObjectByName('mugStain');
    if (coffee) coffee.visible = false;
    if (stain) stain.visible = true;
    return 'burp';
  }

  tuckPhone(): boolean {
    if (this.phoneTucked) return false;
    const phone = this.refs.editable.get('prop:phone');
    if (!phone) return false;
    this.phoneTucked = true;
    if (prefersReducedMotion()) {
      phone.visible = false;
      return true;
    }
    // Slide toward the player's desk edge, tip over it, and drop out of sight.
    const start = phone.position.clone();
    const startRotY = phone.rotation.y;
    const endZ = DESK_D / 2 + 1.7;
    const endY = start.y - 2.4;
    this.animator.timed(0.55, (pr) => {
      const eased = 1 - Math.pow(1 - pr, 3); // slide eases out…
      phone.position.z = THREE.MathUtils.lerp(start.z, endZ, eased);
      phone.position.y = THREE.MathUtils.lerp(start.y, endY, pr * pr); // …the fall eases in
      phone.rotation.y = startRotY + pr * 0.6;
      phone.rotation.x = -pr * 0.9; // tips over the edge
      if (pr >= 1) phone.visible = false;
    });
    return true;
  }

  isPhoneTucked(): boolean {
    return this.phoneTucked;
  }

  resetDeskProps(): void {
    // Mug refills.
    this.mugSips = 0;
    const mug = this.refs.editable.get('prop:mug');
    const coffee = mug?.getObjectByName('mugCoffee');
    const stain = mug?.getObjectByName('mugStain');
    if (coffee) coffee.visible = true;
    if (stain) stain.visible = false;
    // Phone returns to its captured home.
    this.phoneTucked = false;
    const phone = this.refs.editable.get('prop:phone');
    if (phone && this.phoneHome) {
      phone.position.copy(this.phoneHome.pos);
      phone.rotation.set(0, this.phoneHome.rotY, 0);
      phone.visible = true;
    }
  }

  propScreenAnchor(id: string): { x: number; y: number; hPx: number } | null {
    const g = this.refs.editable.get(`prop:${id}`);
    if (!g || !g.visible) return null;
    this.camera.updateMatrixWorld();
    const box = new THREE.Box3().setFromObject(g);
    const world = box.getCenter(new THREE.Vector3());
    world.y = box.max.y; // anchor at the prop's top edge
    const proj = world.clone().project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = rect.left + ((proj.x + 1) / 2) * rect.width;
    const y = rect.top + ((1 - proj.y) / 2) * rect.height;
    const worldH = Math.max(0.05, box.max.y - box.min.y);
    const dist = Math.max(0.01, this.camera.position.distanceTo(world));
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hPx = (worldH / (2 * dist * Math.tan(vFov / 2))) * rect.height;
    return { x, y, hPx };
  }

  // ── seat points (Round 21: device-local offsets) ──────────────────

  /** The device group a seat belongs to. */
  private seatGroup(device: 'microscope' | 'analyzer'): THREE.Object3D {
    return device === 'microscope' ? this.refs.microscopeGroup : this.refs.analyzerGroup;
  }

  /** The seat offset in DEVICE-LOCAL space (layout data, else the code default). */
  private seatLocal(device: 'microscope' | 'analyzer'): SeatOffset {
    if (device === 'microscope') return this.set.microscope.seatOffset ?? MICROSCOPE_SEAT_DEFAULT;
    return this.set.analyzer?.seatOffset ?? ANALYZER_SEAT_DEFAULT;
  }

  /**
   * The seat's WORLD position, derived from the device group's CURRENT
   * transform — so a Layout-Mode move/rotate/scale (or a .glb swap, which keeps
   * the group transform) carries the seat with it. Computed at placement time.
   */
  private seatWorld(device: 'microscope' | 'analyzer'): THREE.Vector3 {
    const g = this.seatGroup(device);
    g.updateWorldMatrix(true, false);
    return g.localToWorld(new THREE.Vector3(...this.seatLocal(device)));
  }

  // ── the microscope ────────────────────────────────────────────────

  scopeItem(id: string): void {
    const iv = this.items.get(id);
    // 'drag' is allowed — scoping happens by DROPPING a slide onto the
    // microscope, so the item arrives here mid-drag.
    if (!iv || (iv.state !== 'home' && iv.state !== 'scoped' && iv.state !== 'drag')) return;
    if (this.scopedId && this.scopedId !== id) this.settleItem(this.scopedId);
    this.scopedId = id;
    iv.state = 'scoped';
    iv.pendingDescent = false;
    iv.pendingAscent = false;
    iv.pendingWallApproach = false;
    iv.hoverPhase = undefined;
    this.detachFromPanel(iv); // just in case it came from camera space
    iv.pos.setConfig(SPRINGS.medium);
    // Seat pose derived from the microscope's transform (device-local offset).
    const seat = this.seatWorld('microscope');
    iv.pos.setTarget(seat.x, seat.y, seat.z);
    const [rx, ry, rz] = FLAT_ROT[iv.style];
    // A scoped slide belongs flat on the mechanical stage. Snap the rotation
    // instead of springing from its upright carry pose, which left it visibly
    // vertical for much of the microscope handoff on slower machines.
    const deviceQ = this.refs.microscopeGroup.getWorldQuaternion(new THREE.Quaternion());
    const flatQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
    const worldRot = new THREE.Euler().setFromQuaternion(deviceQ.multiply(flatQ));
    iv.rot.snap(worldRot.x, worldRot.y, worldRot.z);
    iv.scale.setTarget(1);
    iv.glow.setTarget(0.18);
  }

  getScopedItem(): string | null {
    return this.scopedId;
  }

  /** Internal: the scoped slide left the stage — the feed goes idle. */
  private clearScope(): void {
    if (!this.scopedId) return;
    this.scopedId = null;
    this.screen.setScope(null);
  }

  setMicroscopeHighlight(on: boolean): void {
    this.scopeGlow.setTarget(on ? 0.35 : 0);
  }

  // ── the tube analyzer ─────────────────────────────────────────────

  analyzeItem(id: string, lines: string[]): void {
    const iv = this.items.get(id);
    // 'drag' allowed — analyzing happens by DROPPING a tube onto the device.
    if (!iv || (iv.state !== 'home' && iv.state !== 'analyzed' && iv.state !== 'drag')) return;
    // One tube at a time: settle the previous occupant home first.
    if (this.analyzerId && this.analyzerId !== id) this.settleItem(this.analyzerId);
    this.analyzerId = id;
    iv.state = 'analyzed';
    iv.pendingDescent = false;
    iv.pendingAscent = false;
    iv.pendingWallApproach = false;
    iv.hoverPhase = undefined;
    this.detachFromPanel(iv); // in case it came from camera space
    iv.group.visible = true;
    // Seat the tube UPRIGHT in the slot well (device-local seat offset,
    // resolved through the analyzer group's current transform).
    iv.pos.setConfig(SPRINGS.medium);
    const seat = this.seatWorld('analyzer');
    iv.pos.setTarget(seat.x, seat.y, seat.z);
    iv.rot.setTarget(0, 0, 0);
    iv.scale.setTarget(1);
    iv.glow.setTarget(0.18);
    // Start the 2.0s process.
    this.analyzerPhase = 'busy';
    this.analyzerTimer = 0;
    this.analyzerBlink = 0;
    this.analyzerLines = lines;
    this.refs.analyzerScreen.setState('busy');
  }

  getAnalyzedItem(): string | null {
    return this.analyzerId;
  }

  setAnalyzerHighlight(on: boolean): void {
    this.analyzerGlow.setTarget(on ? 0.3 : 0);
  }

  onAnalyzerDone(cb: (id: string) => void): void {
    this.onAnalyzerDoneCb = cb;
  }

  /** Internal: the seated tube left — reset the device to idle. */
  private clearAnalyzer(): void {
    if (!this.analyzerId && this.analyzerPhase === 'idle') return;
    this.analyzerId = null;
    this.analyzerPhase = 'idle';
    this.analyzerTimer = 0;
    this.analyzerLines = [];
    this.refs.analyzerScreen.setState('idle');
    // LED off.
    this.refs.analyzerLedMat.emissive.setHex(0x000000);
    this.refs.analyzerLedMat.emissiveIntensity = 0;
    this.refs.analyzerLedMat.color.setHex(0x223027);
  }

  /** Advance the analyzer LED + screen each frame (called from the loop). */
  private updateAnalyzer(dt: number): void {
    const led = this.refs.analyzerLedMat;
    if (this.analyzerPhase === 'busy') {
      this.analyzerTimer += dt;
      this.analyzerBlink += dt;
      // Blink amber (~4 Hz).
      const on = prefersReducedMotion() ? true : Math.sin(this.analyzerBlink * 25) > 0;
      led.color.setHex(0xffb040);
      led.emissive.setHex(0xffb040);
      led.emissiveIntensity = on ? 1.1 : 0.12;
      if (this.analyzerTimer >= ThreeSceneRenderer.ANALYZER_PROCESS_SEC) {
        this.finishAnalyze();
      }
    } else if (this.analyzerPhase === 'done') {
      // Solid green.
      led.color.setHex(0x37e07a);
      led.emissive.setHex(0x37e07a);
      led.emissiveIntensity = 1.0;
    }
    this.refs.analyzerScreen.update(dt, prefersReducedMotion());
    // Shell drop-highlight glow.
    this.analyzerGlow.update(dt);
    for (const m of this.refs.analyzerMats) m.emissiveIntensity = Math.max(0, this.analyzerGlow.value);
  }

  /** Complete the process: LED green, type out the readout, fire the callback. */
  private finishAnalyze(): void {
    if (this.analyzerPhase !== 'busy') return;
    this.analyzerPhase = 'done';
    this.refs.analyzerScreen.setState('done');
    this.refs.analyzerScreen.setLines(this.analyzerLines);
    const id = this.analyzerId;
    if (id) this.onAnalyzerDoneCb?.(id);
  }

  // ── hover / focus ─────────────────────────────────────────────────

  setHover(id: string | null): void {
    const prev = this.hoverId ? this.items.get(this.hoverId) : null;
    this.hoverId = id;
    if (prev) this.refreshIdleVisual(prev);
    const next = id ? this.items.get(id) : null;
    if (next) this.refreshIdleVisual(next);
  }

  setFocus(id: string | null): void {
    const prev = this.focusId ? this.items.get(this.focusId) : null;
    this.focusId = id;
    if (prev) this.refreshIdleVisual(prev);
    const next = id ? this.items.get(id) : null;
    if (next) this.refreshIdleVisual(next);
  }

  /** Re-derive glow/scale/home-lift for an item that is not being dragged. */
  private refreshIdleVisual(iv: ItemVisual): void {
    if (iv.state !== 'home' && iv.state !== 'scoped') return;
    const hovered = this.hoverId === iv.id;
    const focused = this.focusId === iv.id;
    iv.glow.setTarget(focused ? 0.5 : hovered ? 0.28 : iv.state === 'scoped' ? 0.18 : 0);
    if (iv.state === 'home') {
      iv.scale.setTarget(hovered || focused ? 1.07 : 1);
      this.applyHomeTargets(iv);
    }
  }

  /** Home pose = zone placement (+ fan variant) + hover lift along the surface normal. */
  private applyHomeTargets(iv: ItemVisual): void {
    const useOpen = this.folderOpen && iv.zone.arranger === 'fan' && iv.openPos && iv.openRot;
    const pos = useOpen ? iv.openPos! : iv.homePos;
    const rot = useOpen ? iv.openRot! : iv.homeRot;
    const lifted = (this.hoverId === iv.id || this.focusId === iv.id) && iv.state === 'home';
    // Wall items lift toward the camera; slides and tubes float UP out of
    // their holders (the "you're selecting this one" cue); desk items lift up
    // a bit.
    const onWall = iv.style === 'sticky';

    // Tray slides get the Round-23b RISE→FACE choreography (and its reverse) —
    // the packed comb means a slide may NEVER rotate at rest height, so the
    // face-on turn is deferred to the frame loop's clearance gate.
    if (iv.style === 'tile') {
      if (lifted) {
        // Rise straight up, still edge-on. The frame loop flips the phase to
        // 'faced' (and turns the slide toward the camera) once its bottom edge
        // clears the neighbors' tops. Re-hovering a returning slide restarts
        // the rise; an already-faced slide keeps its face-on target.
        if (iv.hoverPhase !== 'faced') iv.hoverPhase = 'rising';
        iv.pos.setTarget(pos.x, pos.y + SLIDE_HOVER_LIFT, pos.z);
        if (iv.hoverPhase === 'faced') {
          const yaw = Math.atan2(this.camera.position.x - pos.x, this.camera.position.z - pos.z);
          iv.rot.setTarget(rot.x, yaw, rot.z);
        } else {
          iv.rot.setTarget(rot.x, rot.y, rot.z);
        }
      } else if (iv.hoverPhase) {
        // Unhover mid-choreography: turn back edge-on while STILL up top; the
        // frame loop drops it into the groove once the yaw is near-home again.
        iv.hoverPhase = 'returning';
        iv.pos.setTarget(pos.x, pos.y + SLIDE_HOVER_LIFT, pos.z);
        iv.rot.setTarget(rot.x, rot.y, rot.z);
      } else {
        // At rest (or a non-hover retarget, e.g. settle/zone-move): plain home.
        iv.pos.setTarget(pos.x, pos.y, pos.z);
        iv.rot.setTarget(rot.x, rot.y, rot.z);
      }
      return;
    }

    const lift = lifted ? (iv.style === 'tube' ? TUBE_HOVER_LIFT : HOVER_LIFT) : 0;
    iv.pos.setTarget(pos.x, pos.y + (onWall ? 0 : lift), pos.z + (onWall ? lift : 0));
    // Rotation target is always the home rotation — no hover "straighten".
    // (Straightening mangled the folder docs' equivalent-euler fan rotations
    // into a visible flip; hover is lift + glow + scale only for these styles.)
    iv.rot.setTarget(rot.x, rot.y, rot.z);
  }

  // ── folder (click-to-toggle) ──────────────────────────────────────

  toggleFolder(): boolean {
    this.folderOpen = !this.folderOpen;
    // Instant paper-flip: swap the two flat sprites, no tween.
    this.refs.folderClosedMesh.visible = !this.folderOpen;
    this.refs.folderOpenMesh.visible = this.folderOpen;

    for (const iv of this.items.values()) {
      // Only docs still resting in the folder react; staged/scoped/solved/
      // dragged docs are untouched.
      if (iv.zone.arranger !== 'fan' || iv.state !== 'home') continue;
      if (this.folderOpen) {
        // Slide out of the folder: reveal, snap to the tucked closed-stack
        // pose, then target the open fan so they visibly fan out.
        iv.group.visible = true;
        iv.pos.snap(iv.homePos.x, iv.homePos.y, iv.homePos.z);
        iv.rot.snap(iv.homeRot.x, iv.homeRot.y, iv.homeRot.z);
        iv.pos.setConfig(SPRINGS.medium);
        iv.rot.setConfig(SPRINGS.medium);
        this.applyHomeTargets(iv);
      } else {
        // Tucked away — hide immediately (the closed sprite covers them).
        iv.group.visible = false;
      }
    }
    return this.folderOpen;
  }

  // ── screen ────────────────────────────────────────────────────────

  setScreenLines(lines: string[]): void {
    this.screen.setLines(lines);
  }

  setScreenScope(info: ScopeInfo | null): void {
    this.screen.setScope(info);
  }

  powerOnScreen(): void {
    this.screen.powerOn();
    this.spill.intensity = 3.2; // the CRT starts lighting the desk
  }

  // ── camera-parented panel items ───────────────────────────────────

  /** Snap the pos/rot springs to the group's CURRENT local transform (no jump). */
  private resyncSpringsToGroup(iv: ItemVisual): void {
    const g = iv.group;
    iv.pos.snap(g.position.x, g.position.y, g.position.z);
    iv.rot.snap(g.rotation.x, g.rotation.y, g.rotation.z);
  }

  /**
   * Point a camera-parented item's springs at its CONSTANT camera-local
   * target (recomputed only when the anchor/canvas cache refreshes). Rotation
   * target is the style's preQ euler exactly: in camera space the camera has
   * identity local rotation, so preQ alone turns the label toward the viewer.
   */
  private applyPanelTarget(iv: ItemVisual): void {
    const t = this.camLocalTargets.get(iv.id);
    if (!t) return;
    iv.pos.setTarget(t.pos.x, t.pos.y, t.pos.z);
    iv.scale.setTarget(t.scale);
    const e = new THREE.Euler().setFromQuaternion(this.preQ[iv.style]);
    iv.rot.setTarget(e.x, e.y, e.z);
  }

  /**
   * Recompute the cached camera-local target for every staged/solved item
   * from its DOM anchor. Called when the anchor map changes (setPanelAnchors)
   * or the canvas resizes — NOT per frame. Keeps the existing anchor math
   * (slot center x, yBottom, item-height cap) but converts straight to a
   * camera-local point instead of ray-casting into world space each frame.
   */
  private rebuildCamLocalTargets(): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const canvasW = this.renderer.domElement.clientWidth || rect.width || 1;
    const canvasH = this.renderer.domElement.clientHeight || rect.height || 1;
    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const halfH = PANEL_DEPTH * Math.tan(vFovRad / 2);
    const aspect = this.camera.aspect;

    this.camLocalTargets.clear();
    for (const iv of this.items.values()) {
      const anchor = this.panelAnchors.get(iv.id);
      if (!anchor) continue;
      const face = FACE_SIZES[iv.style];

      // On-screen size, capped so tall documents don't loom over the panel.
      let wPx = anchor.wPx;
      let hPx = wPx * (face.h / face.w);
      if (hPx > PANEL_MAX_HPX) {
        hPx = PANEL_MAX_HPX;
        wPx = hPx * (face.w / face.h);
      }

      // Screen point (CSS px, canvas-relative): slot center x, and a y that
      // leaves the item's bottom edge 8px INTO its slot.
      const cx = anchor.x - rect.left;
      const cy = anchor.yBottom - rect.top - hPx / 2 + 8;

      // Canvas px → NDC → camera-local point on the PANEL_DEPTH plane.
      const ndcX = (cx / canvasW) * 2 - 1;
      const ndcY = -((cy / canvasH) * 2 - 1);
      const localX = ndcX * halfH * aspect;
      const localY = ndcY * halfH;
      const localZ = -PANEL_DEPTH;

      // World width that wPx maps to at PANEL_DEPTH, converted to a scale
      // multiplier over baseScale (rendered = baseScale * value).
      const worldW = (wPx / canvasW) * 2 * halfH * aspect;
      const scale = worldW / face.w / iv.baseScale;

      this.camLocalTargets.set(iv.id, { pos: new THREE.Vector3(localX, localY, localZ), scale });
    }

    // Re-point every camera-parented item at its refreshed target.
    for (const iv of this.items.values()) {
      if (iv.inCameraSpace) this.applyPanelTarget(iv);
    }
  }

  /**
   * Reparent a camera-space item BACK into the scene (scene.attach preserves
   * world transform), clear the flag, and resync springs to the new frame.
   * The caller then sets the usual world-space targets.
   */
  private detachFromPanel(iv: ItemVisual): void {
    if (!iv.inCameraSpace) return;
    this.setCameraSpaceDraw(iv, false); // restore normal depth before scene space
    this.scene.attach(iv.group); // preserves world transform
    iv.inCameraSpace = false;
    this.resyncSpringsToGroup(iv);
  }

  // ── frame loop ────────────────────────────────────────────────────

  private loop = (now = 0): void => {
    this.rafId = requestAnimationFrame(this.loop);
    if (this.lastFrameMs && now - this.lastFrameMs < this.frameIntervalMs) return;
    this.lastFrameMs = now;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;

    this.animator.update(dt, t);

    // Staged/solved items are parented into the camera with CONSTANT
    // camera-local targets (see attachToPanel / rebuildCamLocalTargets), so
    // they need no per-frame billboard update — the springs converge once and
    // the item rides rigidly with the camera. Only the spring integration
    // below runs for them.
    for (const iv of this.items.values()) {
      // Slide return: once the item nears its above-slot waypoint, retarget
      // to the true home so it descends straight down into the box (never
      // lerping diagonally through the slide-box walls).
      if (iv.pendingDescent) {
        const dx = iv.pos.x.value - iv.pos.x.target;
        const dy = iv.pos.y.value - iv.pos.y.target;
        const dz = iv.pos.z.value - iv.pos.z.target;
        if (Math.hypot(dx, dy, dz) < 0.3) {
          iv.pendingDescent = false;
          iv.pos.setTarget(iv.homePos.x, iv.homePos.y, iv.homePos.z);
        }
      }
      // Grab clearance: once the lifted slide/tube nears its straight-up
      // waypoint, hand over to normal cursor targeting (mirror of descent).
      if (iv.pendingAscent) {
        const dx = iv.pos.x.value - iv.pos.x.target;
        const dy = iv.pos.y.value - iv.pos.y.target;
        const dz = iv.pos.z.value - iv.pos.z.target;
        if (Math.hypot(dx, dy, dz) < 0.35) {
          iv.pendingAscent = false;
          const tx = iv.ascentStash?.x ?? iv.pos.x.target;
          const tz = iv.ascentStash?.z ?? iv.pos.z.target;
          iv.ascentStash = undefined;
          iv.pos.setTarget(tx, DRAG_HEIGHT, tz);
        }
      }
      // Slide hover choreography (Round 23b): the face-on turn happens ONLY
      // above the comb. 'rising' → 'faced' once the slide's bottom edge clears
      // its neighbors' top edge (+ margin); 'returning' drops into the groove
      // only once the yaw is back near edge-on. Both gates run on live spring
      // VALUES, so the slide can never rotate while still between its packed
      // neighbors (mirror of the pendingAscent/Descent waypoint pattern).
      // (pendingDescent/Ascent guard: a slide still flying its return/grab
      // waypoint may be hovered mid-flight — never face-turn during those.)
      if (
        iv.style === 'tile' &&
        iv.hoverPhase &&
        iv.state === 'home' &&
        !iv.pendingDescent &&
        !iv.pendingAscent
      ) {
        const halfH = (FACE_SIZES.tile.h / 2) * iv.baseScale;
        if (iv.hoverPhase === 'rising') {
          const bottom = iv.pos.y.value - halfH * iv.scale.value;
          const neighborTop = iv.homePos.y + halfH; // resting neighbors, scale 1
          const liftedY = iv.homePos.y + SLIDE_HOVER_LIFT;
          if (iv.pos.y.target < liftedY - 1e-6) {
            // Still hovered but the position target was pulled back down (a
            // return-descent handover while the cursor sat on the slide):
            // rise again FIRST — facing may only ever happen while the target
            // is the lifted hover pose, never on the way down into the comb.
            iv.pos.setTarget(iv.homePos.x, liftedY, iv.homePos.z);
          } else if (bottom > neighborTop + SLIDE_TURN_MARGIN) {
            iv.hoverPhase = 'faced';
            const yaw = Math.atan2(
              this.camera.position.x - iv.pos.x.target,
              this.camera.position.z - iv.pos.z.target,
            );
            iv.rot.setTarget(iv.rot.x.target, yaw, iv.rot.z.target);
          }
        } else if (iv.hoverPhase === 'returning') {
          if (Math.abs(iv.rot.y.value - iv.homeRot.y) < SLIDE_RETURN_YAW_EPS) {
            iv.hoverPhase = undefined;
            iv.pos.setTarget(iv.homePos.x, iv.homePos.y, iv.homePos.z);
          }
        }
      }
      // Corkboard return: once the sticky reaches its in-front waypoint, damp
      // the position velocity and retarget the true home so the short final
      // leg cannot overshoot the item behind the cork plane.
      if (iv.pendingWallApproach) {
        const dx = iv.pos.x.value - iv.pos.x.target;
        const dy = iv.pos.y.value - iv.pos.y.target;
        const dz = iv.pos.z.value - iv.pos.z.target;
        if (Math.hypot(dx, dy, dz) < 0.3) {
          iv.pendingWallApproach = false;
          iv.pos.x.velocity *= 0.4;
          iv.pos.y.velocity *= 0.4;
          iv.pos.z.velocity *= 0.4;
          iv.pos.setTarget(iv.homePos.x, iv.homePos.y, iv.homePos.z);
        }
      }
      iv.pos.update(dt);
      iv.rot.update(dt);
      iv.scale.update(dt);
      iv.glow.update(dt);
      // Tile glass readability (Round 23b): while a resting slide is hovered/
      // focused it faces the viewer, and a face-on transmissive plate ghosts
      // out — so spring the glass toward SOLID (transmission→0, roughness up).
      // Target re-derived every frame from hover/focus + state, so any exit
      // (drag, scope, stage, settle, unhover) restores full transmission
      // automatically. setTarget is idempotent; only tiles carry the spring.
      if (iv.glassSolid && iv.glassMat) {
        const wantSolid =
          (this.hoverId === iv.id || this.focusId === iv.id) && iv.state === 'home' ? 1 : 0;
        iv.glassSolid.setTarget(wantSolid);
        iv.glassSolid.update(dt);
        const v = THREE.MathUtils.clamp(iv.glassSolid.value, 0, 1);
        iv.glassMat.transmission = 1 - v;
        iv.glassMat.roughness = 0.06 + (SLIDE_HOVER_SOLID_ROUGHNESS - 0.06) * v;
      }
      // Hard guarantee: a resting wall sticky's face never passes behind the
      // cork plane (its home z). Belt-and-braces over the approach waypoint.
      if (iv.style === 'sticky' && iv.state === 'home' && !iv.inCameraSpace) {
        const minZ = iv.homePos.z - 0.001;
        if (iv.pos.z.value < minZ) {
          iv.pos.z.value = minZ;
          if (iv.pos.z.velocity < 0) iv.pos.z.velocity = 0;
        }
      }
      iv.group.position.set(iv.pos.x.value, iv.pos.y.value, iv.pos.z.value);
      iv.group.rotation.set(iv.rot.x.value, iv.rot.y.value, iv.rot.z.value);
      iv.group.scale.setScalar(Math.max(0.01, iv.baseScale * iv.scale.value));
      for (const m of iv.glowMats) m.emissiveIntensity = Math.max(0, iv.glow.value);
    }

    // Microscope drop highlight.
    this.scopeGlow.update(dt);
    for (const m of this.refs.microscopeMats) m.emissiveIntensity = Math.max(0, this.scopeGlow.value);

    // Tube analyzer state machine (process timer, LED, mini screen, glow).
    this.updateAnalyzer(dt);

    // Camera: eased pose transition, held screen pose, or the static desk pose.
    if (this.camTween) {
      const tw = this.camTween;
      tw.t = Math.min(1, tw.t + dt / tw.dur);
      const k = easeInOut(tw.t);
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, k);
      this.camLookCurrent.lerpVectors(tw.fromLook, tw.toLook, k);
      this.camera.lookAt(this.camLookCurrent);
      const elapsed = tw.t * tw.dur;
      if (!tw.staticFired && elapsed >= tw.staticStart) {
        tw.staticFired = true;
        this.beginStaticBurst(tw.staticDur, tw.pendingMode, elapsed);
      }
      if (tw.staticFired && !tw.staticEnded && elapsed >= tw.staticStart + tw.staticDur) {
        this.endStaticBurst(elapsed);
      }
      if (tw.t >= 1) this.finishTween();
    } else if (this.poseMode === 'screen') {
      this.camera.position.copy(this.camScreenPos);
      this.camLookCurrent.copy(this.camScreenLook);
      this.camera.lookAt(this.camLookCurrent);
    } else if (this.poseMode === 'eyepiece') {
      // Held at the microscope's eyepiece (under the eyepiece-view overlay).
      this.camera.position.copy(this.camEyePos);
      this.camLookCurrent.copy(this.camEyeLook);
      this.camera.lookAt(this.camLookCurrent);
    } else {
      // Static desk pose — mouse-follow parallax was removed (Round 18).
      this.camera.position.copy(this.camBase);
      this.camLookCurrent.copy(this.camLook);
      this.camera.lookAt(this.camLookCurrent);
    }

    this.screen.update(dt, t);

    // Boot loading screen: once the eased bar has run out (which only happens
    // after real progress hits 1), fire the one-shot done callback (→ flip to
    // the menu). Cleared before firing so it can't re-enter.
    if (this.loadingActive && this.screen.isLoadingDone()) {
      this.loadingActive = false;
      const cb = this.onLoadingDone;
      this.onLoadingDone = null;
      cb?.();
    }

    this.renderer.render(this.scene, this.camera);
  };

  // ── resize / camera framing (resolution & aspect robust) ─────────

  private onResize = (): void => {
    if (!this.container) return;
    const w = this.container.clientWidth || innerWidth;
    const h = this.container.clientHeight || innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;

    // Fit the whole set: half-extents of the interesting volume around
    // the look target. No pixel positions anywhere — any aspect works.
    const halfW = 10.4;
    const halfH = 4.5;
    const vFov = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const hFov = Math.atan(Math.tan(vFov) * this.camera.aspect);
    const dist = Math.max(halfW / Math.tan(hFov), halfH / Math.tan(vFov)) * 1.02;
    // Shallow elevation (~15°) to match the reference's eye-level framing.
    const dir = new THREE.Vector3(0, 0.26, 1).normalize();
    this.camBase.copy(this.camLook).addScaledVector(dir, dist);
    this.camera.updateProjectionMatrix();

    // ── Round 10: the 'screen' pose — dead in front of the CRT, at the
    // distance where the screen plane overfills the viewport (no bezel). Both
    // width and height constraints are honored (min → overfill), accounting for
    // the monitor's world transform (rotation + scale).
    this.scene.updateMatrixWorld(true);
    const sm = this.refs.screenMesh;
    const center = sm.getWorldPosition(new THREE.Vector3());
    const q = sm.getWorldQuaternion(new THREE.Quaternion());
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
    const scaleV = sm.getWorldScale(new THREE.Vector3());
    const planeW = 7.3 * scaleV.x;
    const planeH = 5.5 * scaleV.y;
    const vHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const hHalf = vHalf * this.camera.aspect;
    // Distance at which each constraint exactly fits; min → the plane overfills.
    const distV = planeH / 2 / vHalf;
    const distH = planeW / 2 / hHalf;
    this.camScreenDist = Math.min(distV, distH) * 0.97; // 3% closer = slight overfill
    if (normal.dot(this.camBase.clone().sub(center)) < 0) normal.negate();
    this.camScreenPos.copy(center).addScaledVector(normal, this.camScreenDist);
    this.camScreenLook.copy(center);

    // ── Round 11: the CRT is overfilled by the screen pose, so only a CENTERED
    // crop of the 768×576 canvas is visible. Derive that visible sub-rect from
    // the viewport's world extent at the screen distance vs. the screen quad's
    // world size, then inset it by a margin — the menu lays out INSIDE this so
    // nothing is cropped on any window aspect.
    const viewW = 2 * this.camScreenDist * hHalf; // viewport world width at the screen
    const viewH = 2 * this.camScreenDist * vHalf; // viewport world height
    const fw = Math.min(1, viewW / planeW); // visible fraction of the screen width
    const fh = Math.min(1, viewH / planeH); // visible fraction of the height
    const rectW = fw * 768;
    const rectH = fh * 576;
    const margin = 24;
    const sx0 = (768 - rectW) / 2 + margin;
    const sy0 = (576 - rectH) / 2 + margin;
    this.menuSafeRectPx = { x0: sx0, y0: sy0, x1: 768 - sx0, y1: 576 - sy0 };
    this.screen.setMenuSafeRect(this.menuSafeRectPx);

    // Place the camera for whichever pose is current (unless mid-transition).
    if (!this.camTween) this.applyPoseImmediate(this.poseMode);

    // Canvas size / aspect / fov feed the camera-local panel targets; refresh
    // the cache so staged/solved items re-anchor after a resize.
    this.rebuildCamLocalTargets();
  };

  // ── Round 10: camera pose control + zoom transitions ────────────────

  private applyPoseImmediate(pose: CameraPose): void {
    if (pose === 'screen') {
      this.camera.position.copy(this.camScreenPos);
      this.camLookCurrent.copy(this.camScreenLook);
    } else if (pose === 'eyepiece') {
      this.camera.position.copy(this.camEyePos);
      this.camLookCurrent.copy(this.camEyeLook);
    } else {
      this.camera.position.copy(this.camBase);
      this.camLookCurrent.copy(this.camLook);
    }
    this.camera.lookAt(this.camLookCurrent);
  }

  /**
   * Randomized transition parameters — every zoom feels slightly different.
   * The static burst window is CLAMPED to always fit inside the transition
   * (burst end ≤ dur − epsilon), so the screen-content swap it hides is always
   * uncovered by the time the tween finishes.
   */
  private makeTransitionParams(): { dur: number; staticStart: number; staticDur: number } {
    const dur = 0.9 + Math.random() * 0.4; // 0.9 .. 1.3 s
    const eps = 0.06;
    let staticDur = 0.2 + Math.random() * 0.35; // 0.2 .. 0.55 s
    staticDur = Math.min(staticDur, dur - 2 * eps);
    let staticStart = (0.2 + Math.random() * 0.35) * dur; // seconds into the tween
    // Keep the whole burst inside [eps, dur − eps].
    staticStart = Math.min(staticStart, dur - eps - staticDur);
    staticStart = Math.max(eps, staticStart);
    return { dur, staticStart, staticDur };
  }

  /** Wire the audio side of the static burst (audio.playStatic) — see main.ts. */
  onStaticBurst(cb: (durationSec: number) => void): void {
    this.staticAudioHook = cb;
  }

  /**
   * The ONE atomic burst-start beat: enable the static VISUAL and fire the
   * static AUDIO in the same synchronous call, then swap the screen MODE while
   * static covers it (so uncovering always reveals the NEW mode). Nothing here
   * is scheduled — it all happens on this call stack.
   */
  private beginStaticBurst(durationSec: number, pendingMode: ScreenMode | undefined, atT: number): void {
    this.lastBurstAudioSync = false;
    this.screen.setStaticBurst(true);
    this.transitionLog.push({ t: atT, event: 'staticOn' });
    this.staticAudioHook?.(durationSec); // audio.playStatic(dur), same call stack
    if (pendingMode !== undefined) {
      this.screen.setMode(pendingMode); // swap strictly UNDER static cover
      this.transitionLog.push({ t: atT, event: 'modeSwap' });
    }
    this.lastBurstAudioSync = true;
  }

  /** End the static cover (the new mode is already in place underneath). */
  private endStaticBurst(atT: number): void {
    const tw = this.camTween;
    if (tw) tw.staticEnded = true;
    this.screen.setStaticBurst(false);
    this.transitionLog.push({ t: atT, event: 'staticOff' });
  }

  setScreenMode(mode: ScreenMode): void {
    this.screen.setMode(mode);
  }

  // ── Round 19: boot loading screen ─────────────────────────────────

  beginLoading(onDone: () => void): void {
    this.loadingActive = true;
    this.onLoadingDone = onDone;
    this.screen.setLoadingProgress(0);
    this.screen.setMode('loading');
  }

  setLoadingProgress(value: number): void {
    this.screen.setLoadingProgress(value);
  }

  /**
   * Smooth phosphor crossfade to another screen mode (Round 21 — replaces the
   * old static blip for the loading→menu handoff). No static, no camera move;
   * the fade is driven by the screen's update loop. Reduced motion = instant.
   */
  fadeScreenMode(mode: ScreenMode, onDone?: () => void): void {
    this.screen.beginModeFade(mode, onDone);
  }

  /** Wire the loading sound cues ('tick' per task line, 'done' at completion). */
  onLoadingCue(cb: (kind: 'tick' | 'done') => void): void {
    this.screen.onLoadingCue = cb;
  }

  // ── Round 21: the eyepiece camera pose ────────────────────────────

  /**
   * Compute the eyepiece pose: hovering just off the eyepiece mesh, looking at
   * it. Falls back to the microscope group's bounding-box top when the
   * procedural eyepiece was disposed by a .glb swap.
   */
  private computeEyePose(): void {
    const eye = new THREE.Vector3();
    const ep = this.refs.eyepieceMesh;
    // A disposed/detached eyepiece (post-.glb-swap) has no parent chain.
    let attached = false;
    let o: THREE.Object3D | null = ep;
    while (o) {
      if (o === this.scene) attached = true;
      o = o.parent;
    }
    if (attached) {
      ep.getWorldPosition(eye);
    } else {
      const box = new THREE.Box3().setFromObject(this.refs.microscopeGroup);
      box.getCenter(eye);
      eye.y = box.max.y - 0.15;
    }
    // Approach from the current camera direction, stopping short of the mesh.
    const dir = this.camera.position.clone().sub(eye).normalize();
    this.camEyePos.copy(eye).addScaledVector(dir, 1.6).add(new THREE.Vector3(0, 0.35, 0));
    this.camEyeLook.copy(eye);
  }

  /** A no-static eased tween to explicit vectors (the eyepiece enter/leave). */
  private tweenNoStatic(
    toPos: THREE.Vector3,
    toLook: THREE.Vector3,
    targetPose: CameraPose,
    onDone?: () => void,
  ): void {
    if (prefersReducedMotion()) {
      this.poseMode = targetPose;
      this.camTween = null;
      this.applyPoseImmediate(targetPose);
      onDone?.();
      return;
    }
    this.camTween = {
      fromPos: this.camera.position.clone(),
      toPos: toPos.clone(),
      fromLook: this.camLookCurrent.clone(),
      toLook: toLook.clone(),
      t: 0,
      dur: 0.75,
      staticStart: 0,
      staticDur: 0,
      staticFired: true, // pre-marked → the static machinery never fires
      staticEnded: true,
      targetPose,
      onDone,
    };
  }

  enterEyepiece(onDone?: () => void): void {
    this.computeEyePose();
    this.tweenNoStatic(this.camEyePos, this.camEyeLook, 'eyepiece', onDone);
  }

  leaveEyepiece(onDone?: () => void): void {
    this.tweenNoStatic(this.camBase, this.camLook, 'desk', onDone);
  }

  /**
   * DEV/test: skip the eased loading wait and fire the done callback NOW —
   * synchronously, without waiting for the (preview-throttled) frame loop to
   * notice completion.
   */
  debugFinishLoading(): void {
    this.screen.finishLoading();
    if (this.loadingActive) {
      this.loadingActive = false;
      const cb = this.onLoadingDone;
      this.onLoadingDone = null;
      cb?.();
    }
  }

  /** DEV/test: the loading bar's displayed fraction + real progress. */
  debugLoadingState(): { display: number } {
    return { display: this.screen.loadingDisplayValue() };
  }

  setScreenMenu(model: ScreenMenuModel): void {
    this.screen.setMenu(model);
  }

  setMenuMode(on: boolean): void {
    // Hide the camera-parented staged/solved items while the CRT menu is up.
    for (const iv of this.items.values()) {
      if (iv.inCameraSpace) iv.group.visible = !on;
    }
  }

  menuRowAt(clientX: number, clientY: number): number | null {
    this.setPointer(clientX, clientY);
    const hit = this.raycaster.intersectObject(this.refs.screenMesh, false)[0];
    if (!hit || !hit.uv) return null;
    return this.screen.menuRowAtUV(hit.uv.x, hit.uv.y);
  }

  snapCamera(pose: CameraPose): void {
    this.camTween = null;
    this.poseMode = pose;
    this.applyPoseImmediate(pose);
  }

  /**
   * Ease the camera to a pose. The static burst fires as ONE atomic beat
   * mid-transition (see beginStaticBurst); `pendingMode`, if given, is the
   * screen mode swapped UNDER static cover so the swap is never seen. The
   * camera motion (the zoom) stays visible the whole time — only the screen
   * content hides.
   */
  focusCamera(pose: CameraPose, onDone?: () => void, pendingMode?: ScreenMode): void {
    const fromPos = this.camera.position.clone();
    const fromLook = this.camLookCurrent.clone();
    const toPos = (pose === 'screen' ? this.camScreenPos : this.camBase).clone();
    const toLook = (pose === 'screen' ? this.camScreenLook : this.camLook).clone();
    this.transitionLog = [];

    if (prefersReducedMotion()) {
      // Instant cut: a single static frame, an immediate mode swap under it, and
      // a very short click of the static cue — the atomic beat, collapsed.
      this.beginStaticBurst(0.08, pendingMode, 0);
      this.endStaticBurst(0);
      this.snapCamera(pose);
      onDone?.();
      return;
    }

    const p = this.makeTransitionParams();
    this.camTween = {
      fromPos,
      toPos,
      fromLook,
      toLook,
      t: 0,
      dur: p.dur,
      staticStart: p.staticStart,
      staticDur: p.staticDur,
      staticFired: false,
      staticEnded: false,
      targetPose: pose,
      pendingMode,
      onDone,
    };
  }

  private finishTween(): void {
    const tw = this.camTween;
    if (!tw) return;
    // Guarantee the mode is swapped and the cover lifted before we arrive.
    if (!tw.staticFired) this.beginStaticBurst(tw.staticDur, tw.pendingMode, tw.dur);
    if (!tw.staticEnded) this.endStaticBurst(tw.dur);
    this.poseMode = tw.targetPose;
    this.camTween = null;
    this.applyPoseImmediate(tw.targetPose);
    tw.onDone?.();
  }

  // ── DEV/test hooks for the (rAF-throttled) transitions ──────────────
  debugTransitionParams(): { dur: number; staticStart: number; staticDur: number } {
    return this.makeTransitionParams();
  }
  debugScreenState(): {
    mode: ScreenMode;
    staticBurstCount: number;
    tweening: boolean;
    lastBurstAudioSync: boolean;
  } {
    return {
      mode: this.screen.mode,
      staticBurstCount: this.screen.staticBurstCount,
      tweening: !!this.camTween,
      lastBurstAudioSync: this.lastBurstAudioSync,
    };
  }
  debugTransitionLog(): { t: number; event: string }[] {
    return [...this.transitionLog];
  }
  /** The active tween's static window (for tests), or null when idle. */
  debugTweenStatic(): { staticStart: number; staticDur: number; dur: number } | null {
    const tw = this.camTween;
    return tw ? { staticStart: tw.staticStart, staticDur: tw.staticDur, dur: tw.dur } : null;
  }
  /** The computed menu safe rect (canvas px), or null. */
  debugMenuSafeRect(): { x0: number; y0: number; x1: number; y1: number } | null {
    return this.menuSafeRectPx;
  }
  /** Project the safe-rect corners through the camera to NDC (screen pose). */
  debugSafeRectCornersNDC(): { x: number; y: number }[] {
    const rect = this.menuSafeRectPx;
    if (!rect) return [];
    const corners = [
      [rect.x0, rect.y0],
      [rect.x1, rect.y0],
      [rect.x1, rect.y1],
      [rect.x0, rect.y1],
    ];
    return corners.map(([px, py]) => {
      const u = px / 768;
      const v = 1 - py / 576;
      const local = new THREE.Vector3((u - 0.5) * 7.3, (v - 0.5) * 5.5, 0);
      const world = this.refs.screenMesh.localToWorld(local);
      const proj = world.project(this.camera);
      return { x: proj.x, y: proj.y };
    });
  }
  /** A menu row's canvas-px rect (single source), for the safe-area test. */
  debugMenuRowRect(index: number): { y0: number; y1: number } | null {
    return this.screen.getMenuRowRect(index);
  }
  debugScreenPose(): { pos: THREE.Vector3; look: THREE.Vector3; dist: number } {
    return { pos: this.camScreenPos.clone(), look: this.camScreenLook.clone(), dist: this.camScreenDist };
  }
  debugPoseMode(): CameraPose {
    return this.poseMode;
  }
  /** Force the active tween to its end (rAF is throttled in the embedded preview). */
  debugCompleteTween(): void {
    const tw = this.camTween;
    if (!tw) return;
    // Run the burst-start beat at its scheduled offset, then end it, so the
    // dev transition log carries the real staticOn ≤ modeSwap < staticOff order.
    if (!tw.staticFired) {
      tw.staticFired = true;
      this.beginStaticBurst(tw.staticDur, tw.pendingMode, tw.staticStart);
    }
    if (!tw.staticEnded) this.endStaticBurst(tw.staticStart + tw.staticDur);
    tw.t = 1;
    this.finishTween();
  }
  /** DEV/test: the current keep-out AABBs (world XZ + top y). */
  debugObstacles(): { minX: number; maxX: number; minZ: number; maxZ: number; topY: number }[] {
    return this.obstacles.map((o) => ({ ...o }));
  }

  /** DEV/test: the analyzer state machine snapshot. */
  debugAnalyzerState(): {
    id: string | null;
    phase: 'idle' | 'busy' | 'done';
    timer: number;
    lines: string[];
    ledEmissive: number;
  } {
    return {
      id: this.analyzerId,
      phase: this.analyzerPhase,
      timer: this.analyzerTimer,
      lines: [...this.analyzerLines],
      ledEmissive: this.refs.analyzerLedMat.emissiveIntensity,
    };
  }

  /**
   * DEV/test: fast-forward the analyzer's 2.0s process to completion NOW —
   * without waiting for the (preview-throttled) frame loop. Reveals the readout
   * immediately and fires the done callback, exactly as the timer would.
   */
  debugFastForwardAnalyzer(): void {
    if (this.analyzerPhase !== 'busy') return;
    this.analyzerTimer = ThreeSceneRenderer.ANALYZER_PROCESS_SEC;
    this.finishAnalyze();
    this.refs.analyzerScreen.revealNow();
    // Drive the LED to the solid-green done state without waiting a frame.
    const led = this.refs.analyzerLedMat;
    led.color.setHex(0x37e07a);
    led.emissive.setHex(0x37e07a);
    led.emissiveIntensity = 1.0;
  }

  /** DEV/test: an item's current position-spring TARGET (what dragItemTo aimed at). */
  debugItemTarget(id: string): { x: number; y: number; z: number } | null {
    const iv = this.items.get(id);
    if (!iv) return null;
    return { x: iv.pos.x.target, y: iv.pos.y.target, z: iv.pos.z.target };
  }

  /** DEV/test: project a world point to viewport client px (to aim a synthetic drag). */
  debugProjectToClient(x: number, y: number, z: number): { x: number; y: number } {
    this.camera.updateMatrixWorld();
    const proj = new THREE.Vector3(x, y, z).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((proj.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - proj.y) / 2) * rect.height,
    };
  }

  /** Client-space center of a CRT menu row (project screen-plane UV → viewport). */
  debugMenuRowClientPoint(index: number): { x: number; y: number } | null {
    const uv = this.screen.menuRowUV(index);
    if (!uv) return null;
    const local = new THREE.Vector3((uv.u - 0.5) * 7.3, (uv.v - 0.5) * 5.5, 0);
    const world = this.refs.screenMesh.localToWorld(local);
    const proj = world.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((proj.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - proj.y) / 2) * rect.height,
    };
  }
}

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
