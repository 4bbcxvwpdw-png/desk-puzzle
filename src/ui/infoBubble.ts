/**
 * 2D hover INFO BUBBLE — replaces the old tiny tooltip.
 *
 * The clue objects are wordless; their identity lives here. On hover, a dwell
 * timer (ui.bubbleDelaySec, tunable in Layout Mode) runs, then a DOM speech
 * bubble appears carrying structured content ({title?, text?, image?}). Because
 * it is DOM — not a projected 3D sprite — it is immune to camera parallax.
 *
 * While shown, a rAF loop re-anchors it every frame to the item's CURRENT
 * projected position (so it tracks the hover lift + parallax), and places
 * itself smartly: above the item by default, flipping below or to a side when
 * that would clip the top bar or the viewport, always clamped inside a 12px
 * margin. A diamond tail slides along the bubble edge to keep pointing at the
 * item.
 *
 * The bubble is a pure view: it pulls the delay, the item anchor, and the
 * content through injected getters, so it knows nothing about the game or the
 * renderer directly (main.ts wires them).
 *
 * Title/text render as sanitized HTML (whitelisted <b>/<i>/<u>/<br>/… only, via
 * content/sanitizeHtml.ts) so plain puzzles look the same while authors can add
 * simple formatting. Raw newlines become <br> at render time.
 */
import { sanitizeHtml, withBreaks } from '../content/sanitizeHtml';

/** Structured content shown in the bubble. All fields optional. */
export interface BubbleContent {
  title?: string;
  text?: string;
  image?: string;
  /** Per-item max width (px) — overrides the global ui.bubbleMaxWidthPx. */
  widthPx?: number;
  /** Per-item bubble min-height (px). Applied as min-height; text never clips. */
  heightPx?: number;
  /** Per-item image max height (px) — overrides the global ui.bubbleImageMaxHpx. */
  imageHpx?: number;
}

/** Global bubble-size defaults (from ui settings), used when an item omits its own. */
export interface BubbleSizes {
  maxWidthPx: number;
  imageMaxHpx: number;
}

/** Viewport-space anchor for the hovered item (from the renderer). */
export interface BubbleAnchor {
  /** Projected item center x (viewport px). */
  x: number;
  /** Projected item center y (viewport px). */
  y: number;
  /** Item's on-screen height (px) — the bubble clears half of this. */
  hPx: number;
}

const MARGIN = 12; // viewport clamp margin
const TOP_RESERVE = 56; // keep clear of the HUD top bar
const GAP = 10; // gap between the item and the bubble

export class InfoBubble {
  private el: HTMLElement;
  private captionEl: HTMLElement;
  private titleEl: HTMLElement;
  private textEl: HTMLElement;
  private imageEl: HTMLImageElement;
  private tail: HTMLElement;

  /** True while the current bubble is an IMAGE bubble (info.image present). */
  private imageMode = false;
  /** The stored (author-requested) image height for the current show, in px. */
  private requestedImgH = 0;

  private delaySec: () => number;
  private anchorOf: (id: string) => BubbleAnchor | null;
  private contentOf: (id: string) => BubbleContent | null;
  private sizes: () => BubbleSizes;

  private hoverId: string | null = null;
  private shownId: string | null = null;
  private timer = 0;
  private rafId = 0;

  constructor(
    host: HTMLElement,
    delaySec: () => number,
    anchorOf: (id: string) => BubbleAnchor | null,
    contentOf: (id: string) => BubbleContent | null,
    sizes: () => BubbleSizes,
  ) {
    this.delaySec = delaySec;
    this.anchorOf = anchorOf;
    this.contentOf = contentOf;
    this.sizes = sizes;

    this.el = document.createElement('div');
    this.el.className = 'info-bubble';
    this.titleEl = mk('div', 'ib-title');
    this.textEl = mk('div', 'ib-text');
    // Title + text live in a caption block so an image bubble can cap the whole
    // caption to the image's width without touching the title/text rules.
    this.captionEl = mk('div', 'ib-caption');
    this.captionEl.append(this.titleEl, this.textEl);
    this.imageEl = document.createElement('img');
    this.imageEl.className = 'ib-image';
    this.imageEl.alt = '';
    this.tail = mk('div', 'bubble-tail');
    // Image FIRST, then the caption: for a text bubble the image is hidden so
    // the caption reads first; for an image bubble the image dominates on top.
    this.el.append(this.imageEl, this.captionEl, this.tail);
    host.appendChild(this.el);
  }

  /** Hover changed. Starts/cancels the dwell timer; null hides immediately. */
  setHover(id: string | null): void {
    if (id === this.hoverId) return;
    this.hoverId = id;
    clearTimeout(this.timer);
    if (!id) {
      this.hide();
      return;
    }
    // Switching directly between items: drop the old one, dwell again.
    if (this.shownId && this.shownId !== id) this.hide();
    const delay = Math.max(0, this.delaySec()) * 1000;
    this.timer = window.setTimeout(() => this.show(id), delay);
  }

  /** Hide now and cancel any pending dwell. */
  hide(): void {
    clearTimeout(this.timer);
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.shownId = null;
    this.el.classList.remove('show');
  }

  /** Tear down: cancel the dwell timer + rAF loop and remove the DOM node. */
  dispose(): void {
    this.hide();
    this.el.remove();
  }

  // ── internals ──────────────────────────────────────────────────────

