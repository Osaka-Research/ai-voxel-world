import * as THREE from "three";
import { BLOCK_COLOR, BLOCK_ATLAS_INDEX, ATLAS_COLS } from "../utils/Block";

const CELL_SIZE = 16; // px per block texture — kept small for a crisp pixel-art look matching the blocky world

// Deterministic pseudo-random in [0,1) — the classic GLSL "random" hack, just needs a fract().
function pseudoRandom(seed: number): number {
  const s = Math.sin(seed * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}

function shadeToRGB([r, g, b]: [number, number, number], seed: number): string {
  const amt = (pseudoRandom(seed) - 0.5) * 0.22; // ±11% per-pixel brightness noise
  const speck = pseudoRandom(seed * 3.7 + 91) < 0.08 ? -0.12 : 0; // occasional darker fleck for texture
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const rr = clamp(r + amt + speck);
  const gg = clamp(g + amt + speck);
  const bb = clamp(b + amt + speck);
  return `rgb(${Math.round(rr * 255)},${Math.round(gg * 255)},${Math.round(bb * 255)})`;
}

/**
 * Builds a single-row texture atlas (one cell per block type) entirely procedurally on a
 * canvas — no external image assets, keeping this project 100% client-side/self-contained.
 * Real per-pixel noise instead of a flat fill, so terrain reads as textured, not painted.
 */
export function buildBlockAtlas(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = CELL_SIZE * ATLAS_COLS;
  canvas.height = CELL_SIZE;
  const ctx = canvas.getContext("2d")!;

  for (const [typeStr, color] of Object.entries(BLOCK_COLOR)) {
    const type = Number(typeStr);
    const cell = BLOCK_ATLAS_INDEX[type];
    if (cell === undefined) continue;
    const originX = cell * CELL_SIZE;
    for (let y = 0; y < CELL_SIZE; y++) {
      for (let x = 0; x < CELL_SIZE; x++) {
        ctx.fillStyle = shadeToRGB(color as [number, number, number], x * 13.1 + y * 7.7 + cell * 91.3);
        ctx.fillRect(originX + x, y, 1, 1);
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter; // pixelated, not blurry — matches the voxel aesthetic
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping; // each cell renders once per block face, no tiling within a cell
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Night sky dome texture — deep gradient plus a scattered starfield and a soft horizon
 * glow, all canvas-drawn (same procedural, no-external-assets approach as the block atlas).
 * Meant to be mapped onto the inside of a large BackSide sphere that follows the camera.
 */
export function buildNightSkyTexture(): THREE.Texture {
  const width = 1024;
  const height = 512;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#02030c");
  gradient.addColorStop(0.55, "#050a24");
  gradient.addColorStop(0.82, "#0d1740");
  gradient.addColorStop(1, "#1b2a5c"); // faint horizon glow
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  // Stars thin out near the horizon (bottom) — reads more like a real night sky.
  const starCount = 1400;
  for (let i = 0; i < starCount; i++) {
    const x = pseudoRandom(i * 7.13 + 1) * width;
    const y = pseudoRandom(i * 3.71 + 51) * height * 0.82;
    const brightness = pseudoRandom(i * 5.29 + 200);
    const size = brightness > 0.93 ? 1.8 : brightness > 0.75 ? 1.1 : 0.6;
    const alpha = 0.35 + brightness * 0.65;
    ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Procedural moon face — soft grey shading with a scatter of darker crater blotches. */
export function buildMoonTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#dfe3ea";
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 26; i++) {
    const cx = pseudoRandom(i * 9.17 + 11) * size;
    const cy = pseudoRandom(i * 4.63 + 77) * size;
    const r = 3 + pseudoRandom(i * 6.31 + 33) * 9;
    const shade = 190 - Math.round(pseudoRandom(i * 2.11 + 5) * 45);
    ctx.fillStyle = `rgba(${shade},${shade},${shade + 4},0.55)`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
