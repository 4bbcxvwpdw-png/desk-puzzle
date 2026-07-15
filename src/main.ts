/**
 * Composition root — the only file that knows about every module.
 * Wiring: content → game (pure logic) → renderer (SceneRendererAPI) +
 * HUD + audio, with the drag/keyboard controllers translating input
 * into game calls. Swap any box without touching the others:
 *
 *   CONTENT   src/content/samplePuzzle.ts (fallback) + runtime JSON in
 *             public/puzzles/ via content/puzzleLoader.ts (+ sceneLayout.ts)
 *   RENDERING src/render/three/* behind src/render/SceneRenderer.ts
 *   ASSETS    DeskEnvironment.ts / ObjectFactory.ts / labelTexture.ts
 *   AUDIO     src/audio/AudioManager.ts (registerSample to use files)
 *   ANIMATION src/animation/* (spring presets tune the whole feel)
 *
 * BOOT ROUTES (chosen from the URL before any game is built):
 *  - DEV `?editor`  → the Puzzle Creator (dev/puzzleEditor.ts), no game/menu.
 *  - DEV `?layout`  → Layout Mode over the sample scene (dev/layoutEditor.ts).
 *  - `?puzzle=<id>` → skip the menu, start that puzzle (or the draft when
 *    `<id>` is `draft`); an unknown id falls back to the built-in sample.
 *  - otherwise      → the main MENU (Play Puzzle / Puzzle Archive). If the
 *    index can't be fetched (offline), boot the built-in sample directly.
 *
 * The game is constructed inside `startGame(puzzle)`, invoked only after a
 * puzzle is chosen — so the renderer always mounts the scene for the exact
 * puzzle the player picked. Returning to the menu navigates to a clean URL
 * (a dependable full reload with no `?puzzle` param), which re-boots the menu.
 *
 * Interaction summary:
 *  - ONE click always stages a clue (slides included): it drops into the
 *    first open slot; clicking a staged clue (or its filled slot) sends
 *    it back to the desk. The 3D clue billboards to hover just above its
 *    DOM slot and stays there after lock-in.
 *  - Drag a clue onto a specific slot to place it there. Drag a slide
 *    onto the MICROSCOPE to inspect it (the CRT shows its feed).
 *  - Clicking the manila folder toggles it open/closed.
 *  - ESC cancels an in-flight drag; "Reset Desk" restarts the puzzle.
 */
import './ui/styles.css';
import { samplePuzzle } from './content/samplePuzzle';
import type { PuzzleCase } from './content/types';
import { bootGame } from './game/bootGame';
import { loadIndex, loadPuzzle, loadDraftPuzzle, type PuzzleIndex } from './content/puzzleLoader';
import { bootProgress, PROGRESS_WEIGHTS } from './core/progress';

