# Hallway video drop-in

Drop a file named **`hallway.mp4`** into this folder and it plays on the corridor
backdrop behind the frosted-glass wall — the dim, blurry "something is going on out
there" panel you glimpse through the privacy glass. No file here → a plain dim
corridor (the default look). No code changes either way (a silent `HEAD` probe
avoids 404 error spam, same as the model drop-in).

## File

| Name | Format |
|---|---|
| `hallway.mp4` | H.264 / mp4, ~720p, a few MB, short seamless loop (5–15 s) |

Guidance:

- **Keep it small.** It ships in the build, sits behind heavy frosting, and loops
  forever — a few MB at ~720p is plenty. Higher resolution is wasted through the
  blur.
- **Loop cleanly.** It plays on repeat with no fade, so a seamless in/out point
  looks best.
- **It plays muted.** Browsers only allow autoplay when muted, so any audio track
  is ignored. If the browser still blocks autoplay, the video starts on the first
  click/tap anywhere in the page (one-time gesture fallback).
- The video is **cover-fitted** to the backdrop's aspect automatically (the longer
  axis is cropped), so it fills the panel without letterbox bars regardless of the
  clip's own aspect ratio.

## The Frost blur slider

How smeared the video looks is the frosted **wall's roughness**, not anything about
the video file. Open the dev server with `?layout` and use the **Frost blur** slider
(range ~0.15–0.8): low = the hallway reads fairly clearly, high = it dissolves into
soft moving color. The value is saved to `layout.json` as `frostBlur` (persisted in
the Layout-Mode override and included in Export), so whatever you dial in ships.

## How it works

The corridor backdrop is a plain plane behind the wall. When `hallway.mp4` is
present it becomes a `THREE.VideoTexture` on that plane (muted, looping,
`playsInline`); the wall in front is a transmissive `MeshPhysicalMaterial` whose
roughness blurs everything behind it. Wiring lives in `buildHallway` /
`tryLoadHallwayVideo` in `src/render/three/DeskEnvironment.ts`.
