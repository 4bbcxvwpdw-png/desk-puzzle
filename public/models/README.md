# Model drop-in (GLTF props)

Drop a `<id>.glb` file into this folder and it replaces that prop's placeholder
primitive with your real 3D model — no code changes. If a file is absent, the
placeholder stays exactly as built (a silent `HEAD` probe avoids 404 error spam).

## Supported ids

| `<id>.glb` | Prop | Footprint (desk units) |
|---|---|---|
| `keyboard.glb` | Keyboard | 3.8 |
| `mouse.glb` | Mouse | 0.7 |
| `mug.glb` | Coffee mug | 0.9 |
| `phone.glb` | Smartphone | 1.6 |
| `pen1.glb` / `pen2.glb` / `pen3.glb` | Pens | 1.2 each |
| `microscope.glb` | Microscope | 1.5 |
| `tubes.glb` | Test-tube rack | 2.9 |
| `rack.glb` | Slide box | 4.8 |
| `analyzer.glb` | Tube analyzer (benchtop device) | 1.6 |
| `monitor.glb` | CRT monitor (live screen fitted — see below) | 8.4 |

> The desk **lamp OBJECT was removed** (Round 20) — only its SpotLight key-light
> rig remains as an invisible fixture, so there is no `lamp.glb` drop-in anymore.

## Monitor (`monitor.glb`) — keeps the live screen

The CRT's screen is a live `CanvasTexture` (the in-scene terminal / menu /
microscope feed), and the swap keeps it running. On load:

- The placeholder body + foot are replaced by your model; the **live screen
  plane is preserved**.
- The loader searches the model's meshes for one whose **name matches
  `/screen|display|glass|crt/i`**. If found, the live screen plane is moved and
  scaled to sit just proud of that mesh's front face, and the model's own screen
  mesh is hidden — so the terminal appears on the real CRT glass.
- **If no screen-named mesh exists**, the live screen is parked at the front of
  the model's bounding box and a console hint is logged. Name your screen mesh
  (e.g. `Screen`, `CRT_Glass`, `Display`) for an exact fit.
- The screen **click hotspot** and the camera **'screen' zoom pose** both read
  the live plane's world transform, so they track wherever the screen lands.

Author the model so its screen faces **+z** (toward the camera), like the
procedural CRT. If a model loads facing the wrong way, give it a **yaw
correction** in the `MODEL_ROT` table in `src/render/three/DeskEnvironment.ts`
(radians about +y, applied before the model is fitted/grounded) — the shipped
`monitor.glb` uses one so its screen faces the player. As with the lamp, the
fit fully settles after the async load; if you swap it live in Layout Mode the
pose re-solves on the next resize.

### Attribution (shipped `monitor.glb`)

The bundled monitor is CC-BY-4.0 and **must be credited** wherever the project
is shared (full text in `monitor.license.txt`):

> This work is based on "CRT Monitor"
> (https://sketchfab.com/3d-models/crt-monitor-d65167cdb74a458e9931ba3f88f4b5e7)
> by charlel (https://sketchfab.com/charlel2003) licensed under CC-BY-4.0
> (http://creativecommons.org/licenses/by/4.0/).

It is a single baked mesh with **no screen-named mesh**, so it exercises the
fallback above (the live CRT canvas is parked on its front face).

## Auto-scaling and grounding

On load, each model is fitted automatically so you don't have to author it to any
particular scale:

- **Scaled** uniformly so its largest horizontal (x/z) dimension equals the
  footprint above.
- **Grounded** so its bounding-box bottom rests on the desk (y = 0).
- **Centered** on x/z over the prop's anchor.
- All meshes are set to cast + receive shadows, so it grounds into the shared
  light rig like everything else.
- Any `userData.hotspot` tag the placeholder carried (e.g. the microscope) is
  re-applied to the loaded model, so interaction keeps working.

## Fine-tuning

The footprints above are sensible defaults, not final placement. Nudge the exact
position, rotation, and scale of any swapped prop in **Layout Mode** (open the dev
server with `?layout` — see the main README's "Moving things around"). Scale from
Layout Mode is written to `layout.json` as a `scale` field, applied on top of the
auto-fit.

The loader lives in `src/render/three/modelDropIn.ts` (`tryLoadModel`), wired for
each prop in `src/render/three/DeskEnvironment.ts`.
