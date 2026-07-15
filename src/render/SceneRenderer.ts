/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: RENDERING — the renderer boundary
 * ══════════════════════════════════════════════════════════════════
 * Everything above this interface (game logic, drag controller,
 * keyboard, HUD, audio) talks ONLY to SceneRendererAPI. The Three.js
 * implementation lives in render/three/ and can be replaced wholesale
 * without touching a single line of interaction or game code.
 *
 * Coordinates crossing this boundary are CSS pixels (clientX/clientY);
 * items are addressed by their PuzzleItem id. The renderer owns all
 * world-space math, hit-testing, and motion. Staging UI (the 2D group
 * panel) is DOM and lives in ui/hud.ts — the renderer flies items off
 * the desk and BILLBOARDS them to hover just above their DOM slot
 * (stageToPanel + setPanelAnchors), then locks them in place (lockItems).
 */
import type { PuzzleCase } from '../content/types';
import type { SceneSet } from '../content/sceneLayout';

/** Non-item interactive regions the pointer can be over. */
export type Hotspot =
  | 'folder'
  | 'monitor'
  | 'microscope'
  | 'analyzer'
  | 'eyepiece'
  | 'mug'
  | 'phone';

/**
 * Screen-space (CSS px) anchor for a staged/solved item so the renderer
 * can billboard its 3D object to rest just above its DOM slot.
 */
export interface PanelAnchor {
  /** x of the slot's horizontal center. */
  x: number;
  /** y the item's BOTTOM edge should sit near. */
  yBottom: number;
  /** Target on-screen width, px. */
  wPx: number;
}

/**
 * The CRT can render the game terminal, the on-screen menu, or the boot
 * 'loading' screen (a phosphor progress bar shown before the menu appears).
 */
export type ScreenMode = 'terminal' | 'menu' | 'loading';

/**
 * Camera framing poses. 'desk' is the play view; 'screen' fills the CRT;
 * 'eyepiece' hovers at the microscope's eyepiece (under the eyepiece-view DOM
 * overlay — see ui/eyepieceView.ts).
 */
export type CameraPose = 'desk' | 'screen' | 'eyepiece';

/** One selectable row of the on-screen (CRT) menu. */
export interface ScreenMenuRow {
  label: string;
  /** Optional second line (e.g. "title — date"). */
  sub?: string;
  /** True for the current puzzle-of-the-week row (drawn with a marker). */
  current?: boolean;
}

/** Everything the CRT needs to draw one frame of the on-screen menu. */
export interface ScreenMenuModel {
  title: string;
  view: 'main' | 'archive';
  rows: ScreenMenuRow[];
  /** Index of the hovered row, or -1. */
  hovered: number;
}

/**
 * What the CRT's microscope-feed viewport should display. (Round 21 reverted
 * the CRT to the procedural round feed — full-color slide images live in the
 * first-person EYEPIECE VIEW now, not on the CRT.)
 */
export interface ScopeInfo {
  /** Anonymous slide name shown on screen, e.g. "slide b". */
  name: string;
  /** Caption under the viewport, e.g. "reads: yellow". */
  caption: string;
  /** Seed for the deterministic procedural specimen. */
  seed: string;
  /** Pattern family 0..3 — each slide gets a visually distinct texture. */
  pattern: number;
}

export interface SceneRendererAPI {
  /** Build the scene for a puzzle and attach the canvas. */
  mount(container: HTMLElement, set: SceneSet, puzzle: PuzzleCase): void;
  dispose(): void;

  // ── hit-testing (pointer → semantics) ──────────────────────────
  /** Topmost interactive clue item under the pointer, or null. */
  itemAt(clientX: number, clientY: number): string | null;
  /** Topmost hotspot under the pointer, or null. */
  hotspotAt(clientX: number, clientY: number): Hotspot | null;
  /**
   * Screen-space anchor for an item's CURRENT world position (works for home,
   * lifted, dragged, and staged/camera-space items), plus its on-screen
   * height in CSS px. Used to place the 2D hover info bubble. Null if the id
   * is unknown. Coordinates are viewport (client) pixels.
   */
  itemScreenAnchor(id: string): { x: number; y: number; hPx: number } | null;

  // ── item motion (all spring-animated inside the renderer) ──────
  /** Pick up: lift, scale up, shadow bloom. */
  liftItem(id: string): void;
  /** Move a lifted item to track the pointer. */
  dragItemTo(id: string, clientX: number, clientY: number): void;
  /** Re-pin a sticky at a point on the corkboard; returns normalized saved coordinates. */
  moveStickyHome(id: string, clientX: number, clientY: number): { u: number; v: number } | null;
  /** Restore player-authored corkboard positions saved for this puzzle. */
  restoreStickyHomes(saved: Record<string, { u: number; v: number }>): void;
  /** Send an item back to its home slot in its zone. */
  settleItem(id: string): void;
  /** Brief press-down micro-interaction (pointerdown that became a click). */
  pressItem(id: string): void;
  /** Fly an item off the desk and billboard it above its DOM slot. */
  stageToPanel(id: string): void;
  /** Mark items solved IN PLACE — they stay billboarded, with a glow flash. */
  lockItems(itemIds: string[]): void;
  /**
   * Screen-space (CSS px) anchor per staged/solved item, so the renderer
   * can billboard each 3D object to hover just above its DOM slot. Call
   * whenever the panel layout changes (render, resize).
   */
  setPanelAnchors(anchors: Map<string, PanelAnchor>): void;
  /** Return every item home and clear solved/scoped state (play again). */
  resetItems(): void;

  // ── the microscope ──────────────────────────────────────────────
  /** Fly a slide onto the microscope stage (previous one returns home). */
  scopeItem(id: string): void;
  /** The slide currently on the microscope stage, or null. */
  getScopedItem(): string | null;
  /** Highlight the microscope (warm brass glow) — a drop-here-to-inspect cue. */
  setMicroscopeHighlight(on: boolean): void;

