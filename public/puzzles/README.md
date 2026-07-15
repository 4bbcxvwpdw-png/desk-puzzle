# Publishing a weekly puzzle

Puzzles are plain JSON served from this folder — publishing is a data drop,
no rebuild:

```
public/puzzles/index.json            the registry (current + archive list)
public/puzzles/<id>.json             one PuzzleCase per puzzle
public/puzzles/images/<id>/…         that puzzle's slide photos (see below)
```

Author in the dev **Puzzle Creator** (`?editor`), then:

To edit the currently published puzzle, choose **Load** and open either
`index.json` or the puzzle file itself. When given `index.json`, the editor
follows its `current` entry and loads the referenced puzzle automatically.

1. **Export Puzzle** — downloads `<id>.json` PLUS one file per microscope
   slide image (e.g. `item-3.jpg`). The JSON references them by relative path
   (`images/<id>/item-3.jpg`).
2. **Export index.json** — downloads the updated registry.
3. Drop `<id>.json` + `index.json` here, and the image files into a new
   `images/<id>/` folder alongside them. Commit.

## Slide images (`scope.image`)

High-res slide photos are **files, not data URIs** — the editor keeps them in
IndexedDB while drafting (`idb:` tokens in the draft JSON) and the export
writes them out as real files so the puzzle JSON stays small. At play time the
game resolves relative `scope.image` paths against this folder and
**lazy-loads them off the boot path** (the loading bar never waits on them;
the eyepiece view shows a brief "DEVELOPING…" shimmer if opened before a photo
has arrived).

Keep photos reasonable (≤ ~4 MB each; the editor warns above that). Bubble
images (`info.image`) are unrelated — they stay small data URIs inside the
JSON.
