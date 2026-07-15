# DEV-NOTES — workflow crib sheet

## Dev routes (DEV builds only; prod bundles drop all of them)
- `?layout` — Layout Mode: drag/scale/rotate every placed object, slot overrides, all tuning sliders, Export layout.json. `H` collapses the panel.
- `?editor` — Puzzle Creator: split-screen form + live preview, drafts, Export Puzzle (JSON + image files) / index.json.
- `?assets` / `?sounds` — Asset Studio: texture + sound drop-ins with live preview, IndexedDB dev overrides, Export for `public/`.
- `?puzzle=<id>` — deep link straight to a puzzle (desk pose). `?puzzle=draft` boots the editor's localStorage draft.

## Dev handles (window globals, DEV only)
- `__deskPuzzle` — main game: `game`, `renderer`, `audio`, `hud`, `bubble`, `drag`, `keyboard`, `eyepiece.{open,close,view}`, `progress`, `menu.{model,hover,select,open}`. Renderer debug: `debugSeatWorld`, `debugCorkHomes`, `debugGhostCensus`, `debugCompleteTween`, `debugFinishLoading`, `debugPoseMode`, `debugScreenState`.
- `__previewGame` — the Puzzle Creator's embedded instance (same shape). The editor itself is `__puzzleEditor` (`getState`, `exportPuzzleFiles`, `problems`, `previewable`, preview controls).
- `__layoutEditor` — `renderer`, `workingLayout`, `entries` (key → get/setPos/RotY/Scale), `selectItemById`, `applyItemWorldDelta`, `exportJson`, `persistNow`.

## Embedded-preview caveats (the in-tool browser pane)
- rAF is THROTTLED, and PAUSES ENTIRELY when the pane is idle — frame-driven waits can time out. Snap a spring with `.value = .target; .velocity = 0`, or use `renderer.debugCompleteTween()` / `debugFinishLoading()`. If nothing repaints, call `renderer.render` directly (after `cancelAnimationFrame`) rather than waiting on frames.
- Assert synchronously via the handles (JS eval), not by watching pixels; screenshots may catch mid-fade frames.
- `setTimeout` debounces (editor autosave 300 ms, preview rebuild ~700 ms) DO fire normally — wait them out before reading persisted state.

## Layout data flow
`src/content/layout.json` (committed base) → DEV localStorage override `desk-puzzle:layout-override` (written live by Layout Mode) merges over it at boot → "Export" copies the full merged JSON to clipboard/download → paste into `layout.json` to commit. Production ignores the override entirely. Delete the override key to fall back to the file.

## Asset drop-in channels (all 404-tolerant, silent when absent)
- Models: `public/models/<id>.glb` (footprint-fitted, grounded; `monitor.glb` keeps the live CRT canvas). Ship a `<id>.license.txt` alongside anything CC-BY (see `monitor.license.txt`).
- Textures: `public/textures/textures.json` manifest (color/normal/roughness/repeat per surface id + optional HDRI `environment`).
- Sounds: `public/sounds/sounds.json` (cue key → file); files beat procedural recipes. Audio is gesture-gated by browsers.
- Video: `public/videos/hallway.mp4` → frosted-wall backdrop VideoTexture.
- Puzzle slide images: `public/puzzles/images/<puzzleId>/<itemId>.<ext>`, referenced by relative path in `scope.image`; drafts hold IndexedDB `idb:` tokens instead (db `desk-puzzle-images`). See `public/puzzles/README.md`.

## Commit conventions
- Stage `projects/Desk-Puzzle-Engine` + the workspace `GLOBALCONTEXT.md` only. The GLOBALCONTEXT entry is ONE table cell — append `**Round N:** …` to the existing Desk-Puzzle-Engine row, never add a new row.
- NEVER stage: `src/content/layout.json` + `layout.jsin`, `public/models/delete.json` + `keyboard.glb` (Thirth's working tree), workspace `CHANGELOG.md`, `reference/WEEKOVERVIEWCONTEXT.md`, `content/Weekly Prep/`, `content/Quizzes/quiz_scores.json`. `git add` broadly, then `git reset` those.
- Commit with `git commit -F <tempfile>`; end the message with the Co-Authored-By Claude trailer.
- Verify before committing: `npx tsc --noEmit` + `npm run build`, one browser smoke pass, clear any test state you created (localStorage `desk-puzzle:*`, IndexedDB images, layout override — snapshot first in case it's Thirth's).

## Systems in two lines
- **Seat points**: where a slide/tube rests on the microscope/analyzer — a DEVICE-LOCAL offset (`microscope.seatOffset` / `analyzer.seatOffset`, defaults in `sceneLayout.ts`), resolved through the device group's transform at placement (`seatWorld`). Move/scale/swap the device and the seat follows; tuned via Layout Mode "Seat points" + ghost marker.
- **screenFit**: the live CRT canvas plane's rect in monitor-group local space (`monitor.screenFit`: x/y/z/w/h + rx/ry/rz radians). The click hotspot, camera 'screen' pose, and menu safe-rect all re-derive from the plane's actual world transform.
- **Keep-out**: monitor/microscope/analyzer world AABBs (recomputed per pickup) push a carried clue's target LATERALLY to the nearest footprint edge (prefer +z toward the player); drag y is capped near carry height and z clamped in front of the item's home.
- **Sticky scatter**: corkboard notes scatter inside `corkboard.scatterRegion` (board-local center x/y + w/h), seeded per `puzzleId:itemId` (deterministic, never reshuffles), non-overlap by rejection sampling with jittered-grid fallback; a corkboard slotOverride wins over scatter (grid base + offset).
