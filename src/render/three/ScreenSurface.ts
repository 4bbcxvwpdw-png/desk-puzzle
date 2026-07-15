/**
 * The CRT monitor's dynamic screen: a <canvas> drawn like a green
 * phosphor terminal, used as a THREE.CanvasTexture on the screen plane.
 *
 * Two regions:
 *  - left: the terminal readout (plain text lines from the game)
 *  - right: the MICROSCOPE FEED — a round scope viewport. When a slide
 *    tile is "loaded" (clicked), it renders a procedural specimen view
 *    seeded by the slide's label, in the same green phosphor style.
 *
 * This module owns all styling, the power-on sweep, and a faint idle
 * flicker (disabled under prefers-reduced-motion).
 */
import * as THREE from 'three';
import type { ScopeInfo, ScreenMode, ScreenMenuModel } from '../SceneRenderer';
import { prefersReducedMotion } from '../../animation/reducedMotion';
import { THEME_DEFAULTS, type ThemeSettings } from '../../content/sceneLayout';

const W = 768;
const H = 576;

/**
 * ── Utopian Scholastic screen palette (Round 24) ──────────────────────
 * The CRT is re-voiced from a green phosphor terminal to an Encarta-era
 * multimedia UI: a warm cream bed, deep ink text, thin PLUM accent rules
 * (Thirth: no blue), and small geometric accent shapes in the vivid learning
 * palette. It is still a CRT — scanlines + vignette stay, barely there.
 *
 * The bed/ink/accent + both font voices are THEME-DRIVEN (the layout `theme`
 * block, live-tunable via Layout Mode's Colors section — see setTheme). The
 * red/yellow/teal/purple glyph palette stays fixed. This is module-level state
 * on purpose: the theme is one global voice; every ScreenSurface instance
 * repaints from it on its next dirty frame.
 */
const SCR = {
  bed: THEME_DEFAULTS.screenBg, // warm cream screen bed
  ink: THEME_DEFAULTS.screenInk, // deep warm ink body/headers
  inkSoft: 'rgba(51, 45, 64, 0.72)', // derived from ink (see applyScreenTheme)
  accent: THEME_DEFAULTS.screenAccent, // plum — rules, caret, hover band
  red: '#d6402f', // signal red
  yellow: '#e8a80c', // sunny yellow
  teal: '#159a9e', // teal
  purple: '#7a4fc0', // purple
};
/** Museum-exhibit SERIF display voice for titles/headers/mastheads. */
let SERIF = THEME_DEFAULTS.fontDisplay;
/** Clean sans for body text, labels, captions. */
let SANS = THEME_DEFAULTS.fontSans;

