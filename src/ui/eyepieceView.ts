/**
 * ══════════════════════════════════════════════════════════════════
 * FIRST-PERSON EYEPIECE VIEW (Round 21)
 * ══════════════════════════════════════════════════════════════════
 * Clicking the microscope's EYEPIECE with a slide scoped opens this immersive
 * DOM overlay: a black surround with a large circular viewport showing the
 * slide's full-color `scope.image` (or the procedural specimen rendered to a
 * canvas for imageless slides — the feature always works).
 *
 * Controls: wheel zoom (1×–5×, centered on the cursor), +/− buttons, drag to
 * pan (clamped to the content bounds), Reset, close via ×/ESC/clicking the
 * surround. While a lazy-loaded image is still in flight a phosphor-style
 * "DEVELOPING…" shimmer fills the circle.
 *
 * The camera choreography (ease to the eyepiece, ease back) is the caller's
 * job (bootGame wires renderer.enterEyepiece/leaveEyepiece around open/close).
 * Reduced motion: the overlay skips its fades (CSS handles the transitions).
 */
import { hashString, mulberry32 } from '../render/three/ScreenSurface';
import { prefersReducedMotion } from '../animation/reducedMotion';

const ZOOM_MIN = 1;
const ZOOM_MAX = 10;

export interface EyepieceContent {
  /** Caption, e.g. "Slide B". */
  title: string;
  /** Secondary caption, e.g. the slide's reading. */
  caption?: string;
  /** Resolves to the full-color image URL (null → procedural fallback). */
  imagePromise?: Promise<string | null>;
  /** Procedural fallback seed + pattern family (matches the CRT feed). */
  seed: string;
  pattern: number;
}

export class EyepieceView {
  private root: HTMLDivElement;
  private circle: HTMLDivElement;
  private content: HTMLDivElement;
  private img: HTMLImageElement;
  private fallbackCanvas: HTMLCanvasElement;
  private shimmer: HTMLDivElement;
  private captionEl: HTMLDivElement;
  private objectiveButtons: HTMLButtonElement[] = [];
  private openFlag = false;
  private returnFocus: HTMLElement | null = null;
  private onCloseCb: (() => void) | null = null;
  /** Monotonic token so a stale image load can't paint an old slide. */
  private openToken = 0;

  // Pan/zoom state (content px, transform: translate(pan) scale(zoom)).
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private dragging = false;
  private dragStart = { x: 0, y: 0, panX: 0, panY: 0 };

