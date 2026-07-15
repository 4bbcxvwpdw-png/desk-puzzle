/**
 * ══════════════════════════════════════════════════════════════════
 * DEV: Show-all-bubbles edit layer (Puzzle Creator preview)
 * ══════════════════════════════════════════════════════════════════
 * Renders ONE speech bubble per puzzle item over the live preview pane, each
 * anchored to its 3D item via `instance.renderer.itemScreenAnchor(id)` in a rAF
 * loop. Every bubble is directly editable:
 *   · contenteditable title + text  → writes item.info.title / .text
 *   · a right-edge drag handle       → sets item.info.widthPx (clamp 160–520)
 *   · a bottom-edge drag handle      → sets item.info.heightPx (clamp 60–500)
 *   · a bottom-right corner handle   → sets BOTH width + height at once
 *   · a grip bar on the image        → sets item.info.imageHpx (clamp 60–900)
 * The editor also pushes form-field edits back here live via updateFromForm()
 * (the reverse direction), so the form ↔ bubble handles ↔ game bubble all stay
 * in sync without a preview rebuild.
 * All edits go straight into the draft + the matching editor form input WITHOUT
 * rebuilding the running preview instance — bubble content is cosmetic to a game
 * already on screen (it reads item.info live on next hover).
 *
 * Slides are included and show their REAL info (authoring view) with a footnote
 * that they are microscope-only in the actual game.
 *
 * This is a dev-only module, dynamic-imported by puzzleEditor.ts, so it never
 * ships in a production bundle.
 */
import { DESK_SET, UI_DEFAULTS } from '../content/sceneLayout';
import { sanitizeHtml, withBreaks } from '../content/sanitizeHtml';
import type { PuzzleCase } from '../content/types';
import type { GameInstance } from '../game/bootGame';

const WIDTH_MIN = 160;
const WIDTH_MAX = 520;
const HEIGHT_MIN = 60;
const HEIGHT_MAX = 500;
const IMGH_MIN = 60;
const IMGH_MAX = 900;

type BubbleField = 'title' | 'text' | 'widthPx' | 'heightPx' | 'imageHpx';

export interface BubbleEditHooks {
  /** The current running preview instance (null while it is torn down). */
  getInstance(): GameInstance | null;
  /** The live draft being authored. */
  getDraft(): PuzzleCase;
  /**
   * Write one bubble field into the draft + the matching editor form input and
   * autosave — WITHOUT triggering a preview rebuild.
   */
  onField(itemId: string, field: BubbleField, value: string | number | undefined): void;
}