/** '#rrggbb' → 'rgba(r, g, b, a)' so theme colors can carry per-use alpha. */
function rgbaOf(hex: string, alpha: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Push the layout theme into the shared screen palette + font voices. */
function applyScreenTheme(t: ThemeSettings): void {
  SCR.bed = t.screenBg;
  SCR.ink = t.screenInk;
  SCR.inkSoft = rgbaOf(t.screenInk, 0.72);
  SCR.accent = t.screenAccent;
  SERIF = t.fontDisplay;
  SANS = t.fontSans;
}

/** Canvas-pixel rectangle of a menu row, for UV hit-testing. */
interface RowRect {
  y0: number;
  y1: number;
}

export class ScreenSurface {
  readonly texture: THREE.CanvasTexture;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private lines: string[] = [];
  private scope: ScopeInfo | null = null;
  private powered = false;
  private powerProgress = 0; // 0..1 during power-on sweep
  private dirty = true;
  private flickerPhase = 0;

  // ── Round 10: modes + static burst + on-screen menu ──
  mode: ScreenMode = 'terminal';
  private menu: ScreenMenuModel | null = null;
  private menuRowRects: RowRect[] = [];
  /** Per-row draw geometry (canvas px), the single source for draw + hit-test. */
  private menuRowLayout: { y0: number; y1: number; labelY: number; subY: number }[] = [];
  /**
   * Aspect-dependent SAFE RECT (canvas px) the menu must lay out inside — the
   * visible sub-rect of the overfilled screen, computed by the renderer per
   * window size. Null → fall back to a fixed inset (used before the first
   * pose/resize computes it).
   */
  private menuSafeRect: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** Scale-derived draw geometry for the menu (title/rows), from layoutMenuRows. */
  private menuDraw = {
    titleFont: 46,
    titleX: W / 2,
    titleY: 46,
    dividerX0: 46,
    dividerW: W - 92,
    dividerY: 108,
    labelFont: 32,
    subFont: 20,
    caretFont: 30,
    labelX: 80,
    caretX: 42,
    hlX: 32,
    hlW: W - 64,
    scale: 1,
  };
  // ── Round 19: boot loading screen ──
  /** Real asset-load progress (0..1), fed by the renderer from bootProgress. */
  private loadingReal = 0;
  /** Displayed bar (0..1) — an eased, deliberately stuttery chase of loadingReal. */
  private loadingDisplay = 0;
  /** Per-segment fill speed (units/sec), re-rolled every so often for stutter. */
  private loadSegSpeed = 0.5;
  private loadSegTimer = 0;
  /** Cycling fake lab task line. */
  private loadTaskIndex = 0;
  private loadTaskTimer = 0;
  /**
   * Wonder-flavored CD-ROM edutainment loader lines (Round 24 — Utopian
   * Scholastic voice: "learning is magical"). No real filenames, cycled during
   * the load.
   */
  private static readonly LOAD_TASKS = [
    'POLISHING LENSES',
    'PINNING SPECIMENS',
    'ALPHABETIZING THE ARCHIVE',
    'UNROLLING THE WALL CHART',
    'DUSTING THE DISPLAY CASE',
    'LABELING THE EXHIBITS',
    'SHARPENING PENCILS',
    'FILING FIELD NOTES',
    'CATALOGUING SPECIMENS',
    'OPENING THE ATLAS',
    'WINDING THE BRASS FITTINGS',
  ];

  /** When true, an animated static overlay hides whatever mode is set. */
  private staticActive = false;
  /** Incremented each time a static burst begins — observable for tests. */
  staticBurstCount = 0;
  /** Pre-baked white-noise tiles, cycled for the static overlay. */
  private noiseTiles: HTMLCanvasElement[] = [];

  // ── Round 21: smooth mode fade (loading → menu, no static) ──
  /**
   * A phosphor-style crossfade between screen modes: the current mode dims out
   * to black, the mode swaps, then the new mode fades back in. Used for the
   * loading→menu handoff (the static machinery stays for Play/menu zooms).
   */
  private modeFade: {
    phase: 'out' | 'in';
    t: number; // seconds into the current phase
    dur: number; // per-phase duration
    pending: ScreenMode;
    onDone?: () => void;
  } | null = null;

  /**
   * Loading sound cues, wired by the game: 'tick' per completed fake task line,
   * 'done' once when the bar completes. (Browsers gate audio behind the first
   * user gesture — the AudioManager silently drops cues before unlock.)
   */
  onLoadingCue: ((kind: 'tick' | 'done') => void) | null = null;
  private loadingDoneCued = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.buildNoiseTiles();
    this.draw(0);
  }

  setLines(lines: string[]): void {
    this.lines = lines;
    this.dirty = true;
  }

  /**
   * Apply the layout theme (bed/ink/accent colors + font voices) and repaint.
   * Called at renderer mount and live from Layout Mode's Colors section.
   */
  setTheme(t: ThemeSettings): void {
    applyScreenTheme(t);
    this.dirty = true;
  }

  /** Show a slide in the feed (null = scope idle). */
  setScope(info: ScopeInfo | null): void {
    this.scope = info;
    this.dirty = true;
  }

  setMode(mode: ScreenMode): void {
    this.mode = mode;
    if (mode === 'loading') this.loadingDoneCued = false; // fresh done-cue per load
    this.dirty = true;
  }

  /**
   * Smoothly crossfade to another mode (phosphor dim-out → swap → fade-in) with
   * NO static. `onDone` fires when the fade-in completes. Reduced motion (or a
   * second call mid-fade) collapses to an instant swap.
   */
  beginModeFade(mode: ScreenMode, onDone?: () => void): void {
    if (prefersReducedMotion() || this.modeFade) {
      this.modeFade = null;
      this.setMode(mode);
      onDone?.();
      return;
    }
    this.modeFade = { phase: 'out', t: 0, dur: 0.35, pending: mode, onDone };
    this.dirty = true;
  }

  /** Current fade overlay opacity (0 = none), for the post-draw black wash. */
  private fadeAlpha(): number {
    const f = this.modeFade;
    if (!f) return 0;
    const k = Math.min(1, f.t / f.dur);
    return f.phase === 'out' ? k : 1 - k;
  }

  setMenu(model: ScreenMenuModel): void {
    this.menu = model;
    // Compute row geometry NOW (not at draw) so hit-testing works before the
    // next (rAF-throttled) repaint.
    this.layoutMenuRows();
    this.dirty = true;
  }

  /**
   * Set the aspect-dependent safe rect (canvas px) the menu must fit inside.
   * Called by the renderer whenever the screen pose is (re)computed (onResize
   * + pose entry). Re-lays-out the rows and requests a redraw.
   */
  setMenuSafeRect(rect: { x0: number; y0: number; x1: number; y1: number }): void {
    this.menuSafeRect = rect;
    this.layoutMenuRows();
    this.dirty = true;
  }

  /** Read the current safe rect (canvas px) — used by dev/test helpers. */
  getMenuSafeRect(): { x0: number; y0: number; x1: number; y1: number } | null {
    return this.menuSafeRect;
  }

  /** Read a row's canvas-px rect (y-span) — used by dev/test helpers. */
  getMenuRowRect(index: number): { y0: number; y1: number } | null {
    const r = this.menuRowRects[index];
    return r ? { y0: r.y0, y1: r.y1 } : null;
  }

  /**
   * Lay out title + rows INSIDE the safe rect — the single source for draw +
   * hit-test. Everything scales down together when the content would exceed the
   * safe height (long archive lists), so nothing spills past the visible area.
   */
  private layoutMenuRows(): void {
    this.menuRowLayout = [];
    this.menuRowRects = [];
    const rows = this.menu?.rows ?? [];
    const rect = this.menuSafeRect ?? { x0: 46, y0: 46, x1: W - 46, y1: H - 46 };
    const availH = rect.y1 - rect.y0;
    const availW = rect.x1 - rect.x0;

    // Base geometry (scale 1), relative to the safe-rect top-left.
    const baseTitleBlock = 96; // title top → first row top
    const baseRowH = rows.length > 5 ? 60 : 84;
    const needed = baseTitleBlock + rows.length * baseRowH;
    // Shrink everything uniformly if the content would overrun the safe height.
    const s = needed > 0 && availH > 0 ? Math.min(1, availH / needed) : 1;

    const rowH = baseRowH * s;
    let y = rect.y0 + baseTitleBlock * s;
    for (let i = 0; i < rows.length; i++) {
      const y0 = y - 8 * s;
      const y1 = y + rowH - 12 * s;
      this.menuRowLayout.push({ y0, y1, labelY: y, subY: y + 34 * s });
      this.menuRowRects.push({ y0, y1 });
      y += rowH;
    }

    this.menuDraw = {
      titleFont: 46 * s,
      titleX: (rect.x0 + rect.x1) / 2,
      titleY: rect.y0,
      dividerX0: rect.x0,
      dividerW: availW,
      dividerY: rect.y0 + 62 * s,
      labelFont: 32 * s,
      subFont: 20 * s,
      caretFont: 30 * s,
      labelX: rect.x0 + 40 * s,
      caretX: rect.x0 + 4 * s,
      hlX: rect.x0,
      hlW: availW,
      scale: s,
    };
  }

  /** Feed real asset-load progress (0..1) to the loading bar's eased chase. */
  setLoadingProgress(value: number): void {
    this.loadingReal = Math.max(0, Math.min(1, value));
    this.dirty = true;
  }

  /**
   * True once the displayed bar has caught up to a completed real load — the
   * renderer's frame loop watches this to flip the loading screen to the menu.
   */
  isLoadingDone(): boolean {
    return this.loadingReal >= 1 && this.loadingDisplay >= 0.999;
  }

  /** DEV/test: snap the displayed bar to done (skips the eased wait). */
  finishLoading(): void {
    this.loadingReal = 1;
    this.loadingDisplay = 1;
    this.dirty = true;
  }

  /** DEV/test: the currently displayed bar fraction. */
  loadingDisplayValue(): number {
    return this.loadingDisplay;
  }

  /**
   * Advance the eased/stuttery loading bar. The display CHASES real progress but
   * is clamped to never exceed it — so the bar can never read 100% before the
   * real load finishes. Randomized per-segment speed + occasional stalls/jumps
   * give it the "machine working hard" feel. Reduced motion → steady, no theater.
   */
  private updateLoading(dt: number): void {
    if (prefersReducedMotion()) {
      this.loadingDisplay = this.loadingReal;
      this.dirty = true;
      return;
    }
    // Re-roll the fill speed periodically: mostly a moderate rate, sometimes a
    // brief stall (near 0), sometimes a quick surge — the stutter choreography.
    this.loadSegTimer -= dt;
    if (this.loadSegTimer <= 0) {
      this.loadSegTimer = 0.25 + Math.random() * 0.5;
      const roll = Math.random();
      this.loadSegSpeed = roll < 0.22 ? 0.04 : roll > 0.85 ? 1.1 : 0.25 + Math.random() * 0.6;
    }
    // Once the real load is complete, run the bar out briskly.
    const rate = this.loadingReal >= 1 ? 1.3 : this.loadSegSpeed;
    let next = this.loadingDisplay + rate * dt;
    // Rare small jump forward (still clamped to real below).
    if (Math.random() < 0.03) next += 0.02 + Math.random() * 0.04;
    // HARD invariant: never draw ahead of real progress.
    this.loadingDisplay = Math.min(next, this.loadingReal);
    // Cycle the fake task line so the machine looks busy. Each line that
    // "finishes" plays a soft tick (gesture-gated: silent until audio unlocks).
    this.loadTaskTimer -= dt;
    if (this.loadTaskTimer <= 0) {
      this.loadTaskTimer = 0.8 + Math.random() * 0.5;
      this.loadTaskIndex = (this.loadTaskIndex + 1) % ScreenSurface.LOAD_TASKS.length;
      if (!this.isLoadingDone()) this.onLoadingCue?.('tick');
    }
    this.dirty = true;
  }

  /** Turn the animated static overlay on/off (used mid-camera-transition). */
  setStaticBurst(on: boolean): void {
    if (on && !this.staticActive) this.staticBurstCount++;
    this.staticActive = on;
    this.dirty = true;
  }

  /**
   * Row index at a screen-plane UV (u,v) — v is bottom-up (three's plane UV),
   * so canvas y = (1 - v) * H. Null when no menu row is under it.
   */
  menuRowAtUV(_u: number, v: number): number | null {
    if (this.mode !== 'menu') return null;
    const px = (1 - v) * H;
    for (let i = 0; i < this.menuRowRects.length; i++) {
      const r = this.menuRowRects[i];
      if (px >= r.y0 && px <= r.y1) return i;
    }
    return null;
  }

  /** Center of a menu row as a UV point (u,v) — used by dev/test helpers. */
  menuRowUV(index: number): { u: number; v: number } | null {
    const r = this.menuRowRects[index];
    if (!r) return null;
    const cy = (r.y0 + r.y1) / 2;
    return { u: 0.5, v: 1 - cy / H };
  }

  powerOn(): void {
    this.powered = true;
    this.powerProgress = prefersReducedMotion() ? 1 : 0;
    this.dirty = true;
  }

  /** Called every frame by the renderer. Repaints only when needed. */
  update(dt: number, time: number): void {
    if (this.mode === 'loading') {
      // The loading bar eases every frame even under a static burst (so the bar
      // is already at 100% when the blip clears to reveal the menu).
      this.updateLoading(dt);
      // One warm completion cue the moment the displayed bar catches up.
      if (this.isLoadingDone() && !this.loadingDoneCued) {
        this.loadingDoneCued = true;
        this.onLoadingCue?.('done');
      }
    }
    // Advance the mode crossfade (out → swap → in), repainting every frame.
    if (this.modeFade) {
      const f = this.modeFade;
      f.t += dt;
      if (f.t >= f.dur) {
        if (f.phase === 'out') {
          this.mode = f.pending;
          f.phase = 'in';
          f.t = 0;
        } else {
          this.modeFade = null;
          f.onDone?.();
        }
      }
      this.dirty = true;
    }
    if (this.staticActive) {
      // Animate the noise every frame while a burst is active.
      this.dirty = true;
    } else if (this.mode === 'menu') {
      // Menu phosphor flicker — repaint at ~10Hz, skip if reduced motion.
      if (!prefersReducedMotion()) {
        this.flickerPhase += dt;
        if (this.flickerPhase > 0.1) {
          this.flickerPhase = 0;
          this.dirty = true;
        }
      }
    } else {
      if (this.powered && this.powerProgress < 1) {
        this.powerProgress = Math.min(1, this.powerProgress + dt * 2.4);
        this.dirty = true;
      }
      // Gentle phosphor flicker — repaint at ~8Hz, skip if reduced motion.
      if (this.powered && this.powerProgress >= 1 && !prefersReducedMotion()) {
        this.flickerPhase += dt;
        if (this.flickerPhase > 0.12) {
          this.flickerPhase = 0;
          this.dirty = true;
        }
      }
    }
    if (this.dirty) {
      this.draw(time);
      // Mode-fade wash: a black overlay whose opacity dips to 1 at the swap —
      // the phosphor dim-out/fade-in. Applied over whatever draw() painted.
      const fa = this.fadeAlpha();
      if (fa > 0) {
        this.ctx.fillStyle = `rgba(0, 0, 0, ${fa.toFixed(3)})`;
        this.ctx.fillRect(0, 0, W, H);
        this.texture.needsUpdate = true;
      }
      this.dirty = false;
    }
  }

  private draw(time: number): void {
    const ctx = this.ctx;

    // Static overlay wins over any mode (it hides the camera cut).
    if (this.staticActive) {
      this.drawStatic(time);
      this.texture.needsUpdate = true;
      return;
    }
    if (this.mode === 'menu') {
      this.drawMenu(time);
      this.texture.needsUpdate = true;
      return;
    }
    if (this.mode === 'loading') {
      this.drawLoading(time);
      this.texture.needsUpdate = true;
      return;
    }

    // Off-state bezel: a soft neutral gray-glass (was near-black phosphor).
    ctx.fillStyle = '#2b2f39';
    ctx.fillRect(0, 0, W, H);

    if (!this.powered) {
      // Off: faint reflection stripe so the glass reads as glass.
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0.3, 'rgba(220,228,240,0.05)');
      g.addColorStop(0.5, 'rgba(220,228,240,0.14)');
      g.addColorStop(0.7, 'rgba(220,228,240,0.05)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      this.texture.needsUpdate = true;
      return;
    }

    const p = this.powerProgress;
    if (p < 1) {
      // Power-on: a bright cobalt line expands vertically over the cream bed.
      const half = (H / 2) * easeOut(p);
      ctx.fillStyle = SCR.bed;
      ctx.fillRect(0, H / 2 - half, W, half * 2);
      ctx.fillStyle = rgbaOf(SCR.accent, 0.9 * (1 - p) + 0.1);
      ctx.fillRect(0, H / 2 - half - 1, W, 2);
      ctx.fillRect(0, H / 2 + half - 1, W, 2);
      if (p < 0.35) {
        this.texture.needsUpdate = true;
        return; // text appears after the sweep is mostly open
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, H / 2 - half, W, half * 2);
      ctx.clip();
      this.drawContent(time);
      ctx.restore();
    } else {
      ctx.fillStyle = SCR.bed;
      ctx.fillRect(0, 0, W, H);
      this.drawContent(time);
    }
    this.texture.needsUpdate = true;
  }

  private drawContent(time: number): void {
    const ctx = this.ctx;
    const pad = 36;

    // Small geometric accent shapes, top-right (the restrained vivid palette).
    this.drawAccentGlyphs(W - 150, 30);

    // ── left column: readout, museum-placard voice ───────────────
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    let y = pad;
    this.lines.forEach((line, i) => {
      const header = i === 0;
      if (header) {
        ctx.font = `bold 34px ${SERIF}`;
        ctx.fillStyle = SCR.ink;
        ctx.fillText(line.slice(0, 24), pad, y);
        y += 46;
        // Thin cobalt rule under the masthead.
        ctx.fillStyle = SCR.accent;
        ctx.fillRect(pad, y - 8, W - pad * 2, 2);
        y += 6;
      } else {
        ctx.font = `24px ${SANS}`;
        ctx.fillStyle = SCR.inkSoft;
        ctx.fillText(line.slice(0, 30), pad, y);
        y += 34;
      }
    });

    // Blinking cobalt caret on the last line.
    if (Math.sin(time * 4) > 0 || prefersReducedMotion()) {
      ctx.fillStyle = SCR.accent;
      ctx.fillRect(pad, y + 4, 12, 22);
    }

    // ── right: microscope feed ────────────────────────────────────
    this.drawScope(W - 172, H / 2 + 26, 128);

    this.crtOverlay();
  }

  /**
   * A restrained cluster of small geometric accent shapes (square, triangle,
   * circle) in the vivid learning palette — the "ordered wonder" motif, drawn
   * as small filled marks, never large fills.
   */
  private drawAccentGlyphs(x: number, y: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = SCR.red;
    ctx.fillRect(x, y, 16, 16);
    ctx.fillStyle = SCR.yellow;
    ctx.beginPath();
    ctx.moveTo(x + 30, y + 16);
    ctx.lineTo(x + 40, y);
    ctx.lineTo(x + 50, y + 16);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = SCR.teal;
    ctx.beginPath();
    ctx.arc(x + 72, y + 8, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Round scope viewport. With a slide loaded: procedural specimen view. */
  private drawScope(cx: number, cy: number, r: number): void {
    const ctx = this.ctx;
    const flicker = 1;

    // Small-caps placard title above the viewport.
    ctx.font = `600 17px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = SCR.inkSoft;
    ctx.fillText('M I C R O S C O P E   F E E D', cx, cy - r - 40);

    if (!this.scope) {
      // Idle: dashed cobalt ring + hint.
      ctx.strokeStyle = SCR.accent;
      ctx.lineWidth = 3;
      ctx.setLineDash([9, 8]);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `italic 20px ${SERIF}`;
      ctx.fillStyle = SCR.ink;
      ctx.fillText('scope idle', cx, cy - 12);
      ctx.font = `15px ${SANS}`;
      ctx.fillStyle = SCR.inkSoft;
      ctx.fillText('click a slide', cx, cy + 16);
      ctx.textAlign = 'left';
      return;
    }

    // Specimen field, clipped to the scope circle. Each slide gets its
    // own PATTERN FAMILY so the four feeds are visually distinct.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#14301c';
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    const rand = mulberry32(hashString(this.scope.seed));
    // Dim tissue patches under every pattern.
    for (let i = 0; i < 8; i++) {
      const px = cx + (rand() * 2 - 1) * r * 0.85;
      const py = cy + (rand() * 2 - 1) * r * 0.85;
      const pr = r * (0.18 + rand() * 0.3);
      const g = ctx.createRadialGradient(px, py, 0, px, py, pr);
      g.addColorStop(0, `rgba(110, 220, 140, ${0.1 + rand() * 0.08})`);
      g.addColorStop(1, 'rgba(110, 220, 140, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
    }

    const ink = (a: number) => `rgba(150, 255, 175, ${a * flicker})`;
    switch (this.scope.pattern % 4) {
      case 0: // scattered nuclei (ellipses)
        for (let i = 0; i < 46; i++) {
          const px = cx + (rand() * 2 - 1) * r * 0.9;
          const py = cy + (rand() * 2 - 1) * r * 0.9;
          ctx.fillStyle = ink(0.25 + rand() * 0.4);
          ctx.beginPath();
          ctx.ellipse(px, py, 4 + rand() * 9, 4 + rand() * 9, rand() * Math.PI, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      case 1: // wavy fibers
        ctx.lineWidth = 2.5;
        for (let i = 0; i < 18; i++) {
          ctx.strokeStyle = ink(0.2 + rand() * 0.35);
          const y0 = cy - r + rand() * r * 2;
          const amp = 6 + rand() * 14;
          ctx.beginPath();
          for (let x = -r; x <= r; x += 8) {
            const y = y0 + Math.sin((x + rand() * 40) / (16 + rand() * 10)) * amp;
            x === -r ? ctx.moveTo(cx + x, y) : ctx.lineTo(cx + x, y);
          }
          ctx.stroke();
        }
        break;
      case 2: // rosettes (rings with a bright core)
        for (let i = 0; i < 14; i++) {
          const px = cx + (rand() * 2 - 1) * r * 0.8;
          const py = cy + (rand() * 2 - 1) * r * 0.8;
          const rr = 8 + rand() * 16;
          ctx.strokeStyle = ink(0.3 + rand() * 0.3);
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(px, py, rr, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = ink(0.45);
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      case 3: // dense fine dots
        for (let i = 0; i < 220; i++) {
          const px = cx + (rand() * 2 - 1) * r * 0.95;
          const py = cy + (rand() * 2 - 1) * r * 0.95;
          ctx.fillStyle = ink(0.15 + rand() * 0.35);
          ctx.beginPath();
          ctx.arc(px, py, 1.2 + rand() * 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
    }
    ctx.restore();

    // Cobalt bezel ring (a clean museum lens surround).
    ctx.strokeStyle = SCR.accent;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    // Serif name + sans caption under the viewport.
    ctx.font = `bold 21px ${SERIF}`;
    ctx.fillStyle = SCR.ink;
    ctx.fillText(this.scope.name.slice(0, 20), cx, cy + r + 14);
    ctx.font = `16px ${SANS}`;
    ctx.fillStyle = SCR.inkSoft;
    ctx.fillText(this.scope.caption.slice(0, 26), cx, cy + r + 40);
    ctx.textAlign = 'left';
  }

  // ── Round 10: on-screen menu ─────────────────────────────────────

  /** Draw the Encarta-era menu: cream bed, serif masthead, cobalt rules. */
  private drawMenu(_time: number): void {
    const ctx = this.ctx;
    if (this.menuRowLayout.length !== (this.menu?.rows.length ?? 0)) this.layoutMenuRows();

    // Cream multimedia-UI bed.
    ctx.fillStyle = SCR.bed;
    ctx.fillRect(0, 0, W, H);

    const model = this.menu;
    const d = this.menuDraw;

    // Serif display masthead (inside the safe rect, scaled to fit).
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.font = `bold ${d.titleFont}px ${SERIF}`;
    ctx.fillStyle = SCR.ink;
    ctx.fillText((model?.title ?? 'DESK PUZZLE').slice(0, 22), d.titleX, d.titleY);
    // Thin cobalt rule with a small red accent square at its left end.
    const ruleH = Math.max(2, 3 * d.scale);
    ctx.fillStyle = SCR.accent;
    ctx.fillRect(d.dividerX0, d.dividerY, d.dividerW, ruleH);
    ctx.fillStyle = SCR.red;
    ctx.fillRect(d.dividerX0, d.dividerY - 3 * d.scale, 8 * d.scale, ruleH + 6 * d.scale);

    // Rows (drawn from the precomputed layout so draw + hit-test never drift).
    const rows = model?.rows ?? [];
    const hovered = model?.hovered ?? -1;
    ctx.textAlign = 'left';
    rows.forEach((row, i) => {
      const lay = this.menuRowLayout[i];
      if (!lay) return;
      const isHover = i === hovered;

      if (isHover) {
        // Cobalt-tinted hover band with a cobalt left keyline.
        ctx.fillStyle = rgbaOf(SCR.accent, 0.12);
        ctx.fillRect(d.hlX, lay.y0, d.hlW, lay.y1 - lay.y0);
        ctx.fillStyle = SCR.accent;
        ctx.fillRect(d.hlX, lay.y0, Math.max(3, 4 * d.scale), lay.y1 - lay.y0);
      }
      // Caret triangle on the hovered row.
      if (isHover) {
        ctx.fillStyle = SCR.accent;
        const cyc = lay.labelY + d.labelFont * 0.42;
        const s = d.caretFont * 0.42;
        ctx.beginPath();
        ctx.moveTo(d.caretX, cyc - s);
        ctx.lineTo(d.caretX + s * 1.2, cyc);
        ctx.lineTo(d.caretX, cyc + s);
        ctx.closePath();
        ctx.fill();
      }

      ctx.font = `600 ${d.labelFont}px ${SANS}`;
      ctx.fillStyle = isHover ? SCR.accent : SCR.ink;
      ctx.fillText(row.label.slice(0, 26), d.labelX, lay.labelY);

      if (row.sub) {
        ctx.font = `${d.subFont}px ${SANS}`;
        ctx.fillStyle = SCR.inkSoft;
        ctx.fillText(row.sub.slice(0, 40), d.labelX, lay.subY);
      }
    });

    this.crtOverlay();
  }

  /**
   * The boot 'loading' screen — same phosphor palette / scanlines / flicker as
   * the terminal + menu modes, laid out inside the same safe rect (the screen
   * overfills the viewport in the loading pose). A blocky ASCII-style progress
   * bar eases toward real progress; a cycling lab task line sells the busywork.
   */
  private drawLoading(time: number): void {
    const ctx = this.ctx;
    const rect = this.menuSafeRect ?? { x0: 46, y0: 46, x1: W - 46, y1: H - 46 };
    const cx = (rect.x0 + rect.x1) / 2;
    const availW = rect.x1 - rect.x0;

    // Cream multimedia-UI bed (matches the menu it flips to).
    ctx.fillStyle = SCR.bed;
    ctx.fillRect(0, 0, W, H);

    // Serif "DESK-16" masthead + a small-caps subtitle, cobalt rule beneath.
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.font = `bold 42px ${SERIF}`;
    ctx.fillStyle = SCR.ink;
    ctx.fillText('DESK-16', cx, rect.y0 - 4);
    ctx.font = `600 15px ${SANS}`;
    ctx.fillStyle = SCR.inkSoft;
    ctx.fillText('A N   E D U C A T I O N A L   D E S K', cx, rect.y0 + 46);
    ctx.fillStyle = SCR.accent;
    ctx.fillRect(rect.x0, rect.y0 + 70, availW, 3);

    // Segmented progress bar: filled cells cycle through the vivid palette so
    // the loader reads as a cheerful CD-ROM edutainment bar.
    const palette = [SCR.accent, SCR.red, SCR.yellow, SCR.teal, SCR.purple];
    const cells = 26;
    const pct = this.loadingDisplay;
    const filled = Math.round(pct * cells);
    const barY = (rect.y0 + rect.y1) / 2 - 16;
    const barH = 38;
    const cellGap = 4;
    const cellW = (availW - cellGap * (cells - 1)) / cells;
    for (let i = 0; i < cells; i++) {
      const x = rect.x0 + i * (cellW + cellGap);
      if (i < filled) {
        ctx.fillStyle = palette[i % palette.length];
        ctx.fillRect(x, barY, cellW, barH);
      } else {
        ctx.strokeStyle = rgbaOf(SCR.ink, 0.22);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 0.75, barY + 0.75, cellW - 1.5, barH - 1.5);
      }
    }

    // Percentage readout under the bar (serif figures).
    ctx.font = `bold 27px ${SERIF}`;
    ctx.fillStyle = SCR.ink;
    ctx.fillText(`${Math.floor(pct * 100)}%`, cx, barY + barH + 16);

    // Cycling wonder-flavored task line + a blinking cobalt tick.
    ctx.font = `18px ${SANS}`;
    ctx.fillStyle = SCR.inkSoft;
    const task = ScreenSurface.LOAD_TASKS[this.loadTaskIndex] ?? '';
    const blink = Math.sin(time * 4) > 0 || prefersReducedMotion() ? '_' : ' ';
    ctx.fillText(`${task}…${blink}`, cx, barY + barH + 56);

    this.crtOverlay();
  }

  /**
   * Animated static with occasional tear bands. Round 24: softened to a LIGHT
   * palette — a pale cream base with translucent noise over it, so the
   * menu↔desk cut reads as a gentle shimmer, not a harsh black-and-white blast.
   */
  private drawStatic(time: number): void {
    const ctx = this.ctx;
    // Pale base so the noise reads light, not dark.
    ctx.fillStyle = '#e7e1d0';
    ctx.fillRect(0, 0, W, H);
    // Cycle 2–3 pre-baked noise tiles at reduced opacity so the field crawls
    // gently over the cream base.
    const tile = this.noiseTiles[Math.floor(time * 24) % this.noiseTiles.length];
    if (tile) {
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.drawImage(tile, 0, 0, W, H);
      ctx.restore();
    }
    // A couple of soft horizontal tear bands (cobalt-tinted light + faint dark).
    const bands = 2 + (Math.floor(time * 13) % 2);
    for (let b = 0; b < bands; b++) {
      const by = (Math.sin(time * 30 + b * 2.1) * 0.5 + 0.5) * H;
      const bh = 6 + ((Math.floor(time * 50 + b * 17) % 5) * 4);
      ctx.fillStyle = b % 2 ? 'rgba(255,255,255,0.55)' : rgbaOf(SCR.accent, 0.14);
      ctx.fillRect(0, by, W, bh);
    }
    this.crtOverlay();
  }

  /**
   * Shared scanline + vignette pass. Round 24: it's still a CRT, but on a cream
   * bed the scanlines are barely there and the vignette is a soft edge shade —
   * a hint of glass, not a moody tube.
   */
  private crtOverlay(): void {
    const ctx = this.ctx;
    ctx.fillStyle = rgbaOf(SCR.ink, 0.045);
    for (let sy = 0; sy < H; sy += 4) ctx.fillRect(0, sy, W, 2);
    const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.82);
    v.addColorStop(0, rgbaOf(SCR.ink, 0));
    v.addColorStop(1, rgbaOf(SCR.ink, 0.14));
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
  }

  /** Pre-bake three coarse noise tiles (cheaper than per-frame ImageData). */
  private buildNoiseTiles(): void {
    const TW = 256;
    const TH = 192;
    for (let t = 0; t < 3; t++) {
      const c = document.createElement('canvas');
      c.width = TW;
      c.height = TH;
      const g = c.getContext('2d')!;
      const img = g.createImageData(TW, TH);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = (Math.random() * 255) | 0;
        img.data[i] = n;
        img.data[i + 1] = n;
        img.data[i + 2] = n;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      this.noiseTiles.push(c);
    }
  }
}

function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** FNV-1a string hash — exported so the eyepiece view can seed the same patterns. */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic PRNG — exported alongside hashString for the eyepiece fallback. */
export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
