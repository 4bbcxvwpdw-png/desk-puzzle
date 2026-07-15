# Sprite drop-in (folder pilot)

The manila folder is the first "real image on a plane" prop. It renders as two flat
planes lying on the desk, one visible at a time (closed ↔ open). Until real art is
supplied, both planes use placeholder canvas textures drawn in code, so the repo ships
no image files.

To use real art, drop two PNGs here — no code changes needed:

| File | View | Suggested size | What it is |
|---|---|---|---|
| `folder-closed.png` | top-down | ~540 × 680 px | A closed manila folder seen from directly above (tab along one edge). |
| `folder-open.png` | top-down | ~540 × 1360 px | An open folder: the flipped-open cover panel (top half of the image) beside the lighter interior panel (bottom half). |

Requirements:

- **PNG with transparency** — anything outside the folder outline should be transparent
  (the material is alpha-tested at 0.4, so soft edges fade cleanly against the desk).
- **Top-down orientation.** The bottom half of `folder-open.png` (the interior panel) maps
  onto the closed folder's footprint; the top half (the flipped cover) extends away from
  where the documents fan out.
- Aspect roughly matching the sizes above (closed ≈ 2.7 × 3.4 desk units, open ≈ 2.7 × 6.8).

On load these replace the placeholder maps automatically (with `SRGBColorSpace` and
anisotropic filtering). If a file is missing or fails to load, the placeholder is kept
silently. The loader lives in `src/render/three/DeskEnvironment.ts` (`buildFolder`).