interface BubbleEntry {
  el: HTMLElement;
  captionEl: HTMLElement;
  titleEl: HTMLElement;
  textEl: HTMLElement;
  imageEl: HTMLImageElement;
  imageWrap: HTMLElement;
  itemId: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class BubbleEditLayer {
  private container: HTMLElement;
  private hooks: BubbleEditHooks;
  private entries = new Map<string, BubbleEntry>();
  private rafId = 0;

  private defaultWidth = DESK_SET.ui?.bubbleMaxWidthPx ?? UI_DEFAULTS.bubbleMaxWidthPx;
  private defaultImgH = DESK_SET.ui?.bubbleImageMaxHpx ?? UI_DEFAULTS.bubbleImageMaxHpx;

  constructor(hooks: BubbleEditHooks) {
    this.hooks = hooks;
    this.container = document.createElement('div');
    this.container.className = 'bubble-edit-layer';
    document.body.appendChild(this.container);
    this.build();
    const loop = (): void => {
      this.position();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  /** Read access for verification (id → bubble element). */
  get bubbles(): Map<string, BubbleEntry> {
    return this.entries;
  }

  dispose(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.container.remove();
    this.entries.clear();
  }

  // ── build one bubble per draft item ────────────────────────────────
  private build(): void {
    const draft = this.hooks.getDraft();
    const rackIds = draft.items.filter((i) => i.zone === 'rack').map((i) => i.id);
    for (const item of draft.items) {
      const hasImage = !!item.info?.image;
      const el = document.createElement('div');
      el.className = `info-bubble edit-bubble show${hasImage ? ' image-bubble' : ''}`;
      el.dataset.item = item.id;
      const widthPx = item.info?.widthPx ?? this.defaultWidth;
      // widthPx still drives the (ignored-in-game) width handle for two-way sync;
      // the .image-bubble CSS overrides the visible width to wrap the image.
      el.style.width = `${widthPx}px`;
      el.style.maxWidth = `${widthPx}px`;
      // min-height floor (content still grows past it — never clips text).
      if (item.info?.heightPx) el.style.minHeight = `${item.info.heightPx}px`;

      const titleEl = document.createElement('div');
      titleEl.className = 'ib-title';
      titleEl.contentEditable = 'true';
      titleEl.spellcheck = false;
      titleEl.dataset.placeholder = item.label || 'title';
      titleEl.innerHTML = sanitizeHtml(withBreaks(item.info?.title ?? ''));

      const textEl = document.createElement('div');
      textEl.className = 'ib-text';
      textEl.contentEditable = 'true';
      textEl.spellcheck = false;
      textEl.dataset.placeholder = 'fact / hint';
      textEl.innerHTML = sanitizeHtml(withBreaks(item.info?.text ?? ''));

      const captionEl = document.createElement('div');
      captionEl.className = 'ib-caption';
      captionEl.append(titleEl, textEl);

      const imageWrap = document.createElement('div');
      imageWrap.className = 'eb-image-wrap';
      const imageEl = document.createElement('img');
      imageEl.className = 'ib-image';
      imageEl.alt = '';
      const imgHandle = document.createElement('div');
      imgHandle.className = 'eb-img-handle';
      imageWrap.append(imageEl, imgHandle);
      const imgH = item.info?.imageHpx ?? this.defaultImgH;
      this.applyImageSizing(imageEl, captionEl, hasImage, imgH);
      if (item.info?.image) {
        imageEl.src = item.info.image;
        imageEl.onerror = () => (imageWrap.style.display = 'none');
      } else {
        imageWrap.style.display = 'none';
      }

      const widthHandle = document.createElement('div');
      widthHandle.className = 'eb-width-handle';
      widthHandle.title = 'drag: bubble width (ignored for image bubbles)';
      const heightHandle = document.createElement('div');
      heightHandle.className = 'eb-height-handle';
      heightHandle.title = 'drag: bubble height';
      const cornerHandle = document.createElement('div');
      cornerHandle.className = 'eb-corner-handle';
      cornerHandle.title = 'drag: width + height';

      // Image FIRST (dominant), then the caption beneath — matches the game.
      el.append(imageWrap, captionEl, widthHandle, heightHandle, cornerHandle);

      if (item.zone === 'rack') {
        const foot = document.createElement('div');
        foot.className = 'eb-foot';
        const letter = 'ABCDEF'[rackIds.indexOf(item.id)] ?? '?';
        foot.textContent = `Slide ${letter} · hidden in game — microscope only`;
        el.appendChild(foot);
      }

      // ── editing wires ──
      const readAndStore = (node: HTMLElement, field: 'title' | 'text'): void => {
        const clean = sanitizeHtml(node.innerHTML).trim();
        this.hooks.onField(item.id, field, clean || undefined);
      };
      titleEl.addEventListener('input', () => readAndStore(titleEl, 'title'));
      textEl.addEventListener('input', () => readAndStore(textEl, 'text'));
      // Keep clicks/keys inside the bubble from reaching the scene/menu behind.
      el.addEventListener('pointerdown', (e) => e.stopPropagation());

      this.wireWidthDrag(el, widthHandle, item.id);
      this.wireHeightDrag(el, heightHandle, item.id);
      this.wireCornerDrag(el, cornerHandle, item.id);
      this.wireImageDrag(imageEl, imgHandle, item.id);

      this.container.appendChild(el);
      this.entries.set(item.id, { el, captionEl, titleEl, textEl, imageEl, imageWrap, itemId: item.id });
    }
  }

  /**
   * Size the image + caption for the current mode. Image bubbles use the image's
   * ACTUAL height (width auto, natural aspect) and cap the caption to the image's
   * rendered width; text bubbles keep the old max-height thumbnail behavior.
   */
  private applyImageSizing(
    img: HTMLImageElement,
    caption: HTMLElement,
    isImage: boolean,
    imgH: number,
  ): void {
    if (isImage) {
      img.style.maxHeight = 'none';
      img.style.maxWidth = 'none';
      img.style.width = 'auto';
      img.style.height = `${imgH}px`;
      const capToImage = (): void => {
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        if (nw > 0 && nh > 0) caption.style.maxWidth = `${Math.round(imgH * (nw / nh))}px`;
      };
      if (img.complete && img.naturalWidth) capToImage();
      else img.addEventListener('load', capToImage, { once: true });
    } else {
      img.style.height = '';
      img.style.width = '';
      img.style.maxWidth = '';
      img.style.maxHeight = `${imgH}px`;
      caption.style.maxWidth = '';
    }
  }

  // ── drag: bubble width (right edge) ────────────────────────────────
  private wireWidthDrag(el: HTMLElement, handle: HTMLElement, itemId: string): void {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startW = el.getBoundingClientRect().width;
      const move = (ev: PointerEvent): void => {
        this.applyWidth(el, itemId, startW + (ev.clientX - startX));
      };
      const up = (ev: PointerEvent): void => {
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  private applyWidth(el: HTMLElement, itemId: string, raw: number): number {
    const w = Math.round(clamp(raw, WIDTH_MIN, WIDTH_MAX));
    el.style.width = `${w}px`;
    el.style.maxWidth = `${w}px`;
    this.hooks.onField(itemId, 'widthPx', w);
    return w;
  }

  // ── drag: bubble height (bottom edge; min-height, never clips) ──────
  private wireHeightDrag(el: HTMLElement, handle: HTMLElement, itemId: string): void {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const startY = e.clientY;
      const startH = el.getBoundingClientRect().height;
      const move = (ev: PointerEvent): void => {
        this.applyHeight(el, itemId, startH + (ev.clientY - startY));
      };
      const up = (ev: PointerEvent): void => {
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  private applyHeight(el: HTMLElement, itemId: string, raw: number): number {
    const h = Math.round(clamp(raw, HEIGHT_MIN, HEIGHT_MAX));
    el.style.minHeight = `${h}px`;
    this.hooks.onField(itemId, 'heightPx', h);
    return h;
  }

  // ── drag: bottom-right corner (width + height together) ─────────────
  private wireCornerDrag(el: HTMLElement, handle: HTMLElement, itemId: string): void {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = el.getBoundingClientRect();
      const startW = rect.width;
      const startH = rect.height;
      const move = (ev: PointerEvent): void => {
        this.applyWidth(el, itemId, startW + (ev.clientX - startX));
        this.applyHeight(el, itemId, startH + (ev.clientY - startY));
      };
      const up = (ev: PointerEvent): void => {
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  // ── drag: image height (bottom edge) ───────────────────────────────
  private wireImageDrag(img: HTMLImageElement, handle: HTMLElement, itemId: string): void {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const startY = e.clientY;
      const startH = img.getBoundingClientRect().height;
      const move = (ev: PointerEvent): void => {
        this.applyImageHpx(img, itemId, startH + (ev.clientY - startY));
      };
      const up = (ev: PointerEvent): void => {
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  private applyImageHpx(img: HTMLImageElement, itemId: string, raw: number): number {
    const h = Math.round(clamp(raw, IMGH_MIN, IMGH_MAX));
    const e = this.entries.get(itemId);
    const isImage = !!e && e.el.classList.contains('image-bubble');
    if (isImage && e) this.applyImageSizing(img, e.captionEl, true, h);
    else img.style.maxHeight = `${h}px`;
    this.hooks.onField(itemId, 'imageHpx', h);
    return h;
  }

  // ── anchor every bubble to its item (call each frame / on demand) ──
  position(): void {
    const inst = this.hooks.getInstance();
    if (!inst) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const { el, itemId } of this.entries.values()) {
      const a = inst.renderer.itemScreenAnchor(itemId);
      if (!a) {
        el.style.visibility = 'hidden';
        continue;
      }
      el.style.visibility = '';
      const bw = el.offsetWidth;
      const bh = el.offsetHeight;
      let x = a.x - bw / 2;
      let y = a.y - a.hPx / 2 - 10 - bh; // prefer above
      if (y < 8) y = a.y + a.hPx / 2 + 10; // else below
      x = clamp(x, 8, Math.max(8, vw - bw - 8));
      y = clamp(y, 8, Math.max(8, vh - bh - 8));
      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
    }
  }

  // ── programmatic hooks (verification in the throttled preview) ─────
  setTitle(itemId: string, html: string): void {
    const e = this.entries.get(itemId);
    if (!e) return;
    e.titleEl.innerHTML = sanitizeHtml(withBreaks(html));
    this.hooks.onField(itemId, 'title', sanitizeHtml(e.titleEl.innerHTML).trim() || undefined);
  }
  setText(itemId: string, html: string): void {
    const e = this.entries.get(itemId);
    if (!e) return;
    e.textEl.innerHTML = sanitizeHtml(withBreaks(html));
    this.hooks.onField(itemId, 'text', sanitizeHtml(e.textEl.innerHTML).trim() || undefined);
  }
  setWidth(itemId: string, px: number): number {
    const e = this.entries.get(itemId);
    return e ? this.applyWidth(e.el, itemId, px) : NaN;
  }
  setHeight(itemId: string, px: number): number {
    const e = this.entries.get(itemId);
    return e ? this.applyHeight(e.el, itemId, px) : NaN;
  }
  setImageHpx(itemId: string, px: number): number {
    const e = this.entries.get(itemId);
    return e ? this.applyImageHpx(e.imageEl, itemId, px) : NaN;
  }

  /**
   * Reverse sync: the editor FORM changed a field, so re-apply the draft's
   * current info to this item's live bubble (content + all sizing styles)
   * WITHOUT going back through onField (no rebuild, no write-back loop). This
   * is the fix for the imageHpx form field not updating the bubble: the layer
   * used to read info only once at build() time.
   */
  updateFromForm(itemId: string): void {
    const e = this.entries.get(itemId);
    if (!e) return;
    const item = this.hooks.getDraft().items.find((i) => i.id === itemId);
    if (!item) return;
    const info = item.info;

    const hasImage = !!info?.image;
    e.el.classList.toggle('image-bubble', hasImage);
    const w = info?.widthPx ?? this.defaultWidth;
    e.el.style.width = `${w}px`;
    e.el.style.maxWidth = `${w}px`;
    e.el.style.minHeight = info?.heightPx ? `${info.heightPx}px` : '';

    e.titleEl.innerHTML = sanitizeHtml(withBreaks(info?.title ?? ''));
    e.textEl.innerHTML = sanitizeHtml(withBreaks(info?.text ?? ''));

    this.applyImageSizing(e.imageEl, e.captionEl, hasImage, info?.imageHpx ?? this.defaultImgH);
    if (info?.image) {
      e.imageWrap.style.display = '';
      e.imageEl.onerror = () => (e.imageWrap.style.display = 'none');
      e.imageEl.src = info.image;
    } else {
      e.imageWrap.style.display = 'none';
      e.imageEl.removeAttribute('src');
    }
  }
}
