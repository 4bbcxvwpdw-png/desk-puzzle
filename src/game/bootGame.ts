/**
 * ══════════════════════════════════════════════════════════════════
 * bootGame — build one fully-wired, disposable game instance
 * ══════════════════════════════════════════════════════════════════
 * This is the game-construction core lifted out of main.ts (Round 12). It
 * mounts the renderer + HUD + info bubble + input controllers into a HOST
 * element and returns a GameInstance you can later `dispose()` completely.
 *
 * main.ts still owns the URL routing and boots THE main window with
 * `{persist:true, crtMenu:true, showIntro:true}` — every prior behavior (CRT
 * menu, deep links, via=menu transitions, saved-progress resume) is preserved
 * because those paths are just options here.
 *
 * The dev Puzzle Creator boots a SECOND instance into its preview pane with
 * `{persist:false, crtMenu:false, showIntro:false}`: straight to the desk in
 * phase 'playing', no menu, no intro, and it never touches localStorage
 * progress. Because instances are disposable, the creator can throw one away
 * and boot a fresh one after each edit.
 *
 * DISPOSE tears everything down: controllers, renderer (rAF + canvas + its own
 * resize listener), HUD + bubble DOM, this instance's window-level listeners,
 * the scene wrapper, and its window debug handle (only if it still owns it).
 */
import { DESK_SET, zoneCapacities, UI_DEFAULTS } from '../content/sceneLayout';
import { validateCase, type ZoneId, type PuzzleCase } from '../content/types';
import { Game } from '../core/game';
import { saveProgress, loadProgress, clearProgress, loadStickyHomes, saveStickyHomes } from '../core/persistence';
import { ThreeSceneRenderer } from '../render/three/ThreeSceneRenderer';
import type { SceneRendererAPI, PanelAnchor } from '../render/SceneRenderer';
import type { ScreenMenuModel, ScreenMenuRow } from '../render/SceneRenderer';
import { DragController } from '../interaction/DragController';
import { KeyboardController } from '../interaction/KeyboardController';
import { AudioManager } from '../audio/AudioManager';
import { Hud, type PanelModel } from '../ui/hud';
import { InfoBubble, type BubbleContent, type BubbleSizes } from '../ui/infoBubble';
import { EyepieceView } from '../ui/eyepieceView';
import { resolveImageRef } from '../content/imageStore';
import type { PuzzleIndex } from '../content/puzzleLoader';
import { bootProgress } from '../core/progress';
import { prefersReducedMotion } from '../animation/reducedMotion';

const GAME_TITLE = 'Desk Puzzle';

/** Handle to the DOM boot-loading overlay (desk-pose deep-link / preview boots). */
interface LoadingOverlay {
  setProgress(value: number): void;
  remove(): void;
}

/** Wonder-flavored task lines for the DOM overlay (mirror the CRT loader). */
const DOM_LOAD_TASKS = [
  'POLISHING LENSES',
  'PINNING SPECIMENS',
  'ALPHABETIZING THE ARCHIVE',
  'DUSTING THE DISPLAY CASE',
  'SHARPENING PENCILS',
  'FILING FIELD NOTES',
  'OPENING THE ATLAS',
];

/**
 * A minimal dark phosphor-green DOM overlay for desk-pose boots (deep links,
 * editor preview). Styled entirely from styles.css vars (--panel/--ink/--tier-2
 * green/--accent + --spring). Removed the moment the asset load completes.
 */
function createLoadingOverlay(host: HTMLElement): LoadingOverlay {
  const el = document.createElement('div');
  el.className = 'load-overlay';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', 'Loading the desk');
  el.innerHTML =
    '<div class="load-inner">' +
    '<div class="load-title">DESK-16 · WARMING UP</div>' +
    '<div class="load-bar"><div class="load-fill"></div></div>' +
    '<div class="load-pct">0%</div>' +
    '<div class="load-task">POLISHING LENSES…</div>' +
    '</div>';
  host.appendChild(el);
  const fill = el.querySelector('.load-fill') as HTMLElement;
  const pct = el.querySelector('.load-pct') as HTMLElement;
  const taskEl = el.querySelector('.load-task') as HTMLElement;

  // Cycle the fake task line unless reduced motion (then hold one steady line).
  let ti = 0;
  const timer = prefersReducedMotion()
    ? null
    : window.setInterval(() => {
        ti = (ti + 1) % DOM_LOAD_TASKS.length;
        taskEl.textContent = `${DOM_LOAD_TASKS[ti]}…`;
      }, 900);

  requestAnimationFrame(() => el.classList.add('show')); // fade in via --spring

  return {
    setProgress(value: number): void {
      const p = Math.max(0, Math.min(1, value));
      fill.style.width = `${p * 100}%`;
      pct.textContent = `${Math.floor(p * 100)}%`;
    },
    remove(): void {
      if (timer !== null) clearInterval(timer);
      el.classList.remove('show');
      setTimeout(() => el.remove(), 260);
    },
  };
}

