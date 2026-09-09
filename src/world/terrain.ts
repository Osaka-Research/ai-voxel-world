import { createNoise2D, createNoise3D } from "simplex-noise";
import { BlockType, CHUNK_SIZE, WORLD_HEIGHT, WATER_LEVEL, SNOW_LINE, ROCK_LINE } from "../utils/Block";

// Deterministic PRNG from a numeric seed, so a given seed always regenerates
// the same world (needed so we can persist just the seed, not raw voxels).
export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Noise2D = ReturnType<typeof createNoise2D>;
export type Biome = "plains" | "forest" | "desert" | "tundra";

/** Fractal sum of several octaves of the same 2D noise field — smoother, more natural-looking terrain than one raw sample. Returns roughly -1..1. */
function fbm2(noise2D: Noise2D, x: number, z: number, octaves: number, baseFreq: number, gain: number): number {
  let amp = 1;
  let freq = baseFreq;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise2D(x * freq, z * freq) * amp;
    norm += amp;
    amp *= gain;
    freq *= 2;
  }
  return sum / norm;
}

/**
 * Climate from two more sampled fields (temperature, moisture) at the same coordinates —
 * a classic cheap biome model. Reuses the single seeded noise2D at large coordinate offsets
 * instead of needing separate noise instances; those offsets just sample unrelated-looking
 * regions of the same field, which is all a Whittaker-style biome pick needs.
 */
export function biomeAt(noise2D: Noise2D, x: number, z: number): Biome {
  const temperature = fbm2(noise2D, x + 20000, z + 20000, 2, 0.0015, 0.5);
  const moisture = fbm2(noise2D, x + 40000, z + 40000, 2, 0.0015, 0.5);
  if (temperature < -0.25) return "tundra";
  if (temperature > 0.1 && moisture < -0.1) return "desert";
  if (moisture > 0.1) return "forest";
  return "plains";
}

/** Ground height at a world column — continents + hills + masked ridged mountain ranges. */
export function heightAt(noise2D: Noise2D, x: number, z: number): number {
  const base = 30;
  const continent = fbm2(noise2D, x, z, 3, 0.0035, 0.5) * 22;
  const hills = fbm2(noise2D, x + 500, z + 500, 2, 0.02, 0.5) * 8;

  // Mountains only exist inside broad low-frequency "mask" regions (so ranges look like real
  // ranges, not mountains scattered uniformly everywhere), sharpened into ridges/peaks instead
  // of smooth bumps via 1-|noise| and a cubed falloff.
  const mountainMask = Math.max(0, fbm2(noise2D, x + 60000, z + 60000, 2, 0.0022, 0.5));
  const ridge = 1 - Math.abs(noise2D(x * 0.012 + 70000, z * 0.012 + 70000));
  const mountains = Math.pow(ridge, 3) * mountainMask * 58;

  return Math.floor(base + continent + hills + mountains);
}

const idx = (lx: number, y: number, lz: number) => lx + lz * CHUNK_SIZE + y * CHUNK_SIZE * CHUNK_SIZE;

function surfaceBlock(biome: Biome, topY: number): BlockType {
  if (topY > SNOW_LINE) return BlockType.Snow;
  if (biome === "desert") return BlockType.Sand;
  if (biome === "tundra") return BlockType.Snow;
  if (topY < WATER_LEVEL + 2) return BlockType.Sand; // shoreline, regardless of plains/forest
  return BlockType.Grass;
}

