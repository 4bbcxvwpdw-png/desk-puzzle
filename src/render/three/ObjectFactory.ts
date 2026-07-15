/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — clue object placeholders
 * ══════════════════════════════════════════════════════════════════
 * One build function per ItemStyle. Each returns a THREE.Group whose
 * origin is the object's visual center and whose +z face carries the
 * label. Swap any of these for a real model: load the GLTF, attach the
 * label texture to its designated label surface, keep the origin
 * convention, done — interaction code never changes because every
 * descendant is tagged with userData.itemId by the renderer.
 *
 * Every clue face is WORDLESS — a colored paper/liquid with a seeded
 * scribble (see labelTexture.ts). Identity lives in the 2D hover info
 * bubble (ui/infoBubble.ts), never on the object.
 *
 * Two styles are their own 3D objects, not flat faces: 'tile' (the
 * anonymous glass microscope slide — a faint H&E smear + a frosted end,
 * revealed on the CRT under the scope) and 'tube' (a glass test tube with
 * colored liquid, standing in the wooden rack).
 */
import * as THREE from 'three';
import type { ItemStyle } from '../../content/sceneLayout';
import type { PuzzleItem } from '../../content/types';
import { makeFaceTexture, LABEL_STYLES } from './labelTexture';

export const FACE_SIZES: Record<ItemStyle, { w: number; h: number }> = {
  sticky: { w: 1.05, h: 1.05 },
  document: { w: 0.95, h: 1.35 }, // clearly rectangular, portrait paper
  tile: { w: 1.1, h: 0.5 }, // glass microscope slide (LANDSCAPE — long edge down)
  tube: { w: 0.28, h: 1.1 }, // glass test tube (standing in the rack)
  card: { w: 1.15, h: 0.75 },
};

/** Fallback liquid colors for test tubes (by slot), if `appearance.color` omits. */
const TUBE_HUES = ['#4fa36c', '#b3563e', '#3e6fb3', '#b39a3e'];

export interface ClueBuild {
  group: THREE.Group;
  /** Materials whose emissive the renderer animates for hover/focus glow. */
  glowMaterials: THREE.MeshStandardMaterial[];
}

export function buildClueObject(item: PuzzleItem, style: ItemStyle, slotIndex?: number): ClueBuild {
  const { w, h } = FACE_SIZES[style];

  if (style === 'tile') return buildGlassSlide(item, w, h, slotIndex);
  if (style === 'tube') return buildTestTube(item, w, h, slotIndex);

  const spec = LABEL_STYLES[style];
  const labelTex = makeFaceTexture(item, style, w / h);
  const faceMat = new THREE.MeshStandardMaterial({
    map: labelTex,
    roughness: 0.8,
    metalness: 0,
    emissive: 0xffffff,
    emissiveMap: labelTex,
    emissiveIntensity: 0, // hover/focus glow lights the label itself
  });
  const edgeMat = new THREE.MeshStandardMaterial({ color: spec.edge, roughness: 0.85 });

  const group = new THREE.Group();
  const glowMaterials: THREE.MeshStandardMaterial[] = [faceMat, edgeMat];

  switch (style) {
    case 'sticky': {
      // A slightly thick note so it drops a real shadow on the corkboard.
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.045), sixSided(faceMat, edgeMat));
      const pin = new THREE.Mesh(
        new THREE.SphereGeometry(0.055, 10, 10),
        new THREE.MeshStandardMaterial({ color: 0xc23b2e, roughness: 0.3 }),
      );
      pin.position.set(0, h / 2 - 0.1, 0.06);
      group.add(body, pin);
      break;
    }
    case 'document': {
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), sixSided(faceMat, edgeMat));
      body.rotation.x = -Math.PI / 2; // documents lie flat; label faces up
      group.add(body);
      break;
    }
    case 'card': {
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), sixSided(faceMat, edgeMat));
      group.add(body);
      break;
    }
  }

  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return { group, glowMaterials };
}

/**
 * Anonymous glass microscope slide (Round 23: LANDSCAPE — long edge down, like
 * the real lab slides in Thirth's tray photos): translucent glass with a frosted
 * label band on ONE short END (the −x end here, kept consistent) carrying a
 * single pencil-gray letter (A..F, from the slide's slot index within its zone —
 * matches the CRT "slide a/b/c/d" feed), plus a barely-visible H&E smear seeded
 * by the item id so each slide's smear differs subtly. No other text anywhere.
 *
 * The broad face sits on ±z (canonical: label toward +z / the camera), so the
 * carry/staging/eyepiece systems keep working unchanged — the EDGE-ON packing in
 * the tray comes purely from the 'row' arranger yawing the group +π/2.
 */