  // ── the tube analyzer ───────────────────────────────────────────
  /**
   * Seat a TUBE in the analyzer's slot well and run a 2.0s process: LED blinks
   * amber, the mini screen shows a busy indicator, then (at 2.0s) the LED goes
   * solid green and `lines` type out on the screen. A previously seated tube
   * settles home first (one tube at a time).
   */
  analyzeItem(id: string, lines: string[]): void;
  /** The tube currently seated in the analyzer, or null. */
  getAnalyzedItem(): string | null;
  /** Highlight the analyzer (shell glow) — a drop-here-with-a-tube cue. */
  setAnalyzerHighlight(on: boolean): void;
  /** Fires when a seated tube's 2.0s process completes (its readout is now shown). */
  onAnalyzerDone(cb: (id: string) => void): void;

  // ── the eyepiece view camera (Round 21) ─────────────────────────
  /**
   * Ease the camera toward the microscope's eyepiece (NO static burst) — the
   * eyepiece-view DOM overlay fades in over it. `onDone` fires on arrival.
   * Reduced motion snaps instantly.
   */
  enterEyepiece(onDone?: () => void): void;
  /** Ease back to the desk pose (NO static). `onDone` fires on arrival. */
  leaveEyepiece(onDone?: () => void): void;

  // ── hover / focus visuals ───────────────────────────────────────
  setHover(id: string | null): void;
  /** Keyboard focus ring (independent of pointer hover). */
  setFocus(id: string | null): void;

  // ── the manila folder (click-to-toggle) ─────────────────────────
  /** Toggle open/closed; returns the new open state. */
  toggleFolder(): boolean;

  // ── small desk interactables (Round 24) ─────────────────────────
  /**
   * Take one sip from the coffee mug. Returns 'sip' for the first two sips,
   * 'burp' on the 3rd (the mug visibly empties), 'empty' after that.
   */
  sipMug(): 'sip' | 'burp' | 'empty';
  /**
   * Slide the phone off the desk edge and hide it (declutter). It stays gone
   * until resetDeskProps. Returns false if already tucked/absent.
   */
  tuckPhone(): boolean;
  /** True once the phone has been tucked away. */
  isPhoneTucked(): boolean;
  /** Reset the small interactables (mug refills, phone returns) — puzzle reset. */
  resetDeskProps(): void;
  /**
   * Screen-space anchor for a décor PROP (by prop id, e.g. 'phone') — the info
   * bubble uses it for prop hover placards. Null if the prop is unknown.
   */
  propScreenAnchor(id: string): { x: number; y: number; hPx: number } | null;

  // ── the dynamic CRT screen ──────────────────────────────────────
  /** Replace the monitor readout (top line is the header). */
  setScreenLines(lines: string[]): void;
  /** Show a slide in the CRT's microscope-feed viewport (null = idle). */
  setScreenScope(info: ScopeInfo | null): void;
  /** Play the power-on animation (called when play begins). */
  powerOnScreen(): void;

  // ── on-screen menu + cinematic camera (Round 10) ────────────────
  /** Switch the CRT between the game terminal and the on-screen menu. */
  setScreenMode(mode: ScreenMode): void;
  /** Push the on-screen menu model (title, rows, hovered) to the CRT. */
  setScreenMenu(model: ScreenMenuModel): void;
  /**
   * Menu mode chrome: hide the camera-parented staged/solved items while the
   * CRT menu is shown (so they don't clutter the zoomed-in view), restore on
   * exit. No-op before a game is staged.
   */
  setMenuMode(on: boolean): void;
  /** Row index under the pointer on the CRT screen (raycasts the screen only), or null. */
  menuRowAt(clientX: number, clientY: number): number | null;
  /** Snap the camera to a pose instantly (no tween, no static) — used at boot. */
  snapCamera(pose: CameraPose): void;
  /**
   * Animate the camera to a pose over a RANDOMIZED duration, firing a
   * randomized static burst on the CRT mid-transition. `onDone` runs on arrival.
   * `pendingMode` (menu ↔ terminal), if given, is swapped strictly UNDER the
   * static cover so the content swap is never seen outside static.
   */
  focusCamera(pose: CameraPose, onDone?: () => void, pendingMode?: ScreenMode): void;
  /**
   * Wire the audio side of the static burst: `cb(durationSec)` is invoked in the
   * SAME synchronous call that turns the static visual on, so sound + visual +
   * mode-swap are one atomic beat. Typically `audio.playStatic`.
   */
  onStaticBurst(cb: (durationSec: number) => void): void;

  // ── boot loading screen (Round 19) ──────────────────────────────
  /**
   * Enter the CRT 'loading' screen mode. `onDone` fires once the eased phosphor
   * bar has run out (which only happens after real progress hits 1) — the caller
   * then flips to the menu. Feed real progress via setLoadingProgress.
   */
  beginLoading(onDone: () => void): void;
  /** Report real asset-load progress (0..1) to the loading screen's eased bar. */
  setLoadingProgress(value: number): void;
  /**
   * Smooth phosphor crossfade to another screen mode (no static, no camera
   * move) — the loading→menu handoff. `onDone` fires when the fade-in lands.
   * Reduced motion collapses to an instant swap.
   */
  fadeScreenMode(mode: ScreenMode, onDone?: () => void): void;
  /**
   * Loading sound cues: 'tick' per completed fake task line, 'done' when the
   * bar completes. NOTE: browsers gate audio behind the first user gesture, so
   * on a fresh visit these are silently dropped until the player interacts.
   */
  onLoadingCue(cb: (kind: 'tick' | 'done') => void): void;
}