/** Deterministic per-column tree: trunk + a round leaf canopy. Only called with room in this chunk for the whole canopy — trees never straddle a chunk boundary. */
function placeTree(blocks: Uint8Array, noise2D: Noise2D, lx: number, lz: number, wx: number, wz: number, topY: number) {
  const trunkHeight = 3 + Math.floor(Math.abs(noise2D(wx * 1.7 + 80000, wz * 1.7 + 80000)) * 3); // 3-5
  const top = Math.min(WORLD_HEIGHT - 1, topY + trunkHeight);

  for (let y = topY; y <= top && y < WORLD_HEIGHT; y++) {
    blocks[idx(lx, y, lz)] = BlockType.Wood;
  }

  const canopyRadius = 2;
  for (let dy = -1; dy <= 2; dy++) {
    const y = top + dy;
    if (y < 0 || y >= WORLD_HEIGHT) continue;
    for (let dx = -canopyRadius; dx <= canopyRadius; dx++) {
      for (let dz = -canopyRadius; dz <= canopyRadius; dz++) {
        const cx = lx + dx;
        const cz = lz + dz;
        if (cx < 0 || cx >= CHUNK_SIZE || cz < 0 || cz >= CHUNK_SIZE) continue; // guaranteed not to trigger — canopy footprint is pre-checked — but stay safe
        const dist = Math.hypot(dx, dz, dy > 0 ? dy * 0.7 : 0);
        if (dist > canopyRadius + 0.4) continue;
        if (blocks[idx(cx, y, cz)] === BlockType.Wood) continue;
        blocks[idx(cx, y, cz)] = BlockType.Leaves;
      }
    }
  }
}

// blocks[x + z * CHUNK_SIZE + y * CHUNK_SIZE * CHUNK_SIZE]
export function generateChunkBlocks(seed: number, cx: number, cz: number): Uint8Array {
  const noise2D = createNoise2D(mulberry32(seed));
  const noise3D = createNoise3D(mulberry32(seed + 1));
  const blocks = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);

  const TREE_MARGIN = 2; // canopy radius — trees within this margin of a chunk edge are skipped rather than write into a neighbor chunk

  for (let lx = 0; lx < CHUNK_SIZE; lx++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wx = cx * CHUNK_SIZE + lx;
      const wz = cz * CHUNK_SIZE + lz;
      const h = Math.min(WORLD_HEIGHT - 1, Math.max(1, heightAt(noise2D, wx, wz)));
      const biome = biomeAt(noise2D, wx, wz);
      const topY = h - 1;

      for (let y = 0; y < h; y++) {
        let type: BlockType;
        if (y < h - 4) type = BlockType.Stone;
        else if (y < h - 1) type = topY > ROCK_LINE ? BlockType.Stone : biome === "desert" ? BlockType.Sand : BlockType.Dirt;
        else type = surfaceBlock(biome, topY);

        // Cave carving — thin winding voids through the stone interior only (never touches the
        // topsoil/surface layer, never within 3 blocks of bedrock), via a high-threshold band of
        // 3D noise (the classic "|noise| > threshold" trick for sheet-like tunnels/caverns
        // instead of scattered pockmarks).
        if (type === BlockType.Stone && y > 3 && y < h - 3) {
          const n = noise3D(wx * 0.07, y * 0.07, wz * 0.07);
          if (Math.abs(n) > 0.82) type = BlockType.Air;
        }

        if (type !== BlockType.Air) blocks[idx(lx, y, lz)] = type;
      }

      // Land below sea level floods up to WATER_LEVEL — lakes/oceans in every low-lying column.
      for (let y = h; y < WATER_LEVEL; y++) {
        blocks[idx(lx, y, lz)] = BlockType.Water;
      }

      // Trees — forest is dense, plains sparse, desert/tundra bare. Skipped near sea level
      // (surfaceBlock already turned those to Sand/Snow) and near chunk edges (see TREE_MARGIN).
      const canPlaceHere = h >= WATER_LEVEL + 2 && lx >= TREE_MARGIN && lx < CHUNK_SIZE - TREE_MARGIN && lz >= TREE_MARGIN && lz < CHUNK_SIZE - TREE_MARGIN;
      if (canPlaceHere && (biome === "forest" || biome === "plains")) {
        const treeChance = noise2D(wx * 0.9 + 90000, wz * 0.9 + 90000);
        const threshold = biome === "forest" ? 0.55 : 0.85;
        if (treeChance > threshold) placeTree(blocks, noise2D, lx, lz, wx, wz, h);
      }
    }
  }

  return blocks;
}