function buildGlassSlide(item: PuzzleItem, w: number, h: number, slotIndex?: number): ClueBuild {
  const group = new THREE.Group();

  // Full physical glass, matched to the test-tube treatment (Thirth likes the
  // tube look): transmission 1 + IOR 1.5 so the clear slide body genuinely
  // refracts the desk/wall behind it. Thickness is bumped a touch over the old
  // 0.02 so the refraction actually reads across this thin plate — but kept
  // small enough that the thin geometry doesn't shimmer. The frosted band +
  // pencil letter (below) stay plain opaque materials, untouched.
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xdfe9e6,
    roughness: 0.06,
    metalness: 0,
    transmission: 1,
    ior: 1.5,
    thickness: 0.04,
  });
  const glass = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.035), glassMat);

  // Frosted END band (where a real slide is pencil-labeled): a vertical strip at
  // the slide's −x short end, near-white frost with the letter in soft graphite.
  const bandW = 0.26;
  const letter = slotIndex !== undefined ? ('ABCDEF'[slotIndex] ?? '') : '';
  const frostTex = makeFrostTexture(letter);
  const frostMat = new THREE.MeshStandardMaterial({
    map: frostTex,
    color: 0xffffff,
    roughness: 0.9,
    transparent: true,
    opacity: 0.92,
  });
  const frost = new THREE.Mesh(new THREE.PlaneGeometry(bandW, h - 0.04), frostMat);
  frost.position.set(-(w / 2 - bandW / 2), 0, 0.02);
  frost.userData.frostLetter = letter; // testability: assert against main's slideLetter

  // Faint H&E smear over the rest of the face (offset toward the +x end, clear
  // of the frost band).
  const smearTex = makeSmearTexture(item.id);
  const smearMat = new THREE.MeshStandardMaterial({
    map: smearTex,
    transparent: true,
    roughness: 0.4,
    emissive: 0xffffff,
    emissiveMap: smearTex,
    emissiveIntensity: 0,
  });
  const smear = new THREE.Mesh(new THREE.PlaneGeometry(w - bandW - 0.12, h * 0.72), smearMat);
  smear.position.set(bandW / 2, 0, 0.02);

  group.add(glass, frost, smear);
  // Round 23b: hand the clear-glass material to the renderer so hover can
  // spring it toward a SOLID look (transmission→0). A face-on transmissive
  // plate ghosts out and the pencil letter washes away; de-transmissioning
  // while hovered keeps the face readable. Restored in full on unhover.
  group.userData.tileGlassMat = glassMat;
  // Translucent glass casting a solid shadow reads wrong — receive only.
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) o.receiveShadow = true;
  });
  return { group, glowMaterials: [frostMat, smearMat] };
}

/**
 * Glass test tube standing upright: a translucent glass cylinder with a
 * rounded (hemisphere) bottom and a lip torus at the mouth, holding a
 * colored liquid cylinder capped by a meniscus disc. The liquid color is
 * `appearance.color` (else a per-slot fallback hue). The group origin is
 * the tube's visual center, so the 'tubes' arranger stands it in the rack.
 * Like the glass slide, it RECEIVES shadow only (a translucent tube casting
 * a solid shadow reads wrong). Glow lights the liquid + glass.
 */