/** Track one JSON fetch in the shared boot tracker (resolves on success OR error). */
async function tracked<T>(key: string, weight: number, p: Promise<T>): Promise<T> {
  bootProgress.register(key, weight);
  try {
    return await p;
  } finally {
    bootProgress.resolve(key);
  }
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app')!;

/** Options that steer how a puzzle boots (menu vs. direct vs. archive-switch). */
interface StartOptions {
  /** The registry, needed to render the on-CRT menu + archive list. */
  index?: PuzzleIndex | null;
  /** Boot INTO the CRT menu (camera zoomed into the monitor), input disabled. */
  menuStart?: boolean;
  /** Arrived via an archive switch (`?puzzle=id&via=menu`): zoom straight out. */
  viaMenuTransition?: boolean;
}

// ── BOOT ROUTER ──────────────────────────────────────────────────────
// DEV Puzzle Creator: `?editor` takes over completely (no menu, no scene).
// Production builds never enter here — the whole branch is behind
// import.meta.env.DEV, so the editor module is dropped from the bundle.
if (import.meta.env.DEV && params.has('editor')) {
  void import('./dev/puzzleEditor').then(({ startPuzzleEditor }) => startPuzzleEditor());
} else if (import.meta.env.DEV && (params.has('sounds') || params.has('assets'))) {
  // DEV Asset Studio: a tabbed tool for replacing procedural sounds AND painting
  // real textures/normals/HDRI onto the scene. `?sounds` opens the Sounds tab,
  // `?assets` opens the Textures tab. Behind import.meta.env.DEV, so the module
  // (and its dev-only sub-modules) are dropped from production builds.
  void import('./dev/assetStudio').then(({ startAssetStudio }) =>
    startAssetStudio(params.has('assets') ? 'textures' : 'sounds'),
  );
} else if (import.meta.env.DEV && params.has('layout')) {
  // Layout Mode needs a mounted scene; boot the sample and let startGame
  // hand the renderer to the layout editor (its own `?layout` branch).
  startGame(samplePuzzle);
} else {
  void bootRoute();
}

/**
 * Resolve the URL/registry into a puzzle, then start it. The MENU now lives
 * INSIDE the CRT (see startGame): a fresh boot loads the current puzzle and
 * mounts the scene zoomed into the monitor showing the phosphor menu.
 *
 * Routes:
 *  - `?puzzle=draft`         → the dev draft, desk pose, no menu.
 *  - `?puzzle=<id>`          → that puzzle, desk pose, no menu (deep link).
 *  - `?puzzle=<id>&via=menu` → that puzzle, but boot STRAIGHT into the
 *                              static+zoom-out from the screen (archive switch).
 *  - (no puzzle param)       → the CRT menu over the current puzzle.
 */
async function bootRoute(): Promise<void> {
  // Fresh boot-progress session (this is the one entry per page load). Loaders
  // report in from here on; the loading UI in bootGame reads the aggregate.
  bootProgress.beginSession();
  const deepId = params.get('puzzle');
  const viaMenu = params.get('via') === 'menu';

  // Deep link to the dev draft (Test Play from the editor).
  if (deepId === 'draft') {
    const draft = loadDraftPuzzle();
    if (draft) {
      startGame(draft);
      return;
    }
    console.warn('No valid draft in localStorage — falling back to the built-in sample.');
    startGame(samplePuzzle);
    return;
  }

  const index = await tracked('index', PROGRESS_WEIGHTS.json, loadIndex());

  // Deep link to a specific published puzzle → skip the menu (desk pose). With
  // `via=menu`, an archive switch just happened: boot into the zoom-out from
  // the screen so it reads as a seamless-enough transition to that puzzle.
  if (deepId) {
    const entry = index?.puzzles.find((p) => p.id === deepId);
    if (entry) {
      try {
        startGame(await tracked('puzzle', PROGRESS_WEIGHTS.json, loadPuzzle(entry)), {
          index,
          viaMenuTransition: viaMenu,
        });
        return;
      } catch (err) {
        console.warn(`Failed to load puzzle "${deepId}":`, err);
      }
    } else {
      console.warn(`Puzzle "${deepId}" is not in the registry — falling back to the built-in sample.`);
    }
    startGame(samplePuzzle);
    return;
  }

  // No deep link → the CRT menu over the current puzzle-of-the-week.
  if (!index || index.puzzles.length === 0) {
    console.warn('Puzzle registry unavailable — starting the built-in sample directly.');
    startGame(samplePuzzle);
    return;
  }
  const currentEntry = index.puzzles.find((p) => p.id === index.current) ?? index.puzzles[0];
  try {
    startGame(await tracked('puzzle', PROGRESS_WEIGHTS.json, loadPuzzle(currentEntry)), {
      index,
      menuStart: true,
    });
  } catch (err) {
    console.warn(`Failed to load the current puzzle "${currentEntry.id}":`, err);
    startGame(samplePuzzle);
  }
}

/**
 * Boot the main-window game for one puzzle. The construction guts now live in
 * game/bootGame.ts; main.ts keeps only the URL routing + the CRT-menu
 * orchestration options. The main window always persists progress, runs the
 * CRT menu, and shows the intro — every prior route behaves exactly as before.
 *
 * `?layout` (dev) routes through here too: bootGame mounts the scene and hands
 * the renderer to the Layout editor instead of building a game (devLayout).
 */
function startGame(puzzle: PuzzleCase, opts: StartOptions = {}): void {
  bootGame(app, puzzle, {
    persist: true,
    crtMenu: true,
    showIntro: true,
    index: opts.index ?? null,
    menuStart: opts.menuStart,
    viaMenuTransition: opts.viaMenuTransition,
    devLayout: import.meta.env.DEV && params.has('layout'),
    handleName: '__deskPuzzle',
    // A DIFFERENT archive puzzle → reload into the zoom-out for it (documented
    // choice — simplest reliable path, avoids an in-place scene rebuild).
    onArchiveSelect: (entryId) =>
      location.assign(`${location.pathname}?puzzle=${encodeURIComponent(entryId)}&via=menu`),
  });
}