  private show(id: string): void {
    const content = this.contentOf(id);
    if (!content || (!content.title && !content.text && !content.image)) return;

    // An image bubble is its own category (see ItemInfo.image): the bubble
    // wraps the image at its true height and the caption is capped to the image
    // width. A text bubble keeps the classic max-width behavior.
    const sz = this.sizes();
    this.imageMode = !!content.image;
    this.el.classList.toggle('image-bubble', this.imageMode);
    this.el.style.minHeight = content.heightPx ? `${content.heightPx}px` : '';

    if (this.imageMode) {
      // widthPx is ignored for image bubbles — the bubble sizes to the image.
      this.el.style.maxWidth = 'none';
      this.el.style.width = 'max-content';
      this.requestedImgH = content.imageHpx ?? sz.imageMaxHpx;
      this.imageEl.style.maxHeight = 'none';
      this.imageEl.style.maxWidth = 'none';
      this.imageEl.style.width = 'auto';
      this.imageEl.style.height = `${this.requestedImgH}px`;
      this.captionEl.style.maxWidth = ''; // set once the image's width is known
    } else {
      this.el.style.width = '';
      this.el.style.maxWidth = `${content.widthPx ?? sz.maxWidthPx}px`;
      this.requestedImgH = 0;
      this.imageEl.style.height = '';
      this.imageEl.style.width = '';
      this.imageEl.style.maxWidth = '';
      this.imageEl.style.maxHeight = `${content.imageHpx ?? sz.imageMaxHpx}px`;
      this.captionEl.style.maxWidth = '';
    }

    this.titleEl.innerHTML = content.title ? sanitizeHtml(withBreaks(content.title)) : '';
    this.titleEl.style.display = content.title ? '' : 'none';
    this.textEl.innerHTML = content.text ? sanitizeHtml(withBreaks(content.text)) : '';
    this.textEl.style.display = content.text ? '' : 'none';
    if (content.image) {
      this.imageEl.style.display = '';
      this.imageEl.onload = () => {
        // Cap the caption to the image's rendered width at the requested height,
        // so the caption can never widen the bubble past the image.
        const nw = this.imageEl.naturalWidth;
        const nh = this.imageEl.naturalHeight;
        if (nw > 0 && nh > 0) {
          this.captionEl.style.maxWidth = `${Math.round(this.requestedImgH * (nw / nh))}px`;
        }
      };
      this.imageEl.onerror = () => {
        // Broken image → fall back to a plain text bubble.
        this.imageEl.style.display = 'none';
        this.imageMode = false;
        this.el.classList.remove('image-bubble');
        this.el.style.width = '';
        this.el.style.maxWidth = `${content.widthPx ?? sz.maxWidthPx}px`;
        this.captionEl.style.maxWidth = '';
      };
      this.imageEl.src = content.image;
    } else {
      this.imageEl.removeAttribute('src');
      this.imageEl.style.display = 'none';
    }

    this.shownId = id;
    // Class is added synchronously here; placement follows via the rAF loop.
    this.el.classList.add('show');
    this.startTracking();
  }

  private startTracking(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    const tick = (): void => {
      this.place();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
    this.place(); // place once immediately so the first paint is anchored
  }

  private place(): void {
    const id = this.shownId;
    if (!id) return;
    const a = this.anchorOf(id);
    if (!a) return; // keep the last position if the anchor is momentarily gone

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Image bubbles: if the requested image height makes the bubble taller than
    // the available viewport (minus the top reserve + margins), shrink the image
    // for DISPLAY only — the stored imageHpx is never mutated. Measured each
    // frame so it self-corrects as the window changes.
    if (this.imageMode && this.requestedImgH > 0) {
      const maxBubbleH = vh - TOP_RESERVE - MARGIN;
      const imgClientH = this.imageEl.clientHeight || this.requestedImgH;
      const overhead = this.el.offsetHeight - imgClientH; // caption + padding
      let displayH = this.requestedImgH;
      const availImg = maxBubbleH - overhead;
      if (displayH > availImg) displayH = Math.max(40, availImg);
      if (Math.abs(displayH - imgClientH) > 1) {
        this.imageEl.style.height = `${Math.round(displayH)}px`;
      }
    }

    const bw = this.el.offsetWidth;
    const bh = this.el.offsetHeight;
    const halfH = a.hPx / 2;

    let place: 'above' | 'below' | 'left' | 'right';
    let x: number;
    let y: number;

    const aboveY = a.y - halfH - GAP - bh;
    const belowY = a.y + halfH + GAP;
    if (aboveY >= TOP_RESERVE) {
      place = 'above';
      x = a.x - bw / 2;
      y = aboveY;
    } else if (belowY + bh <= vh - MARGIN) {
      place = 'below';
      x = a.x - bw / 2;
      y = belowY;
    } else {
      // Side fallback — prefer right, else left.
      const sideGap = Math.max(GAP, a.hPx * 0.4);
      y = a.y - bh / 2;
      if (a.x + sideGap + bw <= vw - MARGIN) {
        place = 'right';
        x = a.x + sideGap;
      } else {
        place = 'left';
        x = a.x - sideGap - bw;
      }
    }

    // Clamp inside the viewport (12px margins).
    const cx = clamp(x, MARGIN, Math.max(MARGIN, vw - bw - MARGIN));
    const cy = clamp(y, MARGIN, Math.max(MARGIN, vh - bh - MARGIN));
    this.el.style.left = `${Math.round(cx)}px`;
    this.el.style.top = `${Math.round(cy)}px`;

    // Point the tail at the item, offset along the near edge.
    this.el.dataset.place = place;
    if (place === 'above' || place === 'below') {
      this.tail.style.left = `${clamp(a.x - cx, 14, Math.max(14, bw - 14))}px`;
      this.tail.style.top = place === 'above' ? '100%' : '0';
    } else {
      this.tail.style.top = `${clamp(a.y - cy, 14, Math.max(14, bh - 14))}px`;
      this.tail.style.left = place === 'left' ? '100%' : '0';
    }
  }
}

function mk(tag: string, className: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  return e;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