/** Options that steer how one game instance boots and behaves. */
export interface BootOptions {
  /** Save/restore progress to localStorage. The preview passes false. */
  persist: boolean;
  /** Enable the on-CRT menu machinery (main window). The preview passes false. */
  crtMenu: boolean;
  /** Show the intro overlay on a fresh boot; false → boot straight to playing. */
  showIntro: boolean;
  /** Reuse an external AudioManager (e.g. a muted one for the preview). */
  audio?: AudioManager;
  /** The registry, needed to render the on-CRT menu + archive list. */
  index?: PuzzleIndex | null;
  /** Boot INTO the CRT menu (camera zoomed into the monitor), input disabled. */
  menuStart?: boolean;
  /** Arrived via an archive switch (`?puzzle=id&via=menu`): zoom straight out. */
  viaMenuTransition?: boolean;
  /** DEV Layout Mode: mount the scene then hand it to the layout editor, no game. */
  devLayout?: boolean;
  /** window global to publish the debug handle on (default '__deskPuzzle'). */
  handleName?: string;
  /** Selecting a DIFFERENT archive puzzle from the CRT menu (main window only). */
  onArchiveSelect?: (entryId: string) => void;
}

/** A running game instance you can fully tear down. */
export interface GameInstance {
  dispose(): void;
  game: Game;
  renderer: SceneRendererAPI;
  puzzle: PuzzleCase;
}

/**
 * Build and run the whole game for one puzzle inside `host`. Nothing is
 * constructed until this is called — so the renderer always mounts the scene
 * for the exact puzzle handed in.
 */
