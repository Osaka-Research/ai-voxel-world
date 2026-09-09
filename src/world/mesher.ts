import { BLOCK_ATLAS_INDEX, ATLAS_COLS, BlockType, CHUNK_SIZE, WORLD_HEIGHT } from "../utils/Block";

export interface MeshBuffers {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
}

const idx = (x: number, y: number, z: number) => x + z * CHUNK_SIZE + y * CHUNK_SIZE * CHUNK_SIZE;

function blockAt(blocks: Uint8Array, x: number, y: number, z: number): BlockType {
  if (x < 0 || x >= CHUNK_SIZE || z < 0 || z >= CHUNK_SIZE || y < 0 || y >= WORLD_HEIGHT) {
    return BlockType.Air; // chunk-border faces get drawn; simple and correct, just not merged with the neighbor chunk.
  }
  return blocks[idx(x, y, z)] as BlockType;
}

// One quad (as two triangles) per exposed face. Not greedy-merged yet — good
// enough for a first pass, worth revisiting once chunk count grows.
const FACES: { dir: [number, number, number]; corners: [number, number, number][] }[] = [
  { dir: [1, 0, 0], corners: [[1,0,0],[1,1,0],[1,1,1],[1,0,0],[1,1,1],[1,0,1]] },
  { dir: [-1, 0, 0], corners: [[0,0,1],[0,1,1],[0,1,0],[0,0,1],[0,1,0],[0,0,0]] },
  { dir: [0, 1, 0], corners: [[0,1,0],[0,1,1],[1,1,1],[0,1,0],[1,1,1],[1,1,0]] },
  { dir: [0, -1, 0], corners: [[0,0,1],[0,0,0],[1,0,0],[0,0,1],[1,0,0],[1,0,1]] },
  { dir: [0, 0, 1], corners: [[1,0,1],[1,1,1],[0,1,1],[1,0,1],[0,1,1],[0,0,1]] },
  { dir: [0, 0, -1], corners: [[0,0,0],[0,1,0],[1,1,0],[0,0,0],[1,1,0],[1,0,0]] }
];

// A face's 2D UV is just its own two non-normal axes' 0/1 corner values — no separate UV
// table needed, they fall straight out of the existing 3D corner coordinates.
function faceUV(dir: [number, number, number], corner: [number, number, number]): [number, number] {
  if (dir[0] !== 0) return [corner[2], corner[1]];
  if (dir[1] !== 0) return [corner[0], corner[2]];
  return [corner[0], corner[1]];
}

class MeshBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uvs: number[] = [];

  addFace(x: number, y: number, z: number, cell: number, face: (typeof FACES)[number]) {
    const [dx, dy, dz] = face.dir;
    const cellWidth = 1 / ATLAS_COLS;
    for (const corner of face.corners) {
      const [cx, cy, cz] = corner;
      this.positions.push(x + cx, y + cy, z + cz);
      this.normals.push(dx, dy, dz);
      const [u, v] = faceUV(face.dir, corner);
      this.uvs.push((cell + u) * cellWidth, v);
    }
  }

  build(): MeshBuffers {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs)
    };
  }
}

/**
 * Two separate meshes per chunk: opaque solid terrain and transparent water. Water never
 * occludes a solid block's face (so terrain behind/under it still renders through it), and
 * doesn't render faces against other water or against solid ground (those are never visible —
 * skips a lot of pointless internal quads inside a big lake).
 */
export function buildCulledMesh(blocks: Uint8Array): { solid: MeshBuffers; water: MeshBuffers } {
  const solid = new MeshBuilder();
  const water = new MeshBuilder();

  for (let y = 0; y < WORLD_HEIGHT; y++) {
    for (let z = 0; z < CHUNK_SIZE; z++) {
      for (let x = 0; x < CHUNK_SIZE; x++) {
        const type = blockAt(blocks, x, y, z);
        if (type === BlockType.Air) continue;
        const isWater = type === BlockType.Water;
        const cell = BLOCK_ATLAS_INDEX[type] ?? 0;

        for (const face of FACES) {
          const [dx, dy, dz] = face.dir;
          const neighbor = blockAt(blocks, x + dx, y + dy, z + dz);

          if (isWater) {
            if (neighbor !== BlockType.Air) continue; // only the surface/side facing open air is ever visible
            water.addFace(x, y, z, cell, face);
          } else {
            if (neighbor !== BlockType.Air && neighbor !== BlockType.Water) continue; // solid neighbor occludes; water doesn't
            solid.addFace(x, y, z, cell, face);
          }
        }
      }
    }
  }

  return { solid: solid.build(), water: water.build() };
}
