# public/sounds/ — shipped audio cues

The game ships zero audio by default: every cue is synthesized procedurally in
`src/audio/AudioManager.ts`. To replace any cue with a real recording, drop the
files here alongside a `sounds.json` manifest. At boot the game calls
`audio.loadManifest()`, which fetches `sounds.json` (404-tolerant — nothing here
is fine) and registers each file so it wins over the procedural recipe.

## Manifest format

`sounds.json` maps a cue KEY to a filename in this folder:

```json
{
  "correct": "correct.wav",
  "stamp": "stamp.mp3",
  "hum": "hum.ogg"
}
```

Filenames are `<key>.<ext>` (any browser-decodable format: wav, mp3, ogg, …).
`hum` is the looping ambient bed; it is played looped at a gentle gain.

## Precedence

DEV localStorage override (Sound Studio, live) > `sounds.json` file > procedural
recipe.

## How to produce these

Open the game in a dev build at `?sounds` (the **Sound Studio**). Drag a real
audio file onto any cue to preview it live, then click **Export sounds** — it
downloads each overridden file renamed `<key>.<ext>` plus a `sounds.json`
manifest. Drop those files into this folder and commit them.

## Cue keys

Hover: `hover`, `hover_sticky`, `hover_document`, `hover_tile`, `hover_tube`,
`hover_card`
Actions: `pickup`, `drop`, `stage`, `unstage`, `paper`, `ui`
Feedback: `correct`, `wrong`, `stamp`, `win`, `lose`, `static`
Ambience: `hum` (looping)
