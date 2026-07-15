# Texture drop-in (PBR maps + HDRI environment)

Every major desk surface can be re-skinned with real texture maps — no code
changes. Drop the map files into this folder alongside a `textures.json`
manifest and the game loads them at boot (404-tolerant: no manifest, no
problem — the procedural materials stay exactly as built).

## Manifest format

`textures.json` maps a surface id to its maps (paths relative to this folder):

```json
{
  "surfaces": {
    "desk": {
      "color": "desk.color.jpg",
      "normal": "desk.normal.jpg",
      "roughness": "desk.roughness.jpg",
      "repeat": [4, 2.5]
    },
    "wall": { "color": "wall.color.jpg", "repeat": [6, 3] }
  },
  "environment": "env.hdr",
  "environmentIntensity": 1.0
}
```

Every field is optional. A surface entry may carry any subset of `color` /
`normal` / `roughness`; omitted channels keep the procedural look. `repeat` is
the UV tiling `[u, v]` (defaults to the per-surface value below). When a color
map is applied, the material's tint goes white so the map shows true colors.

## Surface ids

| id | Surface | Default repeat |
|---|---|---|
| `desk` | Desk top (walnut) | 4 × 2.5 |
| `skirt` | Desk front skirt | 4 × 1 |
| `wall` | Back wall — now **frosted glass** (see note) | 6 × 3 |
| `floor` | Floor hint | 6 × 6 |
| `cork` | Corkboard cork face | 3 × 2 |
| `corkFrame` | Corkboard frame | 2 × 2 |
| `monitorShell` | CRT body + foot (cream) | 1 × 1 |
| `keyboard` | Keyboard | 2 × 1 |
| `mug` | Coffee mug | 1 × 1 |
| `slideBox` | Red slide box | 2 × 1 |
| `tubeRack` | Tube rack (molded lab plastic) | 2 × 1 |
| `microscopeBrass` | Microscope brass | 1 × 1 |
| `analyzerShell` | Tube analyzer shell (off-white lab plastic) | 1 × 1 |

> **`wall` is now frosted glass.** The back wall is a transmissive
> `MeshPhysicalMaterial` (you barely see the hallway + silhouettes behind it),
> not sage plaster. Its surface id is still registered so a drop-in can't
> crash, but painting an albedo map onto a transmissive wall won't read like a
> normal opaque texture — leave it unmapped unless you know what you're doing.
> No plaster maps ship anymore.
>
> **`tubeRack` ships procedurally** as molded lab plastic (no maps). The id is
> still registered, so you can drop in `tubeRack.*` maps to re-skin it.

## HDRI environment

`environment` names an equirectangular `.hdr` file (loaded with RGBELoader) set
as `scene.environment` — it drives reflections and image-based fill light on
every standard material. `environmentIntensity` (0–2) scales its strength where
the three.js version supports it. Small 1K HDRIs are plenty.

## Where to get maps (CC0, free for any use)

- **ambientCG** (ambientcg.com) — wood, plaster, fabric, metal PBR sets; grab
  the 1K or 2K JPG downloads (Color / NormalGL / Roughness).
- **Poly Haven** (polyhaven.com) — textures AND a huge CC0 HDRI library for the
  environment slot.

Keep files at 1–2K JPG where possible; anything over ~4 MB per surface is heavy
for a web game.

## How to produce these

Open a dev build at `?assets` (the **Asset Studio**, Textures tab). Drag maps
onto any surface's color/normal/roughness slots and watch the live preview;
tune tiling per surface; optionally drop an `.hdr` on the Environment row. The
overrides persist in IndexedDB across reloads and also apply when you boot the
game in dev. Click **Export textures** — it downloads each file renamed
`<surface>.<type>.<ext>` (+ `env.hdr`) plus the `textures.json` manifest. Drop
them all into this folder and commit.

## Precedence

DEV IndexedDB override (Asset Studio, live) > `textures.json` file > procedural
material.

The apply engine lives in `src/render/three/textureDropIn.ts`; surfaces
register their materials in `src/render/three/DeskEnvironment.ts`
(`DeskRefs.surfaces`).