  constructor(host: HTMLElement, onRequestClose: () => void) {
    this.root = document.createElement('div');
    this.root.className = 'eyepiece-overlay';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Microscope eyepiece view');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.inert = true;
    this.root.innerHTML =
      '<div class="eyepiece-circle">' +
      '<div class="eyepiece-content"></div>' +
      '<div class="eyepiece-shimmer">DEVELOPING…</div>' +
      '<div class="eyepiece-vignette"></div>' +
      '</div>' +
      '<div class="eyepiece-caption"></div>' +
      '<div class="eyepiece-objectives" role="group" aria-label="Objective magnification">' +
      '<span class="objective-label">OBJECTIVE</span>' +
      '<button class="objective-btn active" data-zoom="1" aria-pressed="true">4×</button>' +
      '<button class="objective-btn" data-zoom="2.5" aria-pressed="false">10×</button>' +
      '<button class="objective-btn" data-zoom="10" aria-pressed="false">40×</button>' +
      '</div>' +
      '<div class="eyepiece-controls">' +
      '<button class="focus-knob" data-act="out" aria-label="Fine focus out"><span></span>−</button>' +
      '<span class="focus-label">FINE FOCUS</span>' +
      '<button class="focus-knob" data-act="in" aria-label="Fine focus in"><span></span>+</button>' +
      '<button class="hud-btn eyepiece-btn" data-act="reset">Center</button>' +
      '</div>' +
      '<button class="hud-btn eyepiece-close" aria-label="Close eyepiece view">×</button>';
    host.appendChild(this.root);

    this.circle = this.root.querySelector('.eyepiece-circle') as HTMLDivElement;
    this.content = this.root.querySelector('.eyepiece-content') as HTMLDivElement;
    this.shimmer = this.root.querySelector('.eyepiece-shimmer') as HTMLDivElement;
    this.captionEl = this.root.querySelector('.eyepiece-caption') as HTMLDivElement;

    this.img = document.createElement('img');
    this.img.className = 'eyepiece-img';
    this.img.alt = '';
    this.img.draggable = false;
    this.fallbackCanvas = document.createElement('canvas');
    this.fallbackCanvas.className = 'eyepiece-img';
    this.content.append(this.img, this.fallbackCanvas);

    // ── wiring ──
    this.root.addEventListener('click', (e) => {
      // Clicking the black surround (not the circle/controls) closes.
      if (e.target === this.root) this.requestClose();
    });
    (this.root.querySelector('.eyepiece-close') as HTMLButtonElement).addEventListener('click', () =>
      this.requestClose(),
    );
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('.eyepiece-btn')) {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'reset') this.resetView();
        else this.zoomAt(act === 'in' ? 1.35 : 1 / 1.35, 0, 0);
      });
    }
    this.objectiveButtons = [...this.root.querySelectorAll<HTMLButtonElement>('.objective-btn')];
    for (const btn of this.objectiveButtons) {
      btn.addEventListener('click', () => this.setZoom(Number(btn.dataset.zoom ?? 1)));
    }
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('.focus-knob')) {
      btn.addEventListener('click', () => this.zoomAt(btn.dataset.act === 'in' ? 1.15 : 1 / 1.15, 0, 0));
    }
    this.circle.addEventListener('wheel', this.onWheel, { passive: false });
    this.circle.addEventListener('pointerdown', this.onDown);
    this.circle.addEventListener('pointermove', this.onMove);
    this.circle.addEventListener('pointerup', this.onUp);
    this.circle.addEventListener('pointercancel', this.onUp);
    addEventListener('keydown', this.onKey);

    this.onCloseCb = onRequestClose;
  }

  dispose(): void {
    removeEventListener('keydown', this.onKey);
    this.root.remove();
  }

  get isOpen(): boolean {
    return this.openFlag;
  }

  /** Fade the overlay in and show the slide (image or procedural fallback). */
  open(content: EyepieceContent): void {
    this.openFlag = true;
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root.inert = false;
    this.root.setAttribute('aria-hidden', 'false');
    const token = ++this.openToken;
    this.resetView();
    this.captionEl.textContent = content.caption
      ? `${content.title} · ${content.caption}`
      : content.title;

    // Start on the procedural fallback; swap to the image when (if) it lands.
    this.drawFallback(content.seed, content.pattern);
    this.img.style.display = 'none';
    this.fallbackCanvas.style.display = '';

    if (content.imagePromise) {
      this.shimmer.classList.add('show'); // "DEVELOPING…" while in flight
      void content.imagePromise
        .then((url) => {
          if (token !== this.openToken) return; // view moved on
          this.shimmer.classList.remove('show');
          if (!url) return; // no image → the fallback stays
          this.img.onload = () => {
            if (token !== this.openToken) return;
            this.fallbackCanvas.style.display = 'none';
            this.img.style.display = '';
          };
          this.img.src = url;
        })
        .catch(() => {
          if (token === this.openToken) this.shimmer.classList.remove('show');
        });
    } else {
      this.shimmer.classList.remove('show');
    }

    this.root.classList.add('open');
    if (prefersReducedMotion()) this.root.classList.add('instant');
    else this.root.classList.remove('instant');
    (this.root.querySelector('.eyepiece-close') as HTMLButtonElement).focus({ preventScroll: true });
  }

  /** Fade out (the caller runs the camera ease-back around this). */
  close(): void {
    this.openFlag = false;
    this.openToken++;
    this.root.classList.remove('open');
    this.root.inert = true;
    this.root.setAttribute('aria-hidden', 'true');
    this.returnFocus?.focus({ preventScroll: true });
    this.returnFocus = null;
  }

  private requestClose(): void {
    if (!this.openFlag) return;
    this.onCloseCb?.();
  }

  // ── pan / zoom ─────────────────────────────────────────────────────

  private resetView(): void {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
    this.syncObjectiveButtons();
  }

  private setZoom(zoom: number): void {
    this.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
    this.syncObjectiveButtons();
  }

  private syncObjectiveButtons(): void {
    for (const btn of this.objectiveButtons) {
      const active = Math.abs(Number(btn.dataset.zoom) - this.zoom) < 0.05;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  /** Zoom by `factor`, keeping the point at (cx, cy) — circle-center-relative px — fixed. */
  private zoomAt(factor: number, cx: number, cy: number): void {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.zoom * factor));
    const k = next / this.zoom;
    // Keep the cursor point stationary: p' = p ⇒ pan' = p - (p - pan) * k.
    this.panX = cx - (cx - this.panX) * k;
    this.panY = cy - (cy - this.panY) * k;
    this.zoom = next;
    this.clampPan();
    this.applyTransform();
    this.syncObjectiveButtons();
  }

  /** Content is a D×D square cover-fit inside the circle: |pan| ≤ D(zoom−1)/2. */
  private clampPan(): void {
    const d = this.circle.clientWidth || 1;
    const max = (d * (this.zoom - 1)) / 2;
    this.panX = Math.min(max, Math.max(-max, this.panX));
    this.panY = Math.min(max, Math.max(-max, this.panY));
  }

  private applyTransform(): void {
    this.content.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
  }

  /** Pointer position relative to the circle CENTER (the transform origin). */
  private circlePoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.circle.getBoundingClientRect();
    return { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const p = this.circlePoint(e);
    this.zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, p.x, p.y);
  };

  private onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.dragStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    this.circle.setPointerCapture(e.pointerId);
    this.circle.classList.add('grabbing');
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.panX = this.dragStart.panX + (e.clientX - this.dragStart.x);
    this.panY = this.dragStart.panY + (e.clientY - this.dragStart.y);
    this.clampPan();
    this.applyTransform();
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    this.circle.classList.remove('grabbing');
    try {
      this.circle.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
  };

  private onKey = (e: KeyboardEvent): void => {
    if (!this.openFlag) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.requestClose();
      return;
    }
    if (e.key === 'Tab') {
      const focusable = [...this.root.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  // ── procedural fallback (imageless slides) ────────────────────────

  /**
   * Draw the SAME pattern families as the CRT feed (seeded identically via the
   * shared hashString/mulberry32) at high resolution, in the phosphor green —
   * the eyepiece fallback reads as "the CRT feed, magnified".
   */
  private drawFallback(seed: string, pattern: number): void {
    const S = 1024;
    const c = this.fallbackCanvas;
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#14301c';
    ctx.fillRect(0, 0, S, S);

    const rand = mulberry32(hashString(seed));
    // Dim tissue patches under every pattern.
    for (let i = 0; i < 14; i++) {
      const px = rand() * S;
      const py = rand() * S;
      const pr = S * (0.08 + rand() * 0.16);
      const g = ctx.createRadialGradient(px, py, 0, px, py, pr);
      g.addColorStop(0, `rgba(110, 220, 140, ${0.1 + rand() * 0.08})`);
      g.addColorStop(1, 'rgba(110, 220, 140, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
    }

    const ink = (a: number) => `rgba(150, 255, 175, ${a})`;
    const k = S / 260; // scale vs the CRT's 130-radius feed
    switch (pattern % 4) {
      case 0: // scattered nuclei
        for (let i = 0; i < 140; i++) {
          ctx.fillStyle = ink(0.25 + rand() * 0.4);
          ctx.beginPath();
          ctx.ellipse(rand() * S, rand() * S, (4 + rand() * 9) * k, (4 + rand() * 9) * k, rand() * Math.PI, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      case 1: // wavy fibers
        ctx.lineWidth = 2.5 * k;
        for (let i = 0; i < 44; i++) {
          ctx.strokeStyle = ink(0.2 + rand() * 0.35);
          const y0 = rand() * S;
          const amp = (6 + rand() * 14) * k;
          ctx.beginPath();
          for (let x = 0; x <= S; x += 16) {
            const y = y0 + Math.sin((x + rand() * 40) / ((16 + rand() * 10) * k)) * amp;
            x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        break;
      case 2: // rosettes
        for (let i = 0; i < 48; i++) {
          const px = rand() * S;
          const py = rand() * S;
          const rr = (8 + rand() * 16) * k;
          ctx.strokeStyle = ink(0.3 + rand() * 0.3);
          ctx.lineWidth = 3 * k;
          ctx.beginPath();
          ctx.arc(px, py, rr, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = ink(0.45);
          ctx.beginPath();
          ctx.arc(px, py, 3 * k, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      case 3: // dense fine dots
        for (let i = 0; i < 700; i++) {
          ctx.fillStyle = ink(0.15 + rand() * 0.35);
          ctx.beginPath();
          ctx.arc(rand() * S, rand() * S, (1.2 + rand() * 2.6) * k, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
    }
  }
}
