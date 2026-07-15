/**
 * Keyboard accessibility. The scene wrapper is a focusable region
 * (tabindex=0): arrow keys walk the live clue items in reading order,
 * Enter/Space toggles the focused item in and out of the tray, and
 * Escape drops focus. The Lock In button is a real <button>, reachable
 * with Tab, so submit is natively keyboard-operable. Focus is drawn by
 * the renderer (glow + scale) and every change is announced to a
 * polite aria-live region by the callback.
 */
import type { SceneRendererAPI } from '../render/SceneRenderer';

export interface KeyboardCallbacks {
  /** Enter/Space on the focused item — same semantics as a click. */
  activate(id: string): void;
  /** Focus moved (null = cleared). Announce via aria-live. */
  focusChange(id: string | null): void;
}

export class KeyboardController {
  enabled = false;

  private el: HTMLElement;
  private renderer: SceneRendererAPI;
  private activeIds: () => string[];
  private cb: KeyboardCallbacks;
  private focusId: string | null = null;

  constructor(
    el: HTMLElement,
    renderer: SceneRendererAPI,
    activeIds: () => string[],
    cb: KeyboardCallbacks,
  ) {
    this.el = el;
    this.renderer = renderer;
    this.activeIds = activeIds;
    this.cb = cb;
    el.addEventListener('keydown', this.onKey);
    el.addEventListener('blur', this.clear);
  }

  dispose(): void {
    this.el.removeEventListener('keydown', this.onKey);
    this.el.removeEventListener('blur', this.clear);
  }

  clear = (): void => {
    this.focusId = null;
    this.renderer.setFocus(null);
    this.cb.focusChange(null);
  };

  /** Drop focus from an item that just got solved/retired. */
  refresh(): void {
    if (this.focusId && !this.activeIds().includes(this.focusId)) this.clear();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    const ids = this.activeIds();
    if (ids.length === 0) return;
    const i = this.focusId ? ids.indexOf(this.focusId) : -1;

    const move = (next: number) => {
      e.preventDefault();
      this.focusId = ids[(next + ids.length) % ids.length];
      this.renderer.setFocus(this.focusId);
      this.cb.focusChange(this.focusId);
    };

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        move(i + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        move(i - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(ids.length - 1);
        break;
      case 'Enter':
      case ' ':
        if (this.focusId) {
          e.preventDefault();
          this.cb.activate(this.focusId);
        }
        break;
      case 'Escape':
        this.clear();
        break;
    }
  };
}
