/**
 * Pointer interaction: hover, click vs drag disambiguation, dragging
 * items off the desk toward the 2D staging panel, and clicking the
 * manila folder to toggle it — all via Pointer Events on the canvas.
 *
 * A press only becomes a DRAG once the pointer moves more than
 * DRAG_THRESHOLD_PX; otherwise releasing is a CLICK. Both gestures work
 * on every clue object. This controller decides *gesture semantics*
 * only — game consequences (staging, scoping, folder state) are the
 * callbacks' job, and all visuals go through the SceneRendererAPI, so
 * it works unchanged with any renderer implementation.
 */
import type { SceneRendererAPI, Hotspot } from '../render/SceneRenderer';
import type { AudioManager } from '../audio/AudioManager';
import { TetherOverlay } from './TetherOverlay';

export type DragMode = 'direct' | 'tether';

const DRAG_THRESHOLD_PX = 6;

export interface DragCallbacks {
  /** Click (press + release without real movement) on an item. */
  clickItem(id: string): void;
  /** Click on the manila folder (open/close toggle). */
  clickFolder(): void;
  /** Click on the microscope's eyepiece (opens the eyepiece view when scoped). */
  clickEyepiece?(): void;
  /** Click on the coffee mug (sip — Round 24 interactable). */
  clickMug?(): void;
  /** Click on the phone (tuck it away — Round 24 interactable). */
  clickPhone?(): void;
  /** A dragged item was released at these client coordinates. */
  dropItem(id: string, clientX: number, clientY: number, tethered: boolean): void;
  /** The drag pointer moved — lets the HUD highlight the slot under it. */
  dragMove(id: string, clientX: number, clientY: number): void;
  /** Hover changed (null = nothing hovered). For the info bubble + cursor. */
  hoverItem(id: string | null, clientX: number, clientY: number): void;
  /** Idle pointer move NOT over an item — reports the hotspot for the cursor. */
  hoverIdle(hotspot: Hotspot | null): void;
  /** ESC pressed mid-drag — cancel: settle/restore the item, clear cues. */
  cancelDrag(id: string): void;
}

export class DragController {
  enabled = false;
  mode: DragMode = 'direct';

  private el: HTMLElement;
  private renderer: SceneRendererAPI;
  private audio: AudioManager;
  private cb: DragCallbacks;

  private pressedId: string | null = null;
  /** Non-item hotspot the press started on (folder/eyepiece/mug/phone), if any. */
  private pressedHotspot: Hotspot | null = null;
  private draggingId: string | null = null;
  private dragPointerId = -1;
  private startX = 0;
  private startY = 0;
  private hoverId: string | null = null;
  private tether: TetherOverlay;
  /** Maps a hovered item id → the audio cue key to play (material-distinct). */
  private hoverCue: (id: string) => string;

