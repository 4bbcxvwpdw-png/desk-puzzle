/**
 * DOM overlay HUD: title bar, mistake pips, the 2D STAGING PANEL (4 group
 * boxes × 4 slot cells — the 3D clue objects billboard to hover just above
 * these slots), toasts, intro + results panels, and the aria-live announcer.
 * (Hover identity is a separate 2D speech bubble — see ui/infoBubble.ts —
 * hosted in this HUD's root via `rootEl()`.)
 *
 * The slots are drop TARGETS and click TARGETS only — they hold no text
 * chips anymore; the clue itself floats above each filled slot in the 3D
 * scene (see ThreeSceneRenderer's billboard loop). Clicking a filled slot
 * (or the floating item) sends the clue back to the desk.
 *
 * Deliberately DOM (not in-scene) — it is UI chrome, so it does not fight
 * the 3D scene's lighting the way the old collage overlays did. All
 * styling lives in styles.css.
 */
import type { PuzzleGroup } from '../content/types';

export interface HudCallbacks {
  /** Lock In pressed on group box 0..3. */
  onLockBox(boxIndex: number): void;
  /** A filled slot was clicked — send the item back to the desk. */
  onUnstage(itemId: string): void;
  onToggleAudio(): boolean; // returns new muted state
  onToggleDragMode(): 'direct' | 'tether';
  onPlay(): void;
  onPlayAgain(): void;
  /** Reset Desk pressed — restart the current puzzle. */
  onRestart(): void;
  /** Menu pressed — leave the game and return to the main menu. */
  onMenu(): void;
}

/** Everything the panel needs to render one frame of staging state. */
export interface PanelModel {
  /** 4 boxes × 4 slot cells; null = empty cell. */
  staging: (string | null)[][];
  /** For each box: the solved group locked into it, or null. */
  solvedByBox: (PuzzleGroup | null)[];
}

const TIER_CLASS = ['', 'tier-1', 'tier-2', 'tier-3', 'tier-4'];
const BOX_NAMES = ['Group A', 'Group B', 'Group C', 'Group D'];

export class Hud {
  private root: HTMLElement;
  private pips: HTMLElement[] = [];
  private toast!: HTMLElement;
  private toastTimer = 0;
  private live!: HTMLElement;
  private intro!: HTMLElement;
  private results!: HTMLElement;
  private stampEl!: HTMLElement;
  private audioBtn!: HTMLButtonElement;
  private dragModeBtn!: HTMLButtonElement;
  private topBar!: HTMLElement;
  private panel!: HTMLElement;
  private hudAnimTimer = 0;
  private boxes: HTMLElement[] = [];
  /** Per box: its 4 slot cell elements (rebuilt every renderPanel). */
  private slotEls: HTMLElement[][] = [[], [], [], []];
  private cb: HudCallbacks;
  private labelOf: (id: string) => string;

