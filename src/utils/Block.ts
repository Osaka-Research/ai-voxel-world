export const enum BlockType {
  Air = 0,
  Grass = 1,
  Dirt = 2,
  Stone = 3,
  Sand = 4,
  Plank = 5,
  Brick = 6,
  Water = 7,
  Snow = 8,
  Wood = 9,
  Leaves = 10
}

// Non-solid, non-air block types — never collide, and never occlude a neighboring solid
// block's face (see mesher.ts) since light/sight passes through them.
export const TRANSPARENT_BLOCKS = new Set<number>([BlockType.Water]);

// r, g, b in 0..1 — the base color each block's procedural atlas texture is generated from
// (see world/textures.ts). No longer used directly for vertex coloring.
export const BLOCK_COLOR: Record<number, [number, number, number]> = {
  [BlockType.Grass]: [0.36, 0.62, 0.28],
  [BlockType.Dirt]: [0.48, 0.35, 0.22],
  [BlockType.Stone]: [0.55, 0.55, 0.57],
  [BlockType.Sand]: [0.85, 0.78, 0.55],
  [BlockType.Plank]: [0.72, 0.55, 0.33],
  [BlockType.Brick]: [0.55, 0.22, 0.18],
  [BlockType.Water]: [0.16, 0.4, 0.72],
  [BlockType.Snow]: [0.93, 0.96, 1.0],
  [BlockType.Wood]: [0.36, 0.24, 0.14],
  [BlockType.Leaves]: [0.2, 0.47, 0.16]
};

// Column index (0..ATLAS_COLS-1) each block type occupies in the single-row texture atlas.
export const ATLAS_COLS = 10;
export const BLOCK_ATLAS_INDEX: Record<number, number> = {
  [BlockType.Grass]: 0,
  [BlockType.Dirt]: 1,
  [BlockType.Stone]: 2,
  [BlockType.Sand]: 3,
  [BlockType.Plank]: 4,
  [BlockType.Brick]: 5,
  [BlockType.Water]: 6,
  [BlockType.Snow]: 7,
  [BlockType.Wood]: 8,
  [BlockType.Leaves]: 9
};

export const CHUNK_SIZE = 16;
export const WORLD_HEIGHT = 128; // was 64 — real mountains need real headroom
export const RENDER_DISTANCE = 6; // in chunks
export const WATER_LEVEL = 20; // world-space y of the top water surface — also the sand/grass shoreline cutoff
export const SNOW_LINE = 92; // world-space y — surface turns to snow above this regardless of biome (mountain caps)
export const ROCK_LINE = 80; // world-space y — no soil layer above this, bare stone until the snow cap

// name <-> id lookup so the AI tool layer can speak in plain block names.
export const BLOCK_NAME_TO_ID: Record<string, BlockType> = {
  air: BlockType.Air,
  grass: BlockType.Grass,
  dirt: BlockType.Dirt,
  stone: BlockType.Stone,
  sand: BlockType.Sand,
  plank: BlockType.Plank,
  brick: BlockType.Brick,
  water: BlockType.Water,
  snow: BlockType.Snow,
  wood: BlockType.Wood,
  leaves: BlockType.Leaves
};
export const BLOCK_NAMES = Object.keys(BLOCK_NAME_TO_ID);