  constructor(
    el: HTMLElement,
    renderer: SceneRendererAPI,
    audio: AudioManager,
    cb: DragCallbacks,
    hoverCue: (id: string) => string = () => 'hover',
  ) {
    this.el = el;
    this.renderer = renderer;
    this.audio = audio;
    this.cb = cb;
    this.hoverCue = hoverCue;
    this.tether = new TetherOverlay(el);
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onCancel);
    el.addEventListener('pointerleave', this.onLeave);
    el.addEventListener('keydown', this.onKey);
  }

  dispose(): void {
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    this.el.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onCancel);
    this.el.removeEventListener('pointerleave', this.onLeave);
    this.el.removeEventListener('keydown', this.onKey);
    this.tether.dispose();
  }

  setMode(mode: DragMode): void { this.mode = mode; }

  private onDown = (e: PointerEvent): void => {
    if (!this.enabled || e.button !== 0) return;
    const id = this.renderer.itemAt(e.clientX, e.clientY);
    if (id) {
      this.pressedId = id;
      this.dragPointerId = e.pointerId;
      this.startX = e.clientX;
      this.startY = e.clientY;
      this.el.setPointerCapture(e.pointerId);
      this.renderer.pressItem(id); // press-down micro-interaction
      return;
    }
    // Not an item — maybe a clickable hotspot (folder/eyepiece/mug/phone).
    const h = this.renderer.hotspotAt(e.clientX, e.clientY);
    this.pressedHotspot =
      h === 'folder' || h === 'eyepiece' || h === 'mug' || h === 'phone' ? h : null;
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.enabled) return;

    if (this.draggingId) {
      if (this.mode === 'tether') this.tether.update(e.clientX, e.clientY);
      else this.renderer.dragItemTo(this.draggingId, e.clientX, e.clientY);
      this.cb.dragMove(this.draggingId, e.clientX, e.clientY);
      return;
    }

    // Promote press → drag past the movement threshold.
    if (this.pressedId) {
      const moved = Math.hypot(e.clientX - this.startX, e.clientY - this.startY);
      if (moved > DRAG_THRESHOLD_PX) {
        this.draggingId = this.pressedId;
        this.pressedId = null;
        this.setHover(null, e);
        if (this.mode === 'tether') {
          const a = this.renderer.itemScreenAnchor(this.draggingId);
          this.tether.show(a?.x ?? this.startX, a?.y ?? this.startY, e.clientX, e.clientY);
        } else {
          this.renderer.liftItem(this.draggingId);
          this.renderer.dragItemTo(this.draggingId, e.clientX, e.clientY);
        }
        this.audio.play('pickup');
        // Carrying an item now — drop the hover cursors, add the fist.
        this.el.classList.remove('cursor-hand', 'cursor-point', 'cursor-eye');
        this.el.classList.add('is-dragging');
      }
      return;
    }

    // Idle: hover tracking. When nothing is hovered, report the hotspot
    // under the pointer so main can set a contextual cursor (e.g. folder).
    const id = this.renderer.itemAt(e.clientX, e.clientY);
    this.setHover(id, e);
    if (!id) this.cb.hoverIdle(this.renderer.hotspotAt(e.clientX, e.clientY));
  };

  private onUp = (e: PointerEvent): void => {
    this.releaseCapture();
    if (this.draggingId) {
      const id = this.draggingId;
      this.draggingId = null;
      this.el.classList.remove('is-dragging');
      const tethered = this.mode === 'tether';
      this.tether.hide();
      this.cb.dropItem(id, e.clientX, e.clientY, tethered);
      return;
    }
    if (this.pressedId) {
      const id = this.pressedId;
      this.pressedId = null;
      this.cb.clickItem(id);
      return;
    }
    if (this.pressedHotspot) {
      const pressed = this.pressedHotspot;
      this.pressedHotspot = null;
      // Only a release still over the SAME hotspot counts as its click.
      if (this.renderer.hotspotAt(e.clientX, e.clientY) === pressed) {
        if (pressed === 'folder') this.cb.clickFolder();
        else if (pressed === 'eyepiece') this.cb.clickEyepiece?.();
        else if (pressed === 'mug') this.cb.clickMug?.();
        else if (pressed === 'phone') this.cb.clickPhone?.();
      }
    }
  };

  private onCancel = (_e: PointerEvent): void => {
    this.releaseCapture();
    if (this.draggingId) {
      this.tether.hide();
      this.cb.cancelDrag(this.draggingId);
      this.draggingId = null;
      this.el.classList.remove('is-dragging');
    }
    this.pressedId = null;
    this.pressedHotspot = null;
    this.setHover(null);
  };

  /** ESC cancels an in-flight drag (the item settles/restores where it was). */
  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.draggingId) return;
    e.preventDefault();
    const id = this.draggingId;
    this.draggingId = null;
    this.releaseCapture();
    this.el.classList.remove('is-dragging');
    this.tether.hide();
    this.cb.cancelDrag(id);
  };

  private releaseCapture(): void {
    if (this.dragPointerId >= 0) {
      try {
        this.el.releasePointerCapture(this.dragPointerId);
      } catch {
        /* already released */
      }
      this.dragPointerId = -1;
    }
  }

  private onLeave = (): void => {
    if (!this.draggingId) {
      this.setHover(null);
      this.el.classList.remove('cursor-point', 'cursor-eye');
    }
  };

  private setHover(id: string | null, e?: PointerEvent): void {
    if (id === this.hoverId) {
      if (id && e) this.cb.hoverItem(id, e.clientX, e.clientY); // keep bubble tracking
      return;
    }
    this.hoverId = id;
    this.renderer.setHover(id);
    // Only assert the open-hand cursor on item hover; when nothing is
    // hovered leave the cursor to main (hoverIdle toggles cursor-point over
    // the folder, dragMove toggles cursor-scope over the microscope, etc.).
    // An item hover also clears any lingering folder point cursor.
    this.el.classList.toggle('cursor-hand', id !== null);
    if (id) this.el.classList.remove('cursor-point', 'cursor-eye');
    // Play the material-distinct hover cue for this item (falls back to 'hover').
    if (id) this.audio.play(this.hoverCue(id));
    this.cb.hoverItem(id, e?.clientX ?? 0, e?.clientY ?? 0);
  }
}