  constructor(
    container: HTMLElement,
    title: string,
    labelOf: (id: string) => string,
    cb: HudCallbacks,
    muted: boolean,
  ) {
    this.cb = cb;
    this.labelOf = labelOf;
    this.root = el('div', 'hud');
    container.appendChild(this.root);

    // ── top bar ──
    const top = el('div', 'hud-top');
    top.appendChild(el('h1', 'hud-title', title));
    const pipWrap = el('div', 'pips');
    pipWrap.setAttribute('aria-label', 'Mistakes remaining');
    for (let i = 0; i < 4; i++) {
      const pip = el('span', 'pip');
      this.pips.push(pip);
      pipWrap.appendChild(pip);
    }
    top.appendChild(pipWrap);
    const menuBtn = el('button', 'hud-btn', 'Menu') as HTMLButtonElement;
    menuBtn.addEventListener('click', () => this.cb.onMenu());
    top.appendChild(menuBtn);
    const restartBtn = el('button', 'hud-btn', 'Reset Desk') as HTMLButtonElement;
    restartBtn.addEventListener('click', () => this.cb.onRestart());
    top.appendChild(restartBtn);
    this.audioBtn = el('button', 'hud-btn audio-btn') as HTMLButtonElement;
    this.setAudioIcon(muted);
    this.audioBtn.addEventListener('click', () => this.setAudioIcon(cb.onToggleAudio()));
    top.appendChild(this.audioBtn);
    this.dragModeBtn = el('button', 'hud-btn drag-mode-btn') as HTMLButtonElement;
    this.dragModeBtn.addEventListener('click', () => this.setDragMode(cb.onToggleDragMode()));
    top.appendChild(this.dragModeBtn);
    this.setDragMode('direct');
    this.topBar = top;
    this.root.appendChild(top);

    // ── 2D staging panel (bottom) ──
    this.panel = el('div', 'group-panel');
    const boxRow = el('div', 'panel-boxes');
    for (let i = 0; i < 4; i++) {
      const box = el('div', 'group-box');
      box.dataset.box = String(i);
      boxRow.appendChild(box);
      this.boxes.push(box);
    }
    this.panel.appendChild(boxRow);
    // Hint sits BELOW the boxes so billboarded items floating above the
    // panel never cover it.
    this.panel.appendChild(
      el(
        'div',
        'panel-hint',
        'One click stages a clue · click a filled slot to send it back · drag a slide onto the microscope to inspect it · arrows + Enter work too',
      ),
    );
    this.root.appendChild(this.panel);

    // ── floating bits ──
    this.toast = el('div', 'toast');
    this.stampEl = el('div', 'stamp');
    this.live = el('div', 'sr-only');
    this.live.setAttribute('aria-live', 'polite');
    this.root.append(this.toast, this.stampEl, this.live);

    // ── overlays ──
    this.intro = this.buildIntro(title);
    this.results = el('div', 'overlay results-overlay');
    this.root.append(this.intro, this.results);
  }

  // ── staging panel ────────────────────────────────────────────────

  /** Full re-render of the 4 group boxes from the game snapshot. */
  renderPanel(model: PanelModel): void {
    model.staging.forEach((cells, i) => {
      const box = this.boxes[i];
      const solved = model.solvedByBox[i];
      box.className = `group-box${solved ? ` solved ${TIER_CLASS[solved.tier]}` : ''}`;
      box.replaceChildren();
      this.slotEls[i] = [];

      const head = el('div', 'gb-head');
      head.appendChild(el('span', 'gb-name', solved ? solved.name : BOX_NAMES[i]));
      box.appendChild(head);

      // Slots are ALWAYS shown, even for solved boxes — the items float
      // above them and stay after lock-in.
      const slots = el('div', 'gb-slots');
      for (let s = 0; s < 4; s++) {
        const id = cells[s];
        let slot: HTMLElement;
        if (id) {
          // A filled slot is a button that sends the clue back (unless the
          // box is locked, in which case it's inert).
          const label = this.labelOf(id);
          slot = el('button', 'slot filled') as HTMLButtonElement;
          slot.setAttribute('aria-label', `Remove ${label} from ${BOX_NAMES[i]}`);
          if (solved) {
            (slot as HTMLButtonElement).disabled = true;
          } else {
            slot.title = `${label} — click to send back to the desk`;
            slot.addEventListener('click', () => this.cb.onUnstage(id));
          }
          slot.appendChild(el('span', 'slot-dot'));
          slot.appendChild(el('span', 'slot-label', label));
        } else {
          slot = el('div', 'slot');
        }
        slots.appendChild(slot);
        this.slotEls[i].push(slot);
      }
      box.appendChild(slots);

      if (solved) {
        // One-line explanation (full text on hover) — replaces Lock In.
        const expl = el('div', 'gb-expl', solved.explanation);
        expl.title = solved.explanation;
        box.appendChild(expl);
        return;
      }

      const filled = cells.filter((c) => c !== null).length;
      const lock = el('button', 'hud-btn gb-lock', 'Lock In') as HTMLButtonElement;
      lock.disabled = filled !== 4;
      lock.classList.toggle('ready', filled === 4);
      lock.addEventListener('click', () => this.cb.onLockBox(i));
      box.appendChild(lock);
    });
  }