function buildTestTube(item: PuzzleItem, w: number, h: number, slotIndex?: number): ClueBuild {
  const group = new THREE.Group();
  const radius = w / 2;
  const bodyH = h * 0.82;

  // Real glass: physical transmission + IOR 1.5 refraction (replaces the old
  // opacity-based fade so it doesn't double-dim). Emissive still drives the
  // hover glow (glassMat is in glowMaterials below). Roughness is nudged up
  // from 0.05 so the key SpotLight's specular is a soft sheen, not a blown
  // white glint (there's no image-based fill to balance it — env intensity is
  // 0 by design). The liquid below is OPAQUE on purpose (see its note).
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xf0f6f4, // very light tint so the liquid shows through true
    roughness: 0.12,
    metalness: 0,
    transmission: 1,
    ior: 1.5,
    thickness: 0.06,
    side: THREE.DoubleSide,
    emissive: 0xdfe9e6,
    emissiveIntensity: 0,
  });
  const glass = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, bodyH, 20, 1, true),
    glassMat,
  );
  // Rounded bottom (lower hemisphere).
  const bottom = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 20, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
    glassMat,
  );
  bottom.position.y = -bodyH / 2;
  // Mouth lip.
  const lip = new THREE.Mesh(new THREE.TorusGeometry(radius, radius * 0.14, 8, 20), glassMat);
  lip.rotation.x = Math.PI / 2;
  lip.position.y = bodyH / 2;

  // Colored liquid: per-item color, else a per-slot fallback hue.
  // MUST be OPAQUE. This is the fix for the "white tubes" bug: three.js builds
  // its transmission background buffer from OPAQUE objects only, so a
  // transparent liquid was invisible to the surrounding transmissive glass —
  // the glass refracted the pale wall behind the tube instead of the liquid,
  // reading as a white/empty tube. Opaque liquid lands in that buffer, so the
  // glass now refracts the colored liquid the way real glass does.
  const liquidColor = item.appearance?.color ?? TUBE_HUES[(slotIndex ?? 0) % TUBE_HUES.length];
  const liquidMat = new THREE.MeshStandardMaterial({
    color: liquidColor,
    roughness: 0.35,
    metalness: 0,
    emissive: liquidColor,
    emissiveIntensity: 0,
  });
  const liquidH = bodyH * 0.5;
  const liquid = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.9, radius * 0.9, liquidH, 20),
    liquidMat,
  );
  liquid.position.y = -bodyH / 2 + radius * 0.4 + liquidH / 2;
  // Meniscus surface disc at the top of the liquid.
  const meniscus = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.9, 20), liquidMat);
  meniscus.rotation.x = -Math.PI / 2;
  meniscus.position.y = liquid.position.y + liquidH / 2;

  group.add(glass, bottom, lip, liquid, meniscus);
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) o.receiveShadow = true;
  });
  // Glow the LIQUID only — NOT the transmissive glass. Driving emissiveIntensity
  // on a transmission material reads as a flat white wash, which is exactly the
  // "tubes turn white on pickup" bug (lift sets glow → 0.4). The liquid emissive
  // still sells the hover/pickup highlight; the glass stays clear and refractive.
  return { group, glowMaterials: [liquidMat] };
}

/**
 * Frosted-band texture: a near-white frosted (portrait) strip with the slide's
 * letter drawn UPRIGHT, centered, in a soft graphite gray, slightly rotated like
 * a quick pencil scrawl. A blank letter yields a plain frosted band. The strip is
 * portrait now (the band sits on the slide's short END, running the full height).
 */
function makeFrostTexture(letter: string): THREE.CanvasTexture {
  const W = 72;
  const H = 128;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  // Near-white frosted background (matches the old flat frost color).
  ctx.fillStyle = '#f2f4ef';
  ctx.fillRect(0, 0, W, H);
  if (letter) {
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate((-4 * Math.PI) / 180); // ~-4°, like hand-written pencil
    ctx.fillStyle = '#6b6f66'; // soft graphite gray
    ctx.font = 'bold 40px "Avenir Next", "Helvetica Neue", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, 0, 1);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft pink/purple tissue smear, mostly transparent. Deterministic per seed.
 *  Landscape now (the slide face is landscape), so blobs read round. */
function makeSmearTexture(seed: string): THREE.CanvasTexture {
  const W = 192;
  const H = 96;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 7; i++) {
    const x = W * (0.25 + rand() * 0.5);
    const y = H * (0.2 + rand() * 0.6);
    const r = 14 + rand() * 26;
    const purple = rand() > 0.6;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, purple ? 'rgba(150, 90, 160, 0.30)' : 'rgba(225, 140, 170, 0.28)');
    g.addColorStop(1, 'rgba(225, 140, 170, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Box with the label on +z and edge material elsewhere. */
function sixSided(
  face: THREE.MeshStandardMaterial,
  edge: THREE.MeshStandardMaterial,
): THREE.Material[] {
  // BoxGeometry material order: +x, -x, +y, -y, +z, -z
  return [edge, edge, edge, edge, face, edge];
}
