# Desk Puzzle Engine

Base framework for a daily "grouping" puzzle (16 clues, 4 hidden groups of 4, in the spirit
of NYT Connections) played on an immersive 3D desk scene instead of a flat grid. This repo is
the **engine + skeleton with placeholder visuals**: the architecture, interaction, animation,
audio, and data model are finished and tested; final art and real puzzle content drop into
clearly marked slots (documented below) without touching the surrounding code.

## Quick start

```bash
npm install
npm run dev      # local dev server with hot reload
npm run build    # typecheck + static build into dist/
npm run preview  # serve the built dist/ locally
```

The sample puzzle loads immediately — sticky notes on the corkboard, documents in the manila
folder (click it to open), anonymous glass slides in the slide box, test tubes in a wooden
rack, loose cards front-left. The clues are **wordless** (colored paper/liquid with a seeded
scribble); hover any clue and, after a short dwell, a 2D info bubble names it. One click
stages any clue into the four group boxes of the 2D panel at the bottom; the 3D clue then
floats just above its slot and stays there after lock-in. Drag a clue onto a specific slot to
place it exactly, or drag a slide onto the microscope to inspect it under the lens. Lock In
each group independently. ESC cancels an in-flight drag, and "Reset Desk" restarts the puzzle.

**Deploying:** `dist/` is fully static (client-side only, relative asset paths via
`base: './'` in [vite.config.ts](vite.config.ts)), so it works on GitHub Pages from any
subpath: build, then publish `dist/` (e.g. with `actions/deploy-pages` or by pushing it to a
`gh-pages` branch). No server, no services.

## Rendering approach: real-time 3D (option A, Three.js)

The previous attempt composited flat DOM objects over a photo background and read as a
collage: the overlays could never share the photo's perspective, lighting, color grade, or
shadows. This framework uses a real-time Three.js scene because that failure mode becomes
**structurally impossible**:

- **One camera** → every object is in correct perspective at every resolution, always.
- **One light rig** (the desk lamp is a real `SpotLight` key, plus fills) → one consistent
  color grade across every object, including anything added later.
- **One shadow map** → objects ground themselves on the desk and each other automatically;
  a dragged item's shadow moves with it for free.
- The CRT is a live `CanvasTexture`, so the "dynamic screen" is genuinely *in* the scene,
  lit and vignetted like everything else.