  /** Which slot cell is under this point (skips locked boxes)? */
  slotAt(clientX: number, clientY: number): { box: number; slot: number } | null {
    for (let b = 0; b < this.boxes.length; b++) {
      if (this.boxes[b].classList.contains('solved')) continue;
      for (let s = 0; s < this.slotEls[b].length; s++) {
        const r = this.slotEls[b][s].getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          return { box: b, slot: s };
        }
      }
    }
    return null;
  }

  /** Screen rect of one slot cell — used to build the 3D billboard anchor. */
  slotRect(box: number, slot: number): DOMRect {
    return this.slotEls[box][slot].getBoundingClientRect();
  }

  /** Screen rect of a whole group box — billboarded items rest on its top
   *  edge so they float ABOVE the panel instead of behind its background. */
  boxRect(box: number): DOMRect {
    return this.boxes[box].getBoundingClientRect();
  }

  /** Highlight the drop-target slot (and its box) while dragging. */
  setSlotHighlight(target: { box: number; slot: number } | null): void {
    this.boxes.forEach((b, bi) => {
      b.classList.toggle('drop', target !== null && target.box === bi);
    });
    this.slotEls.forEach((cells, bi) => {
      cells.forEach((cell, si) => {
        cell.classList.toggle('drop', target !== null && target.box === bi && target.slot === si);
      });
    });
  }

  shakeBox(boxIndex: number): void {
    const box = this.boxes[boxIndex];
    box.classList.remove('shake');
    void box.offsetWidth; // restart the animation
    box.classList.add('shake');
    setTimeout(() => box.classList.remove('shake'), 500);
  }

  setPlayable(on: boolean): void {
    this.panel.style.visibility = on ? 'visible' : 'hidden';
  }

  /** Hide the whole top bar (Menu/Reset/Sound) while the CRT menu is shown. */
  setTopVisible(on: boolean): void {
    this.topBar.style.display = on ? '' : 'none';
  }

  /**
   * Choreographed ENTRANCE (CRT menu → desk): the top bar slides down + fades
   * in, the 4 group boxes rise + fade in with a left→right stagger. Conceal is
   * driven from the persistent parent elements (topBar / panel) so renderPanel
   * rebuilding the box children never wipes it. Under reduced motion the CSS
   * collapses this to an instant reveal.
   */
  hudEnter(): void {
    this.topBar.style.display = '';
    this.root.classList.remove('hud-leaving');
    this.root.classList.add('hud-entering');
    // Force a hidden start, then reveal on the next frame so the transition
    // actually plays (add + remove in one frame is a no-op).
    this.topBar.classList.add('hud-conceal');
    this.panel.classList.add('hud-conceal');
    requestAnimationFrame(() => {
      this.topBar.classList.remove('hud-conceal');
      this.panel.classList.remove('hud-conceal');
    });
    clearTimeout(this.hudAnimTimer);
    this.hudAnimTimer = window.setTimeout(() => this.root.classList.remove('hud-entering'), 800);
  }

  /**
   * Choreographed EXIT (desk → CRT menu): a quick uniform fade + slight slide
   * (bar up, boxes down), starting immediately so the HUD is gone before the
   * static burst. Leaves the HUD non-interactive (pointer-events off via CSS).
   */
  hudExit(): void {
    clearTimeout(this.hudAnimTimer);
    this.root.classList.remove('hud-entering');
    this.root.classList.add('hud-leaving');
    this.topBar.classList.add('hud-conceal');
    this.panel.classList.add('hud-conceal');
  }

  // ── state displays ────────────────────────────────────────────────

  setMistakes(used: number): void {
    this.pips.forEach((p, i) => p.classList.toggle('spent', i < used));
  }

  showMessage(text: string): void {
    this.toast.textContent = text;
    this.toast.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('show'), 2600);
    this.announce(text);
  }

  announce(text: string): void {
    this.live.textContent = text;
  }

  /** The HUD root element — host for the 2D hover info bubble (infoBubble.ts). */
  rootEl(): HTMLElement {
    return this.root;
  }

  /** Remove the whole HUD (and its bubble host) from the DOM. */
  dispose(): void {
    clearTimeout(this.toastTimer);
    clearTimeout(this.hudAnimTimer);
    this.root.remove();
  }

  /** Rubber-stamp confirm animation over the panel area. */
  stamp(kind: 'correct' | 'wrong'): void {
    this.stampEl.textContent = kind === 'correct' ? 'LOCKED' : 'NOPE';
    this.stampEl.className = `stamp show ${kind}`;
    // Force a restyle so back-to-back stamps replay.
    void this.stampEl.offsetWidth;
    this.stampEl.classList.add('play');
    setTimeout(() => this.stampEl.classList.remove('show', 'play'), 900);
  }

  // ── overlays ──────────────────────────────────────────────────────

  private buildIntro(title: string): HTMLElement {
    const o = el('div', 'overlay intro-overlay');
    const card = el('div', 'overlay-card');
    card.append(
      el('h2', '', title),
      el(
        'p',
        '',
        'Sixteen things are scattered around this desk — sticky notes, folder documents, microscope slides, test tubes, loose cards. They are wordless: hover any clue to reveal what it is. They form four hidden groups of four.',
      ),
      el(
        'p',
        '',
        'One click stages any clue into the group boxes below; each filled slot floats the clue just above it. Drag a slide onto the microscope to see it under the lens first, and click the folder to open it. Click a filled slot (or the floating clue) to send it back. Lock each group in — a wrong lock-in costs one of your four mistakes.',
      ),
    );
    const play = el('button', 'hud-btn primary', 'Sit Down & Play') as HTMLButtonElement;
    play.addEventListener('click', () => this.cb.onPlay());
    card.appendChild(play);
    o.appendChild(card);
    return o;
  }

  showIntro(): void {
    this.intro.classList.add('show');
  }

  hideIntro(): void {
    this.intro.classList.remove('show');
  }

  showResults(won: boolean, mistakes: number, groups: { group: PuzzleGroup; solvedByPlayer: boolean }[]): void {
    const card = el('div', 'overlay-card results-card');
    card.appendChild(el('h2', '', won ? 'Desk cleared!' : 'Out of mistakes'));
    card.appendChild(
      el('p', 'results-sub', won ? `Solved with ${mistakes} mistake${mistakes === 1 ? '' : 's'}.` : 'Here is how the groups fit together.'),
    );
    for (const { group, solvedByPlayer } of groups) {
      const row = el('div', `banner static ${TIER_CLASS[group.tier]}${solvedByPlayer ? '' : ' missed'}`);
      row.append(
        el('strong', '', group.name + (solvedByPlayer ? '' : '  (unsolved)')),
        el('span', '', group.explanation),
      );
      card.appendChild(row);
    }
    const again = el('button', 'hud-btn primary', 'Play Again') as HTMLButtonElement;
    again.addEventListener('click', () => this.cb.onPlayAgain());
    card.appendChild(again);
    this.results.replaceChildren(card);
    this.results.classList.add('show');
    again.focus();
  }

  hideResults(): void {
    this.results.classList.remove('show');
  }

  private setAudioIcon(muted: boolean): void {
    this.audioBtn.textContent = muted ? 'Sound: off' : 'Sound: on';
    this.audioBtn.setAttribute('aria-pressed', String(!muted));
  }

  setDragMode(mode: 'direct' | 'tether'): void {
    this.dragModeBtn.textContent = mode === 'tether' ? 'Drag: Tether' : 'Drag: Direct';
    this.dragModeBtn.setAttribute('aria-pressed', String(mode === 'tether'));
    this.dragModeBtn.title =
      mode === 'tether'
        ? 'Items stay put while a guide line follows the pointer'
        : 'Items follow the pointer while dragging';
  }
}

function el(tag: string, className = '', text = ''): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}
