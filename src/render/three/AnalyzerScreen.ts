/**
 * The TUBE ANALYZER's tiny front-panel display — a ~160×96 canvas used as a
 * THREE.CanvasTexture on the device's mini screen plane. It is its OWN little
 * device look (not the big phosphor CRT): a dark bezel with a compact amber/green
 * dot-matrix readout.
 *
 * Three states, driven by the renderer's analyzer state machine:
 *   idle → a faint "READY" prompt (dim green)
 *   busy → an amber "ANALYZING" line with a marching progress ticker
 *   done → green header + the tube's readout lines, TYPED OUT one char at a time
 *
 * Everything is procedural — the repo ships no assets. Reduced motion is handled
 * by the renderer (it can jump the typewriter to the end).
 */
import * as THREE from 'three';
import { THEME_DEFAULTS, type ThemeSettings } from '../../content/sceneLayout';

const W = 160;
const H = 96;

/**
 * Utopian Scholastic mini-screen palette (Round 24) — the same cream + accent
 * family as the big CRT, just tiny. THEME-DRIVEN (bed/ink/accent + fonts read
 * the layout `theme` block via setTheme; live-tunable in Layout Mode's Colors
 * section). Sunny yellow while working stays fixed. Module-level on purpose —
 * one global voice, same rationale as ScreenSurface.
 */
const PAL = {
  bed: THEME_DEFAULTS.screenBg,
  ink: THEME_DEFAULTS.screenInk,
  inkSoft: 'rgba(51, 45, 64, 0.72)',
  accent: THEME_DEFAULTS.screenAccent,
};
const YELLOW = '232, 168, 12';
let SERIF = THEME_DEFAULTS.fontDisplay;
let SANS = THEME_DEFAULTS.fontSans;

/** '#rrggbb' → 'rgba(r, g, b, a)'. */
function rgbaOf(hex: string, alpha: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Push the layout theme into the mini-screen palette + font voices. */
export function applyAnalyzerScreenTheme(t: ThemeSettings): void {
  PAL.bed = t.screenBg;
  PAL.ink = t.screenInk;
  PAL.inkSoft = rgbaOf(t.screenInk, 0.72);
  PAL.accent = t.screenAccent;
  SERIF = t.fontDisplay;
  SANS = t.fontSans;
}

type AnalyzerState = 'idle' | 'busy' | 'done';

export class AnalyzerScreen {
  readonly texture: THREE.CanvasTexture;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private state: AnalyzerState = 'idle';
  private lines: string[] = [];
  /** Typed-character budget across all lines (advances during 'done'). */
  private typed = 0;
  private tickPhase = 0;
  private dirty = true;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.draw();
  }

  setState(state: AnalyzerState): void {
    if (this.state === state) return;
    this.state = state;
    if (state !== 'done') this.lines = [];
    if (state !== 'done') this.typed = 0;
    this.dirty = true;
  }

  /** Apply the layout theme (shared mini-screen palette + fonts) and repaint. */
  setTheme(t: ThemeSettings): void {
    applyAnalyzerScreenTheme(t);
    this.dirty = true;
  }

  /** Provide the readout lines to type out (call right as state → 'done'). */
  setLines(lines: string[]): void {
    this.lines = lines.slice(0, 4);
    this.typed = 0;
    this.dirty = true;
  }

  /** DEV/test: reveal the full readout immediately (skips the typewriter). */
  revealNow(): void {
    this.typed = this.totalChars();
    this.dirty = true;
  }

  private totalChars(): number {
    return this.lines.reduce((n, l) => n + l.length, 0);
  }

  update(dt: number, reducedMotion: boolean): void {
    if (this.state === 'busy') {
      this.tickPhase += dt;
      this.dirty = true;
    } else if (this.state === 'done') {
      const total = this.totalChars();
      if (this.typed < total) {
        this.typed = reducedMotion ? total : Math.min(total, this.typed + dt * 26);
        this.dirty = true;
      }
    }
    if (this.dirty) {
      this.draw();
      this.dirty = false;
    }
  }

  private draw(): void {
    const ctx = this.ctx;
    // Thin cobalt device frame around a cream screen bed.
    ctx.fillStyle = PAL.accent;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = PAL.bed;
    ctx.fillRect(3, 3, W - 6, H - 6);

    if (this.state === 'idle') this.drawIdle();
    else if (this.state === 'busy') this.drawBusy();
    else this.drawDone();

    // Barely-there scanlines for a hint of little-device glass.
    ctx.fillStyle = rgbaOf(PAL.ink, 0.05);
    for (let y = 5; y < H - 4; y += 3) ctx.fillRect(4, y, W - 8, 1);

    this.texture.needsUpdate = true;
  }

  private drawIdle(): void {
    const ctx = this.ctx;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold 16px ${SERIF}`;
    ctx.fillStyle = PAL.ink;
    ctx.fillText('READY', W / 2, H / 2 - 6);
    ctx.font = `10px ${SANS}`;
    ctx.fillStyle = PAL.inkSoft;
    ctx.fillText('insert tube', W / 2, H / 2 + 14);
  }

  private drawBusy(): void {
    const ctx = this.ctx;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `600 13px ${SANS}`;
    ctx.fillStyle = `rgba(${YELLOW}, 1)`;
    ctx.fillText('ANALYZING', 12, 15);

    // Marching progress ticker (a row of blocks that fills + wraps), cobalt.
    const cells = 12;
    const lit = Math.floor(this.tickPhase * 7) % (cells + 1);
    const x0 = 12;
    const y = 48;
    const cw = (W - 24 - (cells - 1) * 2) / cells;
    for (let i = 0; i < cells; i++) {
      const x = x0 + i * (cw + 2);
      if (i < lit) {
        ctx.fillStyle = rgbaOf(PAL.accent, 0.95);
        ctx.fillRect(x, y, cw, 14);
      } else {
        ctx.strokeStyle = rgbaOf(PAL.accent, 0.3);
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, 13);
      }
    }
    // Blinking dots after the header.
    const dots = 1 + (Math.floor(this.tickPhase * 3) % 3);
    ctx.font = `600 13px ${SANS}`;
    ctx.fillStyle = `rgba(${YELLOW}, 0.85)`;
    ctx.fillText('.'.repeat(dots), 104, 15);
  }

  private drawDone(): void {
    const ctx = this.ctx;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `bold 13px ${SERIF}`;
    ctx.fillStyle = PAL.ink;
    ctx.fillText('RESULT', 12, 9);
    ctx.fillStyle = rgbaOf(PAL.accent, 0.9);
    ctx.fillRect(12, 27, W - 24, 1.5);

    // Type the lines out: distribute the typed budget across the lines.
    let budget = Math.floor(this.typed);
    let y = 34;
    ctx.font = `12px ${SANS}`;
    ctx.fillStyle = PAL.inkSoft;
    for (const line of this.lines) {
      const shown = Math.max(0, Math.min(line.length, budget));
      ctx.fillText(line.slice(0, shown), 12, y);
      budget -= line.length;
      y += 15;
      if (y > H - 12) break;
    }
    // Cursor block while still typing.
    if (this.typed < this.totalChars() && Math.floor(this.typed) % 2 === 0) {
      // (a soft blink handled by the fractional typed value)
    }
  }
}
