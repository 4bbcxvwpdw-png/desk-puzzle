/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — WORDLESS clue faces
 * ══════════════════════════════════════════════════════════════════
 * Each clue object's readable face is a canvas-drawn texture: a paper
 * color per style (or the item's `appearance.color`), a deterministic
 * seeded scribble, and (if provided) the item's image. There is NO text
 * anywhere on the face — the clue's identity lives in the 2D hover info
 * bubble (ui/infoBubble.ts). Final art can replace these with real
 * textures — only ObjectFactory consumes this module.
 */
import * as THREE from 'three';
import type { ItemStyle } from '../../content/sceneLayout';
import type { PuzzleItem } from '../../content/types';

export interface LabelStyleSpec {
  bg: string;
  ink: string;
  edge: string;
}

/** Paper palette per object style — placeholder but deliberately cohesive. */
export const LABEL_STYLES: Record<ItemStyle, LabelStyleSpec> = {
  sticky: { bg: '#f5df7d', ink: '#4a3f18', edge: '#d9c25e' },
  document: { bg: '#f4efe3', ink: '#33302a', edge: '#d8d2c0' },
  tile: { bg: '#e8e2d2', ink: '#3a352b', edge: '#b9b19a' },
  tube: { bg: '#efe7d6', ink: '#443e30', edge: '#c8bfa6' },
  card: { bg: '#fbf7ee', ink: '#37332c', edge: '#ddd6c4' },
};

/**
 * Draw a WORDLESS clue face: paper color (from `appearance.color`, else the
 * style palette), a seeded scribble, and — if the item has an `image` — the
 * picture drawn large (it loads async and the texture repaints when ready, so
 * the face is never blank).
 */
export function makeFaceTexture(
  item: PuzzleItem,
  style: ItemStyle,
  aspect = 1, // width / height of the target face
): THREE.CanvasTexture {
  const H = 256;
  const W = Math.round(H * aspect);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const spec = LABEL_STYLES[style];
  const bg = item.appearance?.color ?? spec.bg;
  const seed = item.appearance?.seed ?? item.id;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  const paint = (img?: HTMLImageElement) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    // Subtle edge darkening so faces don't read as flat color fills.
    ctx.strokeStyle = spec.edge;
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, W - 10, H - 10);

    if (img) {
      // A real picture takes over most of the face.
      const maxW = W * 0.6;
      const maxH = H * 0.55;
      const scale = Math.min(maxW / img.width, maxH / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    } else {
      drawScribble(ctx, W, H, seed, spec.ink);
    }
    texture.needsUpdate = true;
  };

  paint();
  if (item.image) {
    const img = new Image();
    img.onload = () => paint(img);
    img.onerror = () => console.warn(`[assets] item image failed to load: ${item.image}`);
    img.src = item.image;
  }
  return texture;
}

/**
 * Deterministic wordless scribble: 2–3 wavy strokes plus one accent (an
 * underline or a loose circle), all in the ink color at ~55% alpha. Seeded
 * so each clue looks unique but stays stable across reloads.
 */
function drawScribble(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  seed: string,
  ink: string,
): void {
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(3, W * 0.02);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const strokes = 2 + Math.floor(rand() * 2); // 2 or 3
  for (let i = 0; i < strokes; i++) {
    const y = H * (0.32 + i * 0.16 + rand() * 0.05);
    const x0 = W * (0.16 + rand() * 0.06);
    const x1 = W * (0.78 + rand() * 0.06);
    const cx = W * (0.3 + rand() * 0.4);
    const cy = y + (rand() * 2 - 1) * H * 0.1;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.quadraticCurveTo(cx, cy, x1, y + (rand() * 2 - 1) * H * 0.05);
    ctx.stroke();
  }

  // One accent mark: a loose underline or a circle.
  if (rand() > 0.5) {
    const y = H * (0.72 + rand() * 0.06);
    ctx.beginPath();
    ctx.moveTo(W * 0.24, y);
    ctx.quadraticCurveTo(W * 0.5, y + H * 0.03, W * 0.72, y);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.ellipse(W * 0.5, H * 0.52, W * 0.22, H * 0.17, (rand() * 2 - 1) * 0.35, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}
