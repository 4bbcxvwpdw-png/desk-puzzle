/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: CONTENT — the sample CASE
 * ══════════════════════════════════════════════════════════════════
 * This is the swappable puzzle. To ship a new puzzle:
 *   1. Copy this file (or serve a JSON with the same shape and load it —
 *      JSON-file puzzles are planned but not wired yet).
 *   2. Change `id` (it keys the localStorage save slot).
 *   3. Fill in 4 groups x 4 items, and give every item a `zone`.
 *      Zone capacities (see sceneLayout.ts): corkboard 6, folder 5,
 *      rack 6, tubes 4, deskCards 4 — 16 total. Any mix summing to 16
 *      works; the zones auto-arrange to their item count.
 *   4. The clue OBJECTS are WORDLESS — a colored paper/liquid with a
 *      seeded scribble, no text. Identity lives in the hover info bubble:
 *        info: { title?, text?, image? }   ← what the bubble shows
 *      Give every item at least an `info.title` so the puzzle stays
 *      playable; add a `text` line or an `image` for richer clues.
 *   5. Optional per-item look:
 *        appearance: { color?, seed? }      ← face/liquid color + scribble
 *      (Slides in the `rack` zone stay anonymous — their bubble only says
 *      "Slide X / View it under the microscope", never the label.)
 *   6. Optional per-item `image: 'images/foo.png'` also draws on the face.
 *
 * Content below is deliberately neutral placeholder material so the
 * framework runs on first `npm run dev`. The five corkboard stickies use
 * distinct post-it colors that deliberately do NOT match the color-word
 * answers, so color is never a group hint.
 */
import type { PuzzleCase } from './types';

export const samplePuzzle: PuzzleCase = {
  id: 'sample-001',
  title: 'The Daily Desk',
  date: '2026-07-07',
  groups: [
    {
      id: 'g-colors',
      name: 'Colors',
      tier: 1,
      explanation: 'Red, blue, yellow, and green are all colors.',
      itemIds: ['red', 'blue', 'yellow', 'green'],
    },
    {
      id: 'g-chess',
      name: 'Chess pieces',
      tier: 2,
      explanation: 'King, queen, rook, and bishop all move on a chessboard.',
      itemIds: ['king', 'queen', 'rook', 'bishop'],
    },
    {
      id: 'g-time',
      name: 'Units of time',
      tier: 3,
      explanation: 'A second, a minute, an hour, and a week all measure time.',
      itemIds: ['second', 'minute', 'hour', 'week'],
    },
    {
      id: 'g-board',
      name: '___ board',
      tier: 4,
      explanation: 'Key, cork, score, and surf can each come before "board".',
      itemIds: ['key', 'cork', 'score', 'surf'],
    },
  ],
  // Zones are shuffled relative to groups on purpose — where an item
  // sits in the scene should never hint at which group it belongs to.
  items: [
    // Sticky notes on the corkboard (5) — five distinct post-it colors that
    // deliberately do NOT line up with the color-word answers.
    { id: 'red', label: 'Red', zone: 'corkboard', appearance: { color: '#f6d64a' }, info: { title: 'Red', text: 'A primary color.' } },
    { id: 'king', label: 'King', zone: 'corkboard', appearance: { color: '#f28ab2' }, info: { title: 'King' } },
    { id: 'hour', label: 'Hour', zone: 'corkboard', appearance: { color: '#7fc6e8' }, info: { title: 'Hour', text: 'Sixty minutes.' } },
    { id: 'surf', label: 'Surf', zone: 'corkboard', appearance: { color: '#9bd67d' }, info: { title: 'Surf' } },
    { id: 'minute', label: 'Minute', zone: 'corkboard', appearance: { color: '#f4a259' }, info: { title: 'Minute' } },
    // Documents inside the manila folder (4)
    { id: 'blue', label: 'Blue', zone: 'folder', info: { title: 'Blue', text: 'A primary color.' } },
    { id: 'queen', label: 'Queen', zone: 'folder', info: { title: 'Queen' } },
    { id: 'score', label: 'Score', zone: 'folder', info: { title: 'Score', text: 'Twenty.' } },
    { id: 'week', label: 'Week', zone: 'folder', info: { title: 'Week' } },
    // Anonymous glass slides in the slide box (4) — bubble stays microscope-only.
    { id: 'yellow', label: 'Yellow', zone: 'rack', info: { title: 'Yellow' } },
    { id: 'rook', label: 'Rook', zone: 'rack', info: { title: 'Rook' } },
    { id: 'second', label: 'Second', zone: 'rack', info: { title: 'Second' } },
    { id: 'key', label: 'Key', zone: 'rack', info: { title: 'Key' } },
    // Test tubes standing in the wooden rack (2) — demo analyzer readouts so the
    // TUBE ANALYZER station types something out on the first run.
    {
      id: 'green',
      label: 'Green',
      zone: 'tubes',
      info: { title: 'Green', text: 'A secondary color.' },
      analyzer: { lines: ['pH 7.35', 'K+ 4.1 mmol/L', 'glucose 92'] },
    },
    {
      id: 'cork',
      label: 'Cork',
      zone: 'tubes',
      info: { title: 'Cork' },
      analyzer: { lines: ['Na+ 140 mmol/L', 'Cl- 102 mmol/L', 'lactate 1.2'] },
    },
    // Cards lying on the desk (1)
    { id: 'bishop', label: 'Bishop', zone: 'deskCards', info: { title: 'Bishop' } },
  ],
};