export function bootGame(host: HTMLElement, puzzle: PuzzleCase, opts: BootOptions): GameInstance {
  // ── content ────────────────────────────────────────────────────────
  validateCase(puzzle, zoneCapacities(DESK_SET));
  const itemById = new Map(puzzle.items.map((i) => [i.id, i]));
  const zoneOf = (id: string): ZoneId => itemById.get(id)!.zone;
  const labelOf = (id: string): string => itemById.get(id)!.label;
  // Slides are anonymous on the desk — they are addressed as Slide A..D.
  const slideIds = puzzle.items.filter((i) => i.zone === 'rack').map((i) => i.id);
  const slideLetter = (id: string): string => 'ABCDEF'[slideIds.indexOf(id)] ?? '?';

  // Analyzer readout for a tube: its own `analyzer.lines`, else a one-line
  // fallback from the item's bubble title or label.
  const analyzerLinesOf = (id: string): string[] => {
    const item = itemById.get(id);
    if (!item) return [];
    if (item.analyzer?.lines?.length) return item.analyzer.lines;
    return [item.info?.title ?? item.label];
  };

  // Material-distinct hover cue per item.
  const styleByZone = new Map(DESK_SET.zones.map((z) => [z.id, z.itemStyle]));
  const hoverCueOf = (id: string): string => {
    const style = styleByZone.get(zoneOf(id));
    return style ? `hover_${style}` : 'hover';
  };

  // Focus the scene only on the main window — never steal focus from the
  // editor form when a game runs inside the creator's preview pane.
  const takeFocus = opts.crtMenu;
  const focusScene = (): void => {
    if (takeFocus) sceneWrap.focus({ preventScroll: true });
  };

  // ── core pieces ──────────────────────────────────────────────────────
  const sceneWrap = document.createElement('div');
  sceneWrap.className = 'scene-wrap';
  sceneWrap.tabIndex = 0;
  sceneWrap.setAttribute('role', 'application');
  sceneWrap.setAttribute(
    'aria-label',
    'Desk puzzle scene. Use arrow keys to browse items, Enter to stage them.',
  );
  host.appendChild(sceneWrap);

  // Preview / dev boots don't enter through main.ts's session start, so begin a
  // fresh boot-progress session HERE (before the loaders below register) so the
  // loading overlay tracks this boot. The main window's routes (crtMenu) already
  // began their session in main.ts and registered the index/puzzle JSON there.
  if (!opts.crtMenu) bootProgress.beginSession();

  const game = new Game(puzzle);
  // Reuse an injected AudioManager (its owner loaded the manifest) or make one.
  const ownsAudio = !opts.audio;
  const audio = opts.audio ?? new AudioManager();
  if (ownsAudio) void audio.loadManifest();

  const renderer: SceneRendererAPI = new ThreeSceneRenderer();
  renderer.mount(sceneWrap, DESK_SET, puzzle);
  const stickyHomes = opts.persist ? loadStickyHomes(puzzle.id) : {};
  renderer.restoreStickyHomes(stickyHomes);
  renderer.onStaticBurst((dur) => audio.playStatic(dur));

  // DEV Layout Mode: mount the scene, then hand it to the layout editor (no game
  // boot, no HUD, no controllers). main.ts decides this from `?layout`.
  if (opts.devLayout) {
    void import('../dev/layoutEditor').then(({ startLayoutEditor }) => {
      startLayoutEditor(renderer as ThreeSceneRenderer);
    });
    return {
      game,
      renderer,
      puzzle,
      dispose(): void {
        renderer.dispose();
        sceneWrap.remove();
      },
    };
  }

  const hud = new Hud(host, puzzle.title, labelOf, {
    onLockBox: (boxIndex) => {
      audio.play('stamp');
      game.submitBox(boxIndex);
    },
    onUnstage: (itemId) => game.unstage(itemId),
    onToggleAudio: () => audio.toggleMuted(),
    onToggleDragMode: () => toggleDragMode(),
    onPlay: startPlaying,
    onPlayAgain: playAgain,
    onRestart: () => {
      if (confirm('Reset the desk? Progress and mistakes for this puzzle will be cleared.')) {
        playAgain();
      }
    },
    onMenu: () => openMenu(),
  }, audio.muted);

  // ── hover info bubble ─────────────────────────────────────────────────
  const bubbleContentOf = (id: string): BubbleContent | null => {
    // Round 24: prop placards (non-puzzle hover bubbles) ride the same system
    // under synthetic ids that can never collide with puzzle item ids.
    if (id === 'prop:phone') {
      return { title: 'Desk phone', text: 'Click to tuck it in the drawer and declutter.' };
    }
    const item = itemById.get(id);
    if (!item) return null;
    if (item.zone === 'rack') {
      return { title: `Slide ${slideLetter(id)}`, text: 'View it under the microscope.' };
    }
    return {
      title: item.info?.title ?? item.label,
      text: item.info?.text,
      image: item.info?.image,
      widthPx: item.info?.widthPx,
      heightPx: item.info?.heightPx,
      imageHpx: item.info?.imageHpx,
    };
  };
  const bubbleDelaySec = (): number => DESK_SET.ui?.bubbleDelaySec ?? UI_DEFAULTS.bubbleDelaySec;
  const bubbleSizes = (): BubbleSizes => ({
    maxWidthPx: DESK_SET.ui?.bubbleMaxWidthPx ?? UI_DEFAULTS.bubbleMaxWidthPx,
    imageMaxHpx: DESK_SET.ui?.bubbleImageMaxHpx ?? UI_DEFAULTS.bubbleImageMaxHpx,
  });
  const bubble = new InfoBubble(
    hud.rootEl(),
    bubbleDelaySec,
    (id) =>
      id === 'prop:phone' ? renderer.propScreenAnchor('phone') : renderer.itemScreenAnchor(id),
    bubbleContentOf,
    bubbleSizes,
  );

  // Web Audio unlocks on the first real user gesture. Scoped so dispose can
  // detach them if they never fired (they are {once} but may leak otherwise).
  const unlock = (): void => audio.unlock();
  addEventListener('pointerdown', unlock, { once: true });
  addEventListener('keydown', unlock, { once: true });

  // ── the CRT readout ──────────────────────────────────────────────────
  let lastScreenNote = 'awaiting input';

  function refreshScreen(): void {
    const lines = ['DESK-16 TERMINAL', `case: ${puzzle.title.toLowerCase()}`];
    if (game.phase === 'playing' || game.phase === 'won' || game.phase === 'lost') {
      lines.push(`groups solved: ${game.solved.length}/4`);
      lines.push(`mistakes left: ${'#'.repeat(game.mistakesLeft)}${'-'.repeat(game.mistakes)}`);
      const counts = game.staging
        .map((box, i) => `${'ABCD'[i]}:${box.filter((c) => c !== null).length}`)
        .join(' ');
      lines.push(`staged  ${counts}`);
      lines.push(`> ${lastScreenNote}`);
    } else {
      lines.push('> insert guess to begin');
    }
    renderer.setScreenLines(lines);
  }

  function note(text: string): void {
    lastScreenNote = text;
    refreshScreen();
  }

  function panelModel(): PanelModel {
    return {
      staging: game.staging.map((box) => [...box]),
      solvedByBox: [0, 1, 2, 3].map((bi) => {
        const s = game.solved.find((s) => s.boxIndex === bi);
        return s ? puzzle.groups.find((g) => g.id === s.groupId)! : null;
      }),
    };
  }

  function pushAnchors(): void {
    const map = new Map<string, PanelAnchor>();
    game.staging.forEach((box, bi) => {
      const boxTop = hud.boxRect(bi).top;
      box.forEach((id, si) => {
        if (!id) return;
        const rect = hud.slotRect(bi, si);
        map.set(id, {
          x: rect.left + rect.width / 2,
          yBottom: boxTop + 10,
          wPx: rect.width * 0.85,
        });
      });
    });
    renderer.setPanelAnchors(map);
  }

  // ── staging helpers ──────────────────────────────────────────────────

  function stageToSlot(id: string, boxIndex: number, slotIndex: number, wasOnDesk: boolean): void {
    const r = game.stageToSlot(id, boxIndex, slotIndex);
    if (r === 'moved') {
      audio.play('ui');
    } else if (r === 'full') {
      hud.showMessage('That group already holds four.');
      if (wasOnDesk) renderer.settleItem(id);
      audio.play('drop');
    } else if (r === 'ignored' && wasOnDesk) {
      renderer.settleItem(id);
      audio.play('drop');
    }
  }

  function activateItem(id: string): void {
    // A tube seated in the analyzer returns to the rack on click (device idles).
    if (renderer.getAnalyzedItem() === id) {
      renderer.settleItem(id);
      note('analyzer cleared');
      return;
    }
    if (game.isStaged(id)) {
      game.unstage(id);
      return;
    }
    const r = game.autoPlace(id);
    if (r === 'full') {
      hud.showMessage('All groups are full — lock one in or clear a slot.');
      return;
    }
    note(`staged: ${labelOf(id).toLowerCase()}`);
  }

  // ── the eyepiece view (Round 21) ──────────────────────────────────────
  // Clicking the microscope's eyepiece with a slide scoped: camera eases to the
  // eyepiece, then the circular full-color overlay fades in. Slide images are
  // lazy-loaded (resolveImageRef handles idb:/data:/relative refs); the view
  // shows a "DEVELOPING…" shimmer until the photo lands, and always works via
  // the procedural fallback for imageless slides.
  const eyepiece = new EyepieceView(host, () => closeEyepiece());
  let eyepieceBusy = false; // guards double-clicks during the camera ease

  function openEyepiece(): void {
    const id = renderer.getScopedItem();
    if (!id || eyepiece.isOpen || eyepieceBusy) {
      // No slide on the stage → a soft feedback cue, not the view.
      if (!id && !eyepiece.isOpen && !eyepieceBusy) audio.play('drop');
      return;
    }
    eyepieceBusy = true;
    drag.enabled = false;
    keyboard.enabled = false;
    bubble.hide();
    audio.play('ui');
    const item = itemById.get(id);
    renderer.enterEyepiece(() => {
      eyepieceBusy = false;
      eyepiece.open({
        title: `Slide ${slideLetter(id)}`,
        caption: `reads: ${labelOf(id).toLowerCase()}`,
        imagePromise: item?.scope?.image ? resolveImageRef(item.scope.image) : undefined,
        seed: id,
        pattern: slideIds.indexOf(id),
      });
      hud.announce(`Eyepiece view of slide ${slideLetter(id)}. Escape closes it.`);
    });
  }

  function closeEyepiece(): void {
    if (!eyepiece.isOpen || eyepieceBusy) return;
    eyepieceBusy = true;
    eyepiece.close();
    audio.play('ui');
    renderer.leaveEyepiece(() => {
      eyepieceBusy = false;
      const playing = game.phase === 'playing';
      drag.enabled = playing;
      keyboard.enabled = playing;
      focusScene();
    });
  }

  // ── input controllers ────────────────────────────────────────────────

  const drag = new DragController(sceneWrap, renderer, audio, {
    clickItem: activateItem,
    clickFolder: () => {
      const open = renderer.toggleFolder();
      audio.play('paper');
      hud.announce(open ? 'Folder opened.' : 'Folder closed.');
    },
    clickEyepiece: () => openEyepiece(),
    clickMug: () => {
      // Round 24: sip the coffee. Third sip drains the mug — soft comedic burp.
      const r = renderer.sipMug();
      if (r === 'sip') {
        audio.play('sip');
        hud.announce('Sip.');
      } else if (r === 'burp') {
        audio.play('sip');
        setTimeout(() => audio.play('burp'), 450);
        note('coffee: finished');
        hud.announce('The mug is empty now.');
      }
    },
    clickPhone: () => {
      // Round 24: tuck the phone off the desk (declutter). Stays gone till reset.
      if (!renderer.tuckPhone()) return;
      bubble.setHover(null);
      sceneWrap.classList.remove('cursor-point');
      audio.play('tuck');
      note('phone: tucked away');
      hud.announce('Phone tucked away in the drawer.');
    },
    dropItem: (id, x, y, tethered) => {
      hud.setSlotHighlight(null);
      sceneWrap.classList.remove('cursor-scope');
      renderer.setMicroscopeHighlight(false);
      renderer.setAnalyzerHighlight(false);
      const cell = hud.slotAt(x, y);
      const hotspot = renderer.hotspotAt(x, y);
      if (cell) {
        note(`staged: ${labelOf(id).toLowerCase()}`);
        stageToSlot(id, cell.box, cell.slot, true);
      } else if (zoneOf(id) === 'rack' && (hotspot === 'microscope' || hotspot === 'eyepiece')) {
        renderer.scopeItem(id);
        // CRT feed is the classic procedural view (Round 21 revert) — the
        // full-color image lives in the eyepiece view instead.
        renderer.setScreenScope({
          name: `slide ${slideLetter(id).toLowerCase()}`,
          caption: `reads: ${labelOf(id).toLowerCase()}`,
          seed: id,
          pattern: slideIds.indexOf(id),
        });
        note(`scope: slide ${slideLetter(id).toLowerCase()}`);
        audio.play('stage');
        hud.announce(`Slide ${slideLetter(id)} under the microscope. It reads ${labelOf(id)}.`);
      } else if (zoneOf(id) === 'tubes' && hotspot === 'analyzer') {
        renderer.analyzeItem(id, analyzerLinesOf(id));
        audio.play('analyzer_run');
        note(`analyzer: ${labelOf(id).toLowerCase()}`);
        hud.announce(`${labelOf(id)} loaded into the analyzer. Processing.`);
      } else if (zoneOf(id) === 'corkboard') {
        const placed = renderer.moveStickyHome(id, x, y);
        if (placed) {
          stickyHomes[id] = placed;
          if (opts.persist) saveStickyHomes(puzzle.id, stickyHomes);
          if (game.isStaged(id)) game.unstage(id);
          audio.play('paper');
          hud.announce(`${labelOf(id)} pinned to a new spot on the corkboard.`);
        } else if (!tethered) {
          renderer.settleItem(id);
          audio.play('drop');
        }
      } else if (game.isStaged(id)) {
        game.unstage(id);
      } else if (!tethered) {
        renderer.settleItem(id);
        audio.play('drop');
      }
    },
    dragMove: (id, x, y) => {
      hud.setSlotHighlight(hud.slotAt(x, y));
      const hotspot = renderer.hotspotAt(x, y);
      const overScope = zoneOf(id) === 'rack' && (hotspot === 'microscope' || hotspot === 'eyepiece');
      const overAnalyzer = zoneOf(id) === 'tubes' && hotspot === 'analyzer';
      sceneWrap.classList.toggle('cursor-scope', overScope || overAnalyzer);
      renderer.setMicroscopeHighlight(overScope);
      renderer.setAnalyzerHighlight(overAnalyzer);
    },
    hoverItem: (id) => {
      bubble.setHover(id);
    },
    hoverIdle: (hotspot) => {
      // Pointer cursor over the folder always; over the eyepiece when a slide
      // is scoped (it opens the eyepiece view); over the mug + (untucked) phone
      // interactables (Round 24).
      const eyepieceReady = hotspot === 'eyepiece' && !!renderer.getScopedItem();
      const phoneReady = hotspot === 'phone' && !renderer.isPhoneTucked();
      sceneWrap.classList.toggle('cursor-eye', eyepieceReady);
      sceneWrap.classList.toggle(
        'cursor-point',
        hotspot === 'folder' || hotspot === 'mug' || phoneReady,
      );
      // The phone gets a placard bubble on hover (synthetic prop id).
      bubble.setHover(phoneReady ? 'prop:phone' : null);
    },
    cancelDrag: (id) => {
      if (game.isStaged(id)) renderer.stageToPanel(id);
      else renderer.settleItem(id);
      hud.setSlotHighlight(null);
      sceneWrap.classList.remove('cursor-scope');
      renderer.setMicroscopeHighlight(false);
      renderer.setAnalyzerHighlight(false);
      audio.play('drop');
    },
  }, hoverCueOf);

  // T toggles the low-motion tether interaction. The preference is global: it
  // is an input style, not puzzle progress.
  const DRAG_MODE_KEY = 'desk-puzzle:drag-mode';
  const savedDragMode = opts.persist ? localStorage.getItem(DRAG_MODE_KEY) : null;
  drag.setMode(savedDragMode === 'tether' ? 'tether' : 'direct');
  hud.setDragMode(drag.mode);
  function toggleDragMode(): 'direct' | 'tether' {
    const next = drag.mode === 'direct' ? 'tether' : 'direct';
    drag.setMode(next);
    hud.setDragMode(next);
    if (opts.persist) localStorage.setItem(DRAG_MODE_KEY, next);
    hud.announce(next === 'tether' ? 'Tether drag on. Items stay put until release.' : 'Direct drag on.');
    hud.showMessage(next === 'tether' ? 'Tether drag: ON' : 'Direct drag: ON');
    return next;
  }
  const onDragModeKey = (e: KeyboardEvent): void => {
    if (e.key.toLowerCase() !== 't' || e.metaKey || e.ctrlKey || e.altKey || !drag.enabled) return;
    e.preventDefault();
    toggleDragMode();
  };
  sceneWrap.addEventListener('keydown', onDragModeKey);

  const keyboard = new KeyboardController(sceneWrap, renderer, () => game.activeItemIds(), {
    activate: activateItem,
    focusChange: (id) => {
      if (!id) return;
      const isSlide = zoneOf(id) === 'rack';
      hud.announce(
        isSlide
          ? `Slide ${slideLetter(id)}. Enter to stage it. Drag it onto the microscope to inspect it.`
          : `${labelOf(id)}. Enter to stage it.`,
      );
    },
  });

  // Analyzer process completed (2.0s after a tube seated): chirp + announce the
  // readout (which the mini screen is now typing out).
  renderer.onAnalyzerDone((id) => {
    audio.play('analyzer_done');
    note(`analyzer: ${labelOf(id).toLowerCase()} done`);
    hud.announce(`Analyzer result for ${labelOf(id)}: ${analyzerLinesOf(id).join(', ')}.`);
  });

  // ── game events → visuals, audio, persistence ────────────────────────

  game.events.on('staged', ({ itemId }) => {
    bubble.hide();
    renderer.stageToPanel(itemId);
    audio.play('stage');
    hud.announce(`${labelOf(itemId)} staged.`);
    keyboard.refresh();
  });

  game.events.on('unstaged', ({ itemId }) => {
    renderer.settleItem(itemId);
    audio.play('unstage');
    hud.announce(`${labelOf(itemId)} back on the desk.`);
  });

  game.events.on('submit', (result) => {
    switch (result.kind) {
      case 'correct': {
        hud.stamp('correct');
        audio.play('correct');
        renderer.lockItems([...result.group.itemIds]);
        hud.showMessage(`${result.group.name} — ${result.group.explanation}`);
        note(`solved: ${result.group.name.toLowerCase()}`);
        keyboard.refresh();
        break;
      }
      case 'wrong': {
        hud.stamp('wrong');
        audio.play('wrong');
        hud.shakeBox(result.boxIndex);
        hud.showMessage(
          result.oneAway
            ? 'So close — one away!'
            : result.mistakesLeft > 0
              ? `Not a group. ${result.mistakesLeft} mistake${result.mistakesLeft === 1 ? '' : 's'} left.`
              : 'Not a group — and that was the last mistake.',
        );
        note('incorrect grouping');
        break;
      }
      case 'incomplete':
        hud.showMessage('That group needs four clues first.');
        break;
    }
  });

  game.events.on('change', (snap) => {
    hud.setMistakes(snap.mistakes);
    hud.renderPanel(panelModel());
    pushAnchors();
    refreshScreen();
    if (opts.persist && snap.phase !== 'intro') saveProgress(snap);
  });

  game.events.on('phase', (phase) => {
    const playing = phase === 'playing';
    drag.enabled = playing;
    keyboard.enabled = playing;
    hud.setPlayable(playing);
    if (phase === 'won' || phase === 'lost') {
      audio.play(phase === 'won' ? 'win' : 'lose');
      setTimeout(showResults, phase === 'won' ? 1500 : 1100);
    }
  });

  function showResults(): void {
    const solvedIds = new Set(game.solved.map((s) => s.groupId));
    hud.showResults(
      game.phase === 'won',
      game.mistakes,
      puzzle.groups.map((group) => ({ group, solvedByPlayer: solvedIds.has(group.id) })),
    );
    bubble.hide();
  }

  // ── flow ─────────────────────────────────────────────────────────────

  function startPlaying(): void {
    hud.hideIntro();
    audio.play('ui');
    game.setPhase('playing');
    renderer.powerOnScreen();
    note('awaiting input');
    focusScene();
  }

  function playAgain(): void {
    if (opts.persist) clearProgress(puzzle.id);
    hud.hideResults();
    game.reset();
    renderer.resetItems();
    renderer.resetDeskProps();
    startPlaying();
  }

  /** Resume a saved session (mid-game or finished) or show the intro / play. */
  function boot(): void {
    const saved = opts.persist ? loadProgress(puzzle.id) : null;
    if (saved && saved.phase !== 'intro') {
      game.restore(saved);
      for (const box of game.staging) for (const id of box) if (id) renderer.stageToPanel(id);
      for (const s of game.solved) {
        const group = puzzle.groups.find((g) => g.id === s.groupId)!;
        renderer.lockItems([...group.itemIds]);
      }
      hud.setMistakes(game.mistakes);
      hud.renderPanel(panelModel());
      pushAnchors();
      renderer.powerOnScreen();
      refreshScreen();

      if (game.phase === 'playing') {
        drag.enabled = true;
        keyboard.enabled = true;
        hud.setPlayable(true);
        hud.showMessage('Welcome back — your desk is as you left it.');
      } else {
        hud.setPlayable(false);
        showResults();
      }
      return;
    }
    if (opts.showIntro) {
      hud.setPlayable(false);
      hud.renderPanel(panelModel());
      pushAnchors();
      hud.showIntro();
      refreshScreen();
    } else {
      // Preview / no-intro boot: straight to the desk, powered on and playable.
      hud.renderPanel(panelModel());
      pushAnchors();
      startPlaying();
    }
  }

  // ── on-CRT menu ─────────────────────────────────────────────────────
  const index = opts.index ?? null;
  let menuActive = false;
  let gameBooted = false;
  let menuView: 'main' | 'archive' = 'main';
  // Keep a real selection at all times. The first row is visibly the primary
  // action, so Enter/Space should activate it without requiring a throwaway
  // arrow-key press first.
  let menuHover = 0;

  const currentEntry = () =>
    index ? index.puzzles.find((p) => p.id === index.current) ?? index.puzzles[0] ?? null : null;

  function menuModel(): ScreenMenuModel {
    if (menuView === 'archive' && index) {
      const rows: ScreenMenuRow[] = index.puzzles.map((p) => ({
        label: p.title,
        sub: `${p.date}${p.id === index.current ? '   · this week' : ''}`,
        current: p.id === index.current,
      }));
      rows.push({ label: '< BACK' });
      return { title: GAME_TITLE, view: 'archive', rows, hovered: menuHover };
    }
    const cur = currentEntry();
    return {
      title: GAME_TITLE,
      view: 'main',
      rows: [
        { label: 'PLAY PUZZLE', sub: cur ? `${cur.title} — ${cur.date ?? ''}` : '' },
        { label: 'PUZZLE ARCHIVE' },
      ],
      hovered: menuHover,
    };
  }

  const pushMenu = (): void => renderer.setScreenMenu(menuModel());

  function showMenuView(view: 'main' | 'archive'): void {
    menuView = view;
    menuHover = 0;
    pushMenu();
    const model = menuModel();
    const selected = model.rows[menuHover];
    hud.announce(
      `${view === 'main' ? 'Main menu' : 'Puzzle archive'}. ${selected?.label ?? ''}. ` +
        'Use arrow keys to choose and Enter to select.',
    );
  }

  function openMenu(): void {
    if (!opts.crtMenu || menuActive) return;
    menuActive = true;
    drag.enabled = false;
    keyboard.enabled = false;
    // Choreographed exit: fade/slide the HUD out immediately (before the static
    // burst), rather than snapping it away with display:none.
    hud.hudExit();
    hud.hideIntro();
    bubble.hide();
    renderer.setMenuMode(true);
    showMenuView('main');
    renderer.focusCamera('screen', () => sceneWrap.focus({ preventScroll: true }), 'menu');
  }

  function playFromMenu(): void {
    if (!menuActive) return;
    menuActive = false;
    menuHover = 0;
    sceneWrap.classList.remove('cursor-point');
    renderer.focusCamera('desk', () => {
      renderer.setMenuMode(false);
      if (!gameBooted) {
        gameBooted = true;
        boot();
      } else {
        resumeAfterMenu();
      }
      // Choreographed entrance once the desk pose lands (after the panel has
      // been (re)rendered so the boxes are in place to stagger in).
      hud.hudEnter();
    }, 'terminal');
  }

  function resumeAfterMenu(): void {
    const playing = game.phase === 'playing';
    drag.enabled = playing;
    keyboard.enabled = playing;
    hud.setPlayable(game.phase !== 'intro');
    refreshScreen();
    if (playing) sceneWrap.focus({ preventScroll: true });
  }

  function handleMenuSelect(rowIndex: number): void {
    const model = menuModel();
    if (!model.rows[rowIndex]) return;
    if (menuView === 'main') {
      if (rowIndex === 0) playFromMenu();
      else showMenuView('archive');
      return;
    }
    if (rowIndex === model.rows.length - 1) {
      showMenuView('main');
      return;
    }
    const entry = index?.puzzles[rowIndex];
    if (!entry) return;
    if (entry.id === index?.current) {
      playFromMenu();
      return;
    }
    // A DIFFERENT puzzle → let the host reload into the zoom-out for it.
    opts.onArchiveSelect?.(entry.id);
  }

  // Menu pointer path (raycast the screen mesh → menu row hit regions).
  const onScenePointerMove = (e: PointerEvent): void => {
    if (!menuActive) return;
    const row = renderer.menuRowAt(e.clientX, e.clientY);
    // Leaving a row should not erase the keyboard selection. Keeping the last
    // selection makes the visible caret and Enter behavior agree after mixed
    // mouse/keyboard use.
    if (row !== null && row !== menuHover) {
      menuHover = row;
      pushMenu();
    }
    sceneWrap.classList.toggle('cursor-point', row !== null);
  };
  const onSceneClick = (e: MouseEvent): void => {
    if (!menuActive) return;
    const row = renderer.menuRowAt(e.clientX, e.clientY);
    if (row !== null) handleMenuSelect(row);
  };
  sceneWrap.addEventListener('pointermove', onScenePointerMove);
  sceneWrap.addEventListener('click', onSceneClick);

  function moveMenuSelection(delta: number): void {
    const n = menuModel().rows.length;
    if (n === 0) return;
    const start = menuHover < 0 ? (delta > 0 ? -1 : 0) : menuHover;
    menuHover = (start + delta + n) % n;
    pushMenu();
    const row = menuModel().rows[menuHover];
    if (row) hud.announce(`${row.label}${row.sub ? `. ${row.sub}` : ''}`);
    audio.play('ui');
  }
  const onSceneKey = (e: KeyboardEvent): void => {
    if (!menuActive) return;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        e.preventDefault();
        moveMenuSelection(1);
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        e.preventDefault();
        moveMenuSelection(-1);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (menuHover >= 0) {
          audio.play('ui');
          handleMenuSelect(menuHover);
        }
        break;
      case 'Escape':
        e.preventDefault();
        if (menuView === 'archive') {
          audio.play('ui');
          showMenuView('main');
        }
        break;
    }
  };
  sceneWrap.addEventListener('keydown', onSceneKey);

  // ── boot loading sequence (Round 19) ────────────────────────────────
  // Every boot waits on the shared asset tracker so nothing pops in mid-play.
  // The menu boot shows the loading bar ON the CRT (the screen overfills the
  // viewport, hiding the desk streaming in behind it). Desk-pose boots (deep
  // links, preview) show a quick DOM phosphor overlay instead.
  let loadingUnsub: (() => void) | null = null;
  let loadingOverlay: LoadingOverlay | null = null;

  // Loading sound cues (Round 21): a soft tick per completed task line + a
  // warmer note when the bar fills. Gesture-gated by the browser — silent on a
  // fresh visit until the first interaction (AudioManager drops them quietly).
  renderer.onLoadingCue((kind) => audio.play(kind === 'tick' ? 'load_tick' : 'load_done'));

  // HIGH-RES slide images are OFF the boot path: prefetch them in the
  // background once the boot load completes, so the eyepiece view usually has
  // them warm (and shows its DEVELOPING shimmer when opened early).
  function prefetchScopeImages(): void {
    for (const item of puzzle.items) {
      if (item.zone !== 'rack' || !item.scope?.image) continue;
      void resolveImageRef(item.scope.image).then((url) => {
        if (url) new Image().src = url;
      });
    }
  }
  {
    const unsubPrefetch = bootProgress.onChange(() => {
      if (bootProgress.complete) {
        unsubPrefetch();
        prefetchScopeImages();
      }
    });
    if (bootProgress.complete) {
      unsubPrefetch();
      prefetchScopeImages();
    }
  }

  if (opts.crtMenu && opts.menuStart) {
    // CRT loading → menu. Input stays disabled until the bar runs out; the
    // readout then FADES to the menu (Round 21 — no static between them; the
    // static machinery still covers Play/menu camera zooms).
    drag.enabled = false;
    keyboard.enabled = false;
    hud.setPlayable(false);
    hud.setTopVisible(false);
    renderer.setMenuMode(true);
    renderer.snapCamera('screen');
    showMenuView('main'); // menu model ready to draw the instant the mode flips
    renderer.beginLoading(() => {
      renderer.fadeScreenMode('menu', () => {
        menuActive = true;
        sceneWrap.focus({ preventScroll: true });
      });
    });
    loadingUnsub = bootProgress.onChange((v) => renderer.setLoadingProgress(v));
    renderer.setLoadingProgress(bootProgress.value());
    bootProgress.seal();
  } else {
    // Desk-pose boots: a minimal DOM phosphor overlay, removed on completion.
    loadingOverlay = createLoadingOverlay(host);
    const proceed = (): void => {
      loadingOverlay?.remove();
      loadingOverlay = null;
      if (opts.crtMenu && opts.viaMenuTransition) {
        hud.setTopVisible(false);
        renderer.setMenuMode(true);
        renderer.setScreenMode('menu');
        showMenuView('main');
        renderer.snapCamera('screen');
        renderer.focusCamera('desk', () => {
          renderer.setMenuMode(false);
          gameBooted = true;
          boot();
          hud.hudEnter();
        }, 'terminal');
      } else {
        gameBooted = true;
        boot();
        // Deep-link / preview route (no CRT menu): a subtle entrance, no delay.
        hud.hudEnter();
      }
    };
    bootProgress.seal();
    if (bootProgress.complete) {
      loadingOverlay.setProgress(1);
      proceed();
    } else {
      loadingUnsub = bootProgress.onChange((v) => {
        loadingOverlay?.setProgress(v);
        if (bootProgress.complete) {
          loadingUnsub?.();
          loadingUnsub = null;
          proceed();
        }
      });
      loadingOverlay.setProgress(bootProgress.value());
    }
  }

  // Slots move on resize — rebuild anchors after the DOM has reflowed.
  const onWindowResize = (): void => {
    requestAnimationFrame(pushAnchors);
  };
  addEventListener('resize', onWindowResize);

  // ── window debug handle (DEV only) ──────────────────────────────────
  const handleName = opts.handleName ?? '__deskPuzzle';
  const handle = {
    game,
    renderer,
    audio,
    puzzle,
    hud,
    bubble,
    drag,
    keyboard,
    eyepiece: {
      view: eyepiece,
      open: () => openEyepiece(),
      close: () => closeEyepiece(),
    },
    progress: bootProgress,
    menu: {
      get active() {
        return menuActive;
      },
      get view() {
        return menuView;
      },
      model: () => menuModel(),
      rowCount: () => menuModel().rows.length,
      hover: (i: number) => {
        menuHover = i;
        pushMenu();
      },
      select: (i: number) => handleMenuSelect(i),
      open: () => openMenu(),
    },
  };
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>)[handleName] = handle;
  }

  // ── the disposable instance ─────────────────────────────────────────
  return {
    game,
    renderer,
    puzzle,
    dispose(): void {
      loadingUnsub?.();
      loadingOverlay?.remove();
      drag.dispose();
      sceneWrap.removeEventListener('keydown', onDragModeKey);
      keyboard.dispose();
      removeEventListener('resize', onWindowResize);
      removeEventListener('pointerdown', unlock);
      removeEventListener('keydown', unlock);
      eyepiece.dispose();
      bubble.dispose();
      renderer.dispose(); // cancels rAF, removes the canvas + its own resize listener
      hud.dispose();
      sceneWrap.remove();
      if (import.meta.env.DEV) {
        const w = window as unknown as Record<string, unknown>;
        if (w[handleName] === handle) delete w[handleName];
      }
    },
  };
}