Placeholders are simple primitives with canvas-drawn label faces. Swapping in photoreal GLTF
models changes nothing about interaction, animation, layout, or game logic (see
[Swapping in final art](#swapping-in-final-art-assets)).

## Architecture

```
src/
  main.ts                        composition root — wires everything; the only file that knows all modules
  content/
    types.ts                     CONTENT: data model (PuzzleCase / PuzzleGroup / PuzzleItem) + validator
    samplePuzzle.ts              CONTENT: the swappable sample CASE (edit/replace for a new puzzle)
    sceneLayout.ts               CONTENT: the SET — zone anchors, tray/monitor/lamp positions, in desk units
  core/
    game.ts                      pure game-state machine (intro → playing → won|lost → results); zero DOM
    persistence.ts               localStorage save/resume, one slot per puzzle id
    events.ts                    tiny typed event emitter
  render/
    SceneRenderer.ts             RENDERING: the renderer interface — the swap boundary
    three/
      ThreeSceneRenderer.ts      RENDERING: Three.js implementation (camera, light rig, springs, raycast)
      DeskEnvironment.ts         ASSETS: static props (desk, CRT, corkboard, lamp, tray, mug, …)
      ObjectFactory.ts           ASSETS: clue-object placeholders (sticky/document/tile/tube/card)
      labelTexture.ts            ASSETS: canvas-drawn WORDLESS faces (seeded scribble + optional image)
      arrangers.ts               pure N-item layout functions per zone (grid/fan/row/tubes/scatter)
      ScreenSurface.ts           the CRT terminal: CanvasTexture, power-on sweep, scanlines
  interaction/
    DragController.ts            Pointer Events: hover, click-vs-drag threshold, slot/microscope drops, ESC-cancel
    KeyboardController.ts        arrow-key navigation, Enter/Space staging, aria-live announcements
  animation/
    spring.ts                    ANIMATION: damped springs + feel presets (nothing tweens linearly)
    animator.ts                  single frame-update registry driven by the render loop
    reducedMotion.ts             live prefers-reduced-motion check (springs snap when set)
  audio/
    AudioManager.ts              AUDIO: procedural Web Audio cues by key name + sample drop-in
  ui/
    hud.ts                       DOM HUD: the 2D staging panel (4 boxes × 4 slots), pips, overlays, anchors
    infoBubble.ts                UI: the 2D hover info bubble (wordless clue → title/text/image, smart placement)
    styles.css                   HUD styling, springy cubic-beziers, reduced-motion collapse
```

**Data flow:** input controllers translate gestures into calls on the pure `Game`; the game
emits events; `main.ts` maps those events onto the renderer (via the interface), the HUD, the
CRT readout, audio, and persistence. Nothing below `main.ts` imports across layers.

### The SET / CASE split

- **SET** ([sceneLayout.ts](src/content/sceneLayout.ts)) — the fixed scene: which zones
  exist, where each anchors (in desk units, never pixels), how each arranges N items, zone
  capacities. Changes only if the scene itself is redesigned.
- **CASE** ([samplePuzzle.ts](src/content/samplePuzzle.ts)) — the swappable daily puzzle.
  A new puzzle is a new CASE object. Zero code changes.

A validator ([types.ts](src/content/types.ts) → `validateCase`) fails loudly at load with a
readable message if content is malformed (wrong counts, duplicate ids, over-capacity zones).

## Extension points

| Marker | Where | What you change there |
|---|---|---|
| **CONTENT** | `public/puzzles/*.json` (runtime puzzles + `index.json`), `src/content/layout.json` (the SET — every position), `puzzleLoader.ts`, `samplePuzzle.ts` (offline fallback), `sceneLayout.ts`, `types.ts` | New puzzles are **runtime JSON in `public/puzzles/`** (author them with the `?editor` Puzzle Creator); `samplePuzzle.ts` is the built-in fallback when the fetch fails; **all scene placements live in `layout.json`** (edit it directly or use Layout Mode below); `sceneLayout.ts` types + loads it; capacities; the data model |
| **RENDERING** | `src/render/SceneRenderer.ts` (interface), `three/ThreeSceneRenderer.ts` | Replace or extend the renderer; lights, camera, tone mapping, quality |
| **ASSETS** | `three/DeskEnvironment.ts`, `three/ObjectFactory.ts`, `three/labelTexture.ts` | Swap placeholder primitives for real models/textures |
| **AUDIO** | `src/audio/AudioManager.ts` (+ `registerSample` calls in `main.ts`) | Replace procedural cues with recordings; add cues |
| **ANIMATION** | `src/animation/spring.ts` (`SPRINGS` presets) | Tune the feel of every motion globally or per use |

Each file carries a banner comment repeating its contract.

## Adding a new puzzle (exact data format)

Puzzles load at **runtime** from `public/puzzles/` as plain JSON — no rebuild to publish one.
The easiest way to author a puzzle is the [Puzzle Creator](#creating-puzzles-editor) (`?editor`),
which exports the two files for you. A puzzle JSON is exactly a `PuzzleCase` (the same shape
`samplePuzzle.ts` uses; that file stays as the built-in offline fallback):

```ts
const puzzle: PuzzleCase = {
  id: 'daily-2026-07-08',        // unique — also the localStorage save-slot key
  title: 'The Daily Desk',
  date: '2026-07-08',            // optional display date
  groups: [                       // exactly 4
    {
      id: 'g1',
      name: 'Units of time',     // revealed on solve
      tier: 3,                   // 1 (easiest) … 4 (hardest) — drives reveal color
      explanation: 'A second, a minute, an hour, and a week all measure time.',
      itemIds: ['second', 'minute', 'hour', 'week'],   // exactly 4, matching items[]
    },
    // … 3 more groups
  ],
  items: [                        // exactly 16, each in exactly one group
    {
      id: 'second',
      label: 'Second',           // used by the CRT readout + aria (the clue is wordless)
      zone: 'rack',              // which scene object holds it (see capacities below)
      info: { title: 'Second', text: 'A unit of time.' }, // shown in the hover bubble
      appearance: { color: '#f6d64a' },                    // OPTIONAL face/liquid color + seed
      image: 'images/clock.png', // OPTIONAL picture, drawn large on the wordless face
    },
    // … 15 more items
  ],
};
```

Zone capacities (from the SET): `corkboard` 6 sticky notes, `folder` 5 documents, `rack` 6
slides, `tubes` 4 test tubes, `deskCards` 4 loose cards — 16 total. Any mix summing to 16
works — every zone auto-arranges to its item count. Shuffle zones relative to groups so
placement never leaks the answer.

### Per-item info & appearance (wordless clues)

The clue OBJECTS carry **no text** — a colored paper/liquid with a deterministic scribble.
Identity lives in the **hover info bubble**, fed by each item's optional `info`:

- `info.title` — the clue's name (falls back to `label` if omitted; give every item at least
  this so the puzzle stays playable).
- `info.text` — an optional second line (a fact or hint).
- `info.image` — an optional picture shown in the bubble (e.g. a real slide crop).

`appearance` tweaks the wordless face: `color` overrides the paper/liquid color (the sample's
five stickies use distinct post-it colors that deliberately don't match the color answers),
and `seed` picks which scribble is drawn (defaults to the item id). **Rack slides stay
anonymous** — their bubble only says "Slide X / View it under the microscope", never the
label. The bubble's hover dwell is `ui.bubbleDelaySec` in `layout.json` (0 = instant), tunable
live in Layout Mode.

## Puzzles: weekly rotation & the archive

Puzzles are served as static JSON from `public/puzzles/`, so a puzzle is a **data drop** — no
code change, no rebuild:

```
public/puzzles/
  index.json          the registry: current puzzle-of-the-week + the full archive list
  sample-001.json     one PuzzleCase per puzzle (any file name; index points at it)
```

`index.json` looks like:

```json
{
  "current": "sample-001",
  "puzzles": [
    { "id": "sample-001", "title": "The Daily Desk", "date": "2026-07-07", "file": "sample-001.json" }
  ]
}
```

- **`current`** is the id shown as "this week" on the menu's Play Puzzle button.
- **`puzzles`** lists every published puzzle (title + date). The menu's **Puzzle Archive** shows
  them all; clicking one plays it. Progress is saved per puzzle id, so each week resumes on its own.

On boot the app fetches `index.json` and shows the **main menu** (Play Puzzle / Puzzle Archive).
`?puzzle=<id>` deep-links straight into a puzzle (skipping the menu); an unknown id, or a failed
index fetch (offline), falls back to the built-in sample with a console warning. The top-bar
**Menu** button returns to the menu by navigating to a clean URL (a dependable full reload).

**Publishing a new weekly puzzle** (from the Puzzle Creator below): export the puzzle JSON and the
updated `index.json`, drop **both** into `public/puzzles/`, and commit. Setting the new puzzle as
`current` automatically demotes the previous one to the archive list.

## Creating puzzles (`?editor`)

A **dev-only** Puzzle Creator builds a puzzle without hand-editing JSON. Open the dev server with
`?editor`: `npm run dev` → `http://localhost:5173/?editor`. It replaces the menu/game with a
full-screen form styled with the game's own fonts and panel look. It is **dev-only and private**:
the whole route sits behind `import.meta.env.DEV`, so production bundlers drop the editor module
entirely — it never ships (verify like Layout Mode: no editor chunk in `dist/`).

What it gives you:

- **Top bar** — Title, auto-slugged **Id** (editable), Date, and a **live validation** status that
  runs the real `caseProblems` check on every keystroke: green **Valid ✓** or the exact list of
  problems in red (a blank template is invalid until every label and group name is filled).
- **Four tier-colored group cards** (reusing `--tier-1…4`), each with name, tier, explanation, and
  its four **item editors**.
- **Item editor** — label (required), a **zone** dropdown showing live remaining capacity
  (`corkboard (3/6 used)`, disabling a full zone), bubble **title** + **text**, a bubble **image**
  (either a path like `images/foo.png` *or* drag-drop / browse to embed the file as a data URI with
  a thumbnail preview, a remove ×, and a size warning past ~400 KB), and **appearance** color (with
  a "default" checkbox) + scribble seed.
- A **capacity strip** (used/capacity per zone, red when over).
- **New**, **Load** (a `.json` file or pasted JSON), **Save Draft** (localStorage; autosaves too),
  **Test Play** (saves the draft and opens `?puzzle=draft` in a new tab), **Export Puzzle**
  (downloads `<id>.json` + copies it), and **Export index.json** (builds an updated registry with
  this puzzle added/replaced and set as `current`). Drop both exported files into `public/puzzles/`.

> **Image note:** an embedded image is stored inline as a data URI *inside the puzzle JSON*, so it
> bloats the file — the editor warns past ~400 KB. For large pictures, prefer the path field and
> ship the image as a normal asset.

## Moving things around (Layout Mode)

Every position in the scene — zones, the monitor, lamp, microscope, and the décor props —
lives in one file: [`src/content/layout.json`](src/content/layout.json). You can edit those
numbers by hand, but there's a faster loop that lets you drag things in the actual 3D scene:

1. **Open** the dev server with `?layout` in the URL: `npm run dev` → visit
   `http://localhost:5173/?layout`. The game boot is skipped; you get a bare scene with a
   Layout-Mode banner and small amber boxes marking each zone anchor.
2. **Arrange.** Click any object to select it (an amber box outlines it, a Blender-style
   axis gizmo appears at its origin — X red, Y green, Z blue — and a side readout shows its
   key + position + rotationY + scale). Then:
   - **Drag the body** to move it on a plane (desk items slide on the desktop, the corkboard
     moves on the wall). A preserved grab offset means a near-horizontal ray can never
     teleport the object out of frame — positions are clamped to the desk box.
   - **Drag an axis arrow** to constrain movement to that one axis (X / Y / Z).
   - **Scroll the wheel** (or press **+ / −**) to scale the selection in 0.02 steps, clamped
     0.3–3×.
   - **Q / E** rotate (rotationY); **arrow keys** nudge (hold **Shift** for ×5).
   - Hold **Ctrl** while dragging to snap positions to a 0.25 grid.
   - **Ctrl / Cmd + Z** undoes the last edit.
   - **Click a clue item** (sticky note, document, slide, tube, card) to select and drag it
     **individually** — its offset is written as a zone-local `slotOverride`, so you can
     fine-place a single note without disturbing the rest of the zone.
   - **Lighting + UI panels** (side readout): six lighting sliders live-apply to the scene;
     the **UI** panel's *bubble delay* slider (0–3 s) sets `ui.bubbleDelaySec` — the hover
     dwell before the info bubble appears. Both persist and Export with the layout.
3. **Export.** Click **Export** — it copies the full `layout.json` to your clipboard *and*
   downloads a `layout.json` file.
4. **Make it code.** Replace `src/content/layout.json` with the exported file (or paste the
   JSON to Claude and ask it to apply). Those positions are now the committed layout.
   **Reset** clears your in-progress edits and reloads.

Your edits also persist to `localStorage` as you go (dev only), so a reload keeps them.
Moving a **zone** moves its clue items live (they follow the zone). **Important:** zone
*rotation* reflow, item re-arrangement, the microscope stage, and the lamp's light aiming
are rebuilt at boot, so after rotating a zone (or moving/scaling the lamp or microscope),
**reload** to see everything settle exactly. Undo restores the layout data; a reload gives
full visual fidelity. Everything is a *visual* preview until you reload or export. Production
builds ignore the override entirely.

## Swapping in final art (ASSETS)

**Clue objects** — [ObjectFactory.ts](src/render/three/ObjectFactory.ts) has one builder per
style (`sticky`, `document`, `tile`, `tube`, `card`). Replace a builder's primitive with a
loaded GLTF (preload once, `.clone()` per item), keep two conventions, and you're done:

1. The group's **origin is the object's visual center**, wordless face toward local +z
   (documents bake their face facing +y — they lie flat; tiles/tubes are their own 3D shapes).
2. Attach the wordless face texture (`makeFaceTexture(item, style, aspect)`) to whatever
   surface should carry it, or replace it entirely — it's only consumed here. Faces carry NO
   text; identity is the hover info bubble's job.

Interaction needs nothing: the renderer tags every descendant mesh with `userData.itemId`,
so raycasting works on any geometry.

**Static props** — [DeskEnvironment.ts](src/render/three/DeskEnvironment.ts) has one
`build*` function per prop (monitor, folder, lamp, slide box, mug, microscope, …), each
returning a group anchored at its base. Replace the function body with a model load;
positions all come from `layout.json` (via `sceneLayout.ts`). Décor props (keyboard, mouse,
mug, phone, pens) are built by id from a small `PROP_BUILDERS` registry, driven by the
`props` array in `layout.json`.

There are **three zero-config drop-in channels** for swapping in real art without touching code:

**1. GLTF models** ([`public/models/`](public/models/README.md)) — drop `<id>.glb` into that
folder and it replaces the matching prop's placeholder mesh: `keyboard`, `mouse`, `mug`,
`phone`, `pen1`/`pen2`/`pen3`, `microscope`, `tubes` (the test-tube rack, footprint 2.9),
`rack`. Each model is auto-scaled to the
prop's footprint, grounded so its base sits on the desk, centered, and given shadows; any
hotspot tag (the microscope) carries over. A missing file is a silent no-op (a `HEAD` probe
avoids 404 spam). Fine-tune position/rotation/scale afterward in Layout Mode. The monitor and
lamp are excluded on purpose (the CRT is a live `CanvasTexture`; the lamp is a procedural
`SpotLight` rig). Loader: `src/render/three/modelDropIn.ts`.

**2. Folder sprite** (pilot of the "real image on a plane" style) — the manila folder is two
flat textured planes (closed ↔ open), swapped instantly. Placeholder canvas textures ship in
code; drop real top-down PNGs into [`public/sprites/`](public/sprites/README.md)
(`folder-closed.png`, `folder-open.png`) and they replace the placeholders automatically with
no code changes.

**3. Hallway video** ([`public/videos/`](public/videos/README.md)) — drop `hallway.mp4` in and it
plays (muted, looping) on the corridor backdrop behind the frosted wall, smeared by the glass.
No file → a plain dim corridor. Dial the smear with Layout Mode's **Frost blur** slider
(`frostBlur` in `layout.json`). Wiring: `buildHallway` in `src/render/three/DeskEnvironment.ts`.

**Lighting/grade** — the rig lives at the top of
[ThreeSceneRenderer.ts](src/render/three/ThreeSceneRenderer.ts) `mount()` (hemisphere +
ambient + fill) and the lamp spotlight in `DeskEnvironment.buildLamp`. Tone mapping and
exposure are set on the WebGLRenderer in the same place.

**Replacing the whole renderer** — implement
[SceneRenderer.ts](src/render/SceneRenderer.ts)'s `SceneRendererAPI` (hit-testing, item
motion, hover/focus, tray/folder effects, screen) and swap one line in `main.ts`. Game
logic, controllers, HUD, audio, and persistence are renderer-agnostic.

## Swapping in real audio (AUDIO)

Every cue is addressed by key: `hover, pickup, drop, stage, unstage, correct, wrong, stamp,
ui, win, lose` (+ the ambient hum). All are procedural Web Audio today (zero files shipped).
To use a recording for any cue:

```ts
audio.registerSample('correct', 'sounds/correct.mp3');
```

A registered sample wins over the procedural recipe for that key. Audio unlocks on the first
user gesture (browser policy), and the mute toggle persists in localStorage.

## Interaction & accessibility summary

- **Click vs drag** share every object: a press becomes a drag only past a 6 px threshold.
- **One click always stages.** Clicking any clue auto-places it into the first open slot;
  clicking a staged clue (or its filled DOM slot) sends it back to the desk. No two-step
  slide behavior — a click never scopes.
- **Staging is a 2D DOM panel** (4 group boxes × 4 SLOT CELLS — all 16 clues can be laid out
  at once), but the DOM slots hold no text: each staged clue's real 3D object **billboards to
  hover just above its slot**, head-on to the camera, and **stays there after lock-in** (a
  correct box locks its four items in place — there is no wall shelf and no solved banners).
- **Slot-level drop targeting:** dragging a clue highlights the exact slot under the pointer;
  dropping there places it in that cell (or the box's first empty cell if taken). Dropping a
  staged clue back onto the desk removes it. Each box has its own Lock In.
- Pickup lifts/scales with spring physics and a real moving shadow.
- **The folder is click-to-toggle**: click it to fan its documents out (they stay out), click
  it again to tuck them away.
- **Scoping = drag a slide onto the microscope.** Slides are anonymous (no label — just glass
  with a faint H&E smear); hover floats one up out of the slide box. Drag one onto the
  microscope (it glows, and the cursor becomes a magnifier) to drop it on the stage — the
  CRT's round MICROSCOPE FEED then shows that slide's unique procedural pattern plus its
  reading.
- **Contextual cursors:** grab over a clue, pointer over the folder, a magnifier while
  dragging a slide over the microscope; grabbing while dragging. **ESC cancels a drag**,
  restoring the item where it was.
- **Keyboard:** focus the scene (Tab), arrows browse items, Enter/Space stages the focused
  item (and sends it back if already staged), Tab reaches the panel's filled slots and Lock
  In buttons natively; focus is drawn in-scene (glow + scale) and announced via `aria-live`.
- **prefers-reduced-motion** collapses springs to instant snaps, disables camera parallax,
  screen flicker, and CSS loops — checked live at the spring source so no caller can forget.
- All scene motion animates transforms only; the HUD animates transform/opacity only.

## State, flow, persistence

`intro → playing → (won | lost) → results` lives in [game.ts](src/core/game.ts) (pure,
event-emitting, no DOM — trivially unit-testable). Four mistake pips deplete in the HUD.
Progress saves to localStorage on every change under the puzzle id; a refresh resumes
mid-game exactly (billboarded slot contents, locked groups, pips), and finished games reopen
on the results panel. Play Again / Reset Desk clears the slot.

## Dev debug handle

In dev builds (`npm run dev`), `window.__deskPuzzle` exposes `{ game, renderer, audio,
puzzle, hud, bubble }` so you can drive the game from the console, e.g.
`__deskPuzzle.game.stageToSlot('red', 0, 0)`. In `?editor`, `window.__puzzleEditor` exposes the
draft state + export helpers, and in `?layout`, `window.__layoutEditor`. All are stripped from
production builds.
