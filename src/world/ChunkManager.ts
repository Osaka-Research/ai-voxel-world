import * as THREE from "three";
import { createNoise2D } from "simplex-noise";
import { BlockType, CHUNK_SIZE, RENDER_DISTANCE, WORLD_HEIGHT } from "../utils/Block";
import { buildCulledMesh } from "./mesher";
import { heightAt, mulberry32 } from "./terrain";
import { buildWaterMaterial } from "./water";
import type { PhysicsWorld } from "./PhysicsWorld";
import type { GenerateRequest, GenerateResponse } from "./protocol";

interface LoadedChunk {
  mesh: THREE.Mesh;
  waterMesh: THREE.Mesh;
  blocks: Uint8Array;
  cx: number;
  cz: number;
}

const key = (cx: number, cz: number) => `${cx},${cz}`;
const idx = (x: number, y: number, z: number) => x + z * CHUNK_SIZE + y * CHUNK_SIZE * CHUNK_SIZE;

export class ChunkManager {
  private scene: THREE.Scene;
  private seed: number;
  private workers: { worker: Worker; busy: boolean }[] = [];
  private loaded = new Map<string, LoadedChunk>();
  private pending = new Set<string>();
  private material: THREE.Material;
  private waterMaterial: THREE.Material;
  private bindWaterOrigin: (mesh: THREE.Mesh, originX: number, originZ: number) => void;
  private lastCenter = { cx: NaN, cz: NaN };
  private physics: PhysicsWorld;
  private noise2D: ReturnType<typeof createNoise2D>;
  // Chunks a hand-placed structure lives in — a regular unload+reload regenerates a chunk from
  // pure terrain noise with no memory of edits made after the once-at-startup replay, so a
  // faraway build (e.g. an objective's house) could silently vanish before the player even
  // reaches it if the streaming ring passed over it and moved on. Pinned chunks are exempt.
  private pinned = new Set<string>();

  constructor(scene: THREE.Scene, seed: number, physics: PhysicsWorld, atlasTexture: THREE.Texture) {
    this.scene = scene;
    this.seed = seed;
    this.physics = physics;
    // Same seeded noise as the worker's terrain generation (see terrain.ts) — lets the main
    // thread compute an exact ground height for a column whose chunk hasn't streamed in yet.
    this.noise2D = createNoise2D(mulberry32(seed));
    this.material = new THREE.MeshLambertMaterial({ map: atlasTexture });
    // Real-time Gerstner-wave ocean shader (TSL, runs on the WebGPU/WebGL2 backend) — see
    // world/water.ts. One shared material for every chunk's water mesh; each mesh feeds it its
    // own chunk origin via bindWaterOrigin so the wave field stays continuous across chunk seams.
    const water = buildWaterMaterial();
    this.waterMaterial = water.material;
    this.bindWaterOrigin = water.bindChunkOrigin;

    const poolSize = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < poolSize; i++) {
      const worker = new Worker(new URL("./chunkWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<GenerateResponse>) => this.onChunkReady(event.data, i);
      this.workers.push({ worker, busy: false });
    }
  }

  update(playerWorldX: number, playerWorldZ: number) {
    const cx = Math.floor(playerWorldX / CHUNK_SIZE);
    const cz = Math.floor(playerWorldZ / CHUNK_SIZE);
    if (cx === this.lastCenter.cx && cz === this.lastCenter.cz) {
      this.dispatchQueued();
      return;
    }
    this.lastCenter = { cx, cz };

    const wanted: [number, number, number][] = []; // cx, cz, distSq
    for (let dx = -RENDER_DISTANCE; dx <= RENDER_DISTANCE; dx++) {
      for (let dz = -RENDER_DISTANCE; dz <= RENDER_DISTANCE; dz++) {
        if (dx * dx + dz * dz > RENDER_DISTANCE * RENDER_DISTANCE) continue;
        wanted.push([cx + dx, cz + dz, dx * dx + dz * dz]);
      }
    }
    wanted.sort((a, b) => a[2] - b[2]);

    for (const [wx, wz] of wanted) {
      const k = key(wx, wz);
      if (!this.loaded.has(k) && !this.pending.has(k)) {
        this.queue.push({ cx: wx, cz: wz, seed: this.seed });
        this.pending.add(k);
      }
    }

    // unload anything far outside the ring
    const unloadDist = RENDER_DISTANCE + 2;
    for (const [k, chunk] of this.loaded) {
      const [lcx, lcz] = k.split(",").map(Number);
      const dx = lcx - cx;
      const dz = lcz - cz;
      if (dx * dx + dz * dz > unloadDist * unloadDist && !this.pinned.has(k)) {
        this.scene.remove(chunk.mesh);
        chunk.mesh.geometry.dispose();
        this.scene.remove(chunk.waterMesh);
        chunk.waterMesh.geometry.dispose();
        this.physics.removeChunk(k);
        this.loaded.delete(k);
      }
    }

    this.dispatchQueued();
  }

  /** Marks every chunk touching this world-space box as exempt from unloading, so a hand-placed structure there survives the player wandering far away and back. */
  pinArea(x1: number, z1: number, x2: number, z2: number) {
    const c1x = Math.floor(x1 / CHUNK_SIZE), c1z = Math.floor(z1 / CHUNK_SIZE);
    const c2x = Math.floor(x2 / CHUNK_SIZE), c2z = Math.floor(z2 / CHUNK_SIZE);
    for (let cx = Math.min(c1x, c2x); cx <= Math.max(c1x, c2x); cx++) {
      for (let cz = Math.min(c1z, c2z); cz <= Math.max(c1z, c2z); cz++) {
        this.pinned.add(key(cx, cz));
      }
    }
  }

  /** Releases every pin — call once whatever was protecting (e.g. a completed objective's building) no longer needs to stick around. */
  unpinAll() {
    this.pinned.clear();
  }

  private queue: GenerateRequest[] = [];

  private dispatchQueued() {
    for (const slot of this.workers) {
      if (slot.busy) continue;
      const job = this.queue.shift();
      if (!job) break;
      slot.busy = true;
      slot.worker.postMessage(job);
    }
  }

  private onChunkReady(data: GenerateResponse, workerIndex: number) {
    this.workers[workerIndex].busy = false;
    const k = key(data.cx, data.cz);
    this.pending.delete(k);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(data.uvs, 2));

    const mesh = new THREE.Mesh(geometry, this.material);
    const originX = data.cx * CHUNK_SIZE;
    const originZ = data.cz * CHUNK_SIZE;
    mesh.position.set(originX, 0, originZ);
    this.scene.add(mesh);

    const waterGeometry = new THREE.BufferGeometry();
    waterGeometry.setAttribute("position", new THREE.BufferAttribute(data.waterPositions, 3));
    waterGeometry.setAttribute("normal", new THREE.BufferAttribute(data.waterNormals, 3));
    waterGeometry.setAttribute("uv", new THREE.BufferAttribute(data.waterUvs, 2));
    const waterMesh = new THREE.Mesh(waterGeometry, this.waterMaterial);
    waterMesh.position.set(originX, 0, originZ);
    this.bindWaterOrigin(waterMesh, originX, originZ);
    this.scene.add(waterMesh);

    // Only the solid mesh becomes a collider — water is walk/fall-through, swum through instead.
    this.physics.setChunkCollider(k, data.positions, originX, originZ);
    this.loaded.set(k, { mesh, waterMesh, blocks: data.blocks, cx: data.cx, cz: data.cz });
    this.dispatchQueued();
  }

  /**
   * Solid means "would collide" — unloaded chunks count as solid so the player can't fall
   * through the world edge while it streams in. Below y=0 is always solid too (bedrock — the
   * world has a real floor), no matter what's been dug or blown out of the bottom layer;
   * without this, clearing through to y=0 (an explosion crater, digging) drops the player into
   * an infinite fall with nothing below to ever catch them.
   */
  isSolid(worldX: number, worldY: number, worldZ: number): boolean {
    if (worldY < 0) return true;
    if (worldY >= WORLD_HEIGHT) return false;

    const cx = Math.floor(worldX / CHUNK_SIZE);
    const cz = Math.floor(worldZ / CHUNK_SIZE);
    const chunk = this.loaded.get(key(cx, cz));
    if (!chunk) return true;

    const lx = worldX - cx * CHUNK_SIZE;
    const lz = worldZ - cz * CHUNK_SIZE;
    const b = chunk.blocks[idx(lx, worldY, lz)];
    return b !== BlockType.Air && b !== BlockType.Water; // water never collides — the player swims through it
  }

  /** True if the block at this world position is water — used for swim/buoyancy checks. */
  isWater(worldX: number, worldY: number, worldZ: number): boolean {
    if (worldY < 0 || worldY >= WORLD_HEIGHT) return false;
    const cx = Math.floor(worldX / CHUNK_SIZE);
    const cz = Math.floor(worldZ / CHUNK_SIZE);
    const chunk = this.loaded.get(key(cx, cz));
    if (!chunk) return false;
    const lx = worldX - cx * CHUNK_SIZE;
    const lz = worldZ - cz * CHUNK_SIZE;
    return chunk.blocks[idx(lx, worldY, lz)] === BlockType.Water;
  }

  /** Set a single world-space block. No-op on unloaded chunks — the AI should only be targeting terrain near the player anyway. */
  setBlock(worldX: number, worldY: number, worldZ: number, block: number): boolean {
    if (worldY < 0 || worldY >= WORLD_HEIGHT) return false;
    const cx = Math.floor(worldX / CHUNK_SIZE);
    const cz = Math.floor(worldZ / CHUNK_SIZE);
    const chunk = this.loaded.get(key(cx, cz));
    if (!chunk) return false;

    const lx = worldX - cx * CHUNK_SIZE;
    const lz = worldZ - cz * CHUNK_SIZE;
    chunk.blocks[idx(lx, worldY, lz)] = block;
    this.remesh(chunk);
    return true;
  }

  /** Fill an axis-aligned box in world space. Clamped to a 48-block span per axis so one AI call can't stall the main thread. */
  fillBox(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, block: number): number {
    const MAX_SPAN = 200; // was 32, then 48 — pushed way up for civilization-scale builds; still finite so one call can't hang the tab
    const clampSpan = (a: number, b: number) => (b - a > MAX_SPAN - 1 ? a + MAX_SPAN - 1 : b);
    const [minX, maxX] = [Math.min(x1, x2), clampSpan(Math.min(x1, x2), Math.max(x1, x2))];
    const [minY, maxY] = [Math.max(0, Math.min(y1, y2)), Math.min(WORLD_HEIGHT - 1, clampSpan(Math.min(y1, y2), Math.max(y1, y2)))];
    const [minZ, maxZ] = [Math.min(z1, z2), clampSpan(Math.min(z1, z2), Math.max(z1, z2))];

    const touched = new Set<LoadedChunk>();
    let count = 0;
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const cx = Math.floor(x / CHUNK_SIZE);
        const cz = Math.floor(z / CHUNK_SIZE);
        const chunk = this.loaded.get(key(cx, cz));
        if (!chunk) continue;
        const lx = x - cx * CHUNK_SIZE;
        const lz = z - cz * CHUNK_SIZE;
        for (let y = minY; y <= maxY; y++) {
          chunk.blocks[idx(lx, y, lz)] = block;
          count++;
        }
        touched.add(chunk);
      }
    }
    for (const chunk of touched) this.remesh(chunk);
    return count;
  }

  /** Fill a sphere in world space. Radius clamped for the same reason as fillBox's span clamp — pushed way up (was 16). */
  fillSphere(cx: number, cy: number, cz: number, radius: number, block: number): number {
    const r = Math.min(60, Math.max(1, radius));
    const minX = cx - r, maxX = cx + r;
    const minY = Math.max(0, cy - r), maxY = Math.min(WORLD_HEIGHT - 1, cy + r);
    const minZ = cz - r, maxZ = cz + r;

    const touched = new Set<LoadedChunk>();
    let count = 0;
    for (let x = Math.floor(minX); x <= maxX; x++) {
      for (let z = Math.floor(minZ); z <= maxZ; z++) {
        const ccx = Math.floor(x / CHUNK_SIZE);
        const ccz = Math.floor(z / CHUNK_SIZE);
        const chunk = this.loaded.get(key(ccx, ccz));
        if (!chunk) continue;
        const lx = x - ccx * CHUNK_SIZE;
        const lz = z - ccz * CHUNK_SIZE;
        for (let y = Math.floor(minY); y <= maxY; y++) {
          const d = Math.hypot(x - cx, y - cy, z - cz);
          if (d > r) continue;
          chunk.blocks[idx(lx, y, lz)] = block;
          count++;
        }
        touched.add(chunk);
      }
    }
    for (const chunk of touched) this.remesh(chunk);
    return count;
  }

  private findGroundAt(chunk: LoadedChunk, lx: number, lz: number): number {
    for (let y = WORLD_HEIGHT - 1; y >= 0; y--) {
      if (chunk.blocks[idx(lx, y, lz)] !== 0) return y;
    }
    return -1;
  }

  /** Ground height at a world (x,z) column, or null if that chunk isn't loaded yet. */
  groundHeightAtWorld(wx: number, wz: number): number | null {
    const ccx = Math.floor(wx / CHUNK_SIZE);
    const ccz = Math.floor(wz / CHUNK_SIZE);
    const chunk = this.loaded.get(key(ccx, ccz));
    if (!chunk) return null;
    const y = this.findGroundAt(chunk, wx - ccx * CHUNK_SIZE, wz - ccz * CHUNK_SIZE);
    return y < 0 ? null : y;
  }

  /** Raw block type at a world (x,y,z), or Stone if that chunk isn't loaded — callers here only use it right after confirming the column is loaded via groundHeightAtWorld. */
  private blockAtWorld(wx: number, wy: number, wz: number): number {
    const cx = Math.floor(wx / CHUNK_SIZE);
    const cz = Math.floor(wz / CHUNK_SIZE);
    const chunk = this.loaded.get(key(cx, cz));
    if (!chunk) return 3;
    return chunk.blocks[idx(wx - cx * CHUNK_SIZE, wy, wz - cz * CHUNK_SIZE)];
  }

  /**
   * Same ground height, computed directly from the terrain noise instead of a loaded chunk's
   * blocks — exact (terrain has no caves/overhangs), and works arbitrarily far from the player.
   * Lets far-away objectives spawn immediately instead of waiting on chunk streaming.
   */
  estimateGroundHeight(wx: number, wz: number): number {
    return Math.min(WORLD_HEIGHT - 1, Math.max(1, heightAt(this.noise2D, wx, wz))) - 1;
  }

  /**
   * Read-only: samples actual ground height along a line so the AI can see the terrain
   * before deciding how to build over it (a bridge, a cutting, a custom grade) instead of
   * blindly guessing or always taking whatever build_road's automatic grading picks.
   */
  getTerrainProfile(x1: number, z1: number, x2: number, z2: number, samples: number) {
    const n = Math.max(2, Math.min(20, samples));
    const points: { x: number; z: number; y: number | null }[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const x = Math.round(x1 + (x2 - x1) * t);
      const z = Math.round(z1 + (z2 - z1) * t);
      points.push({ x, z, y: this.groundHeightAtWorld(x, z) });
    }
    return points;
  }

  /**
   * A road/path segment from (x1,z1) to (x2,z2). One shared height per cross-section (not
   * each column sampling its own raw terrain — that produced a jagged, railway-tie look
   * instead of a straight one), and cut-and-fill (removes hills above road level, builds
   * embankment under dips) so it's never floating or buried, whichever elevation is used.
   *
   * If `heights` is given (2-20 values, e.g. from getTerrainProfile), those are interpolated
   * along the path and used as-is — the AI's own decision (a level bridge over a dip, a custom
   * grade), not engine-guessed. Without it, falls back to automatically following the
   * centerline terrain with slope clamped to 1 block per step.
   *
   * Length clamped per call for the same reason fill_box/fill_sphere clamp their span (pushed
   * way up, was 200) — chain calls end-to-end for an even longer road.
   */
  buildRoad(x1: number, z1: number, x2: number, z2: number, width: number, block: number, heights?: number[]): number {
    const MAX_LENGTH = 800;
    const dx = x2 - x1;
    const dz = z2 - z1;
    const fullLength = Math.hypot(dx, dz);
    if (fullLength < 0.001) return 0;

    const dirX = dx / fullLength;
    const dirZ = dz / fullLength;
    const perpX = -dirZ;
    const perpZ = dirX;
    const halfWidth = Math.min(8, Math.max(1, width)) / 2;
    const steps = Math.ceil(Math.min(fullLength, MAX_LENGTH));

    const touched = new Set<LoadedChunk>();
    const placed = new Set<string>(); // dedupe (adjacent steps can revisit the same column)
    let count = 0;
    // Seed from whatever's already at the start point — if this call continues a previous
    // chained segment (x1,z1 = that segment's x2,z2), this IS its endpoint height, so the
    // new segment picks up smoothly instead of snapping to raw terrain and creating a jolt
    // at every chain boundary (the actual cause of a "railway tie" look on a long road).
    let prevY: number | null = this.groundHeightAtWorld(Math.round(x1), Math.round(z1));

    for (let s = 0; s <= steps; s++) {
      const cx = Math.round(x1 + dirX * s);
      const cz = Math.round(z1 + dirZ * s);

      let roadY: number;
      if (heights && heights.length >= 2) {
        // AI-authored elevation curve: interpolate its control points along the path, no terrain lookup needed
        const t = (s / steps) * (heights.length - 1);
        const i0 = Math.floor(t);
        const i1 = Math.min(heights.length - 1, i0 + 1);
        roadY = Math.round(heights[i0] + (heights[i1] - heights[i0]) * (t - i0));
      } else {
        const centerCcx = Math.floor(cx / CHUNK_SIZE);
        const centerCcz = Math.floor(cz / CHUNK_SIZE);
        const centerChunk = this.loaded.get(key(centerCcx, centerCcz));
        if (!centerChunk) continue; // can't grade this slice without knowing centerline height

        const rawY = this.findGroundAt(centerChunk, cx - centerCcx * CHUNK_SIZE, cz - centerCcz * CHUNK_SIZE);
        if (rawY < 0) continue;
        roadY = prevY === null ? rawY : Math.max(prevY - 1, Math.min(prevY + 1, rawY));
      }
      prevY = roadY;

      for (let w = -halfWidth; w <= halfWidth; w += 1) {
        const wx = Math.round(cx + perpX * w);
        const wz = Math.round(cz + perpZ * w);
        const posKey = `${wx},${wz}`;
        if (placed.has(posKey)) continue;
        placed.add(posKey);

        const ccx = Math.floor(wx / CHUNK_SIZE);
        const ccz = Math.floor(wz / CHUNK_SIZE);
        const chunk = this.loaded.get(key(ccx, ccz));
        if (!chunk) continue; // unloaded section, same as fillBox/fillSphere — skip it

        const lx = wx - ccx * CHUNK_SIZE;
        const lz = wz - ccz * CHUNK_SIZE;
        const colTop = this.findGroundAt(chunk, lx, lz);
        if (colTop < 0) continue; // pure-air column, nothing to grade onto

        if (colTop > roadY) {
          for (let y = roadY + 1; y <= colTop; y++) chunk.blocks[idx(lx, y, lz)] = 0; // cut through the hill
        } else if (colTop < roadY) {
          for (let y = colTop + 1; y < roadY; y++) chunk.blocks[idx(lx, y, lz)] = block; // embankment over the dip
        }

        chunk.blocks[idx(lx, roadY, lz)] = block;
        count++;
        for (let y = roadY + 1; y < Math.min(WORLD_HEIGHT, roadY + 4); y++) {
          chunk.blocks[idx(lx, y, lz)] = 0; // clear headroom above the surface
        }
        touched.add(chunk);
      }
    }

    for (const chunk of touched) this.remesh(chunk);
    return count;
  }

  /**
   * A real building — solid floor, hollow interior, four walls, a door gap, small windows,
   * and a gabled roof — instead of an AI having to fake architecture out of raw fill_box calls
   * (which reliably produces a solid box, not something you can walk into). Deterministic
   * geometry, not AI-authored per call, so it's instant and always structurally sound; the AI
   * still decides materials/size/door side and what to put inside via the returned interior point.
   * (x,y,z) is the south-west ground corner. Returns the interior center + outdoor door approach
   * point so a caller can place an objective/reward inside and route a path to the door.
   */
  buildStructure(
    x: number, groundY: number, z: number,
    width: number, depth: number, height: number,
    wallBlock: number, roofBlock: number,
    doorSide: "north" | "south" | "east" | "west"
  ): { count: number; interior: { x: number; y: number; z: number }; entrance: { x: number; z: number } } {
    const touched = new Set<LoadedChunk>();
    let count = 0;
    const place = (wx: number, wy: number, wz: number, block: number) => {
      if (wy < 0 || wy >= WORLD_HEIGHT) return;
      const cx = Math.floor(wx / CHUNK_SIZE);
      const cz = Math.floor(wz / CHUNK_SIZE);
      const chunk = this.loaded.get(key(cx, cz));
      if (!chunk) return;
      chunk.blocks[idx(wx - cx * CHUNK_SIZE, wy, wz - cz * CHUNK_SIZE)] = block;
      touched.add(chunk);
      count++;
    };

    const result = this.layoutBuilding(place, x, groundY, z, width, depth, height, wallBlock, roofBlock, doorSide);

    for (const chunk of touched) this.remesh(chunk);
    return { count, ...result };
  }

  /**
   * A whole settlement in one call — a grid of lots separated by paved streets, each lot
   * filled with its own building (reusing layoutBuilding, the same geometry buildStructure
   * uses), doors facing the nearest street. This is what actually makes a "civilization"
   * possible: build_structure alone would need one AI tool call per building and blow past
   * MAX_STEPS after just a few; this lays out the whole grid — buildings, streets, and grading
   * — in one deterministic pass. (x,y,z) is the south-west ground corner of the whole grid.
   * Villager placement is the caller's job (needs world.mobs, which ChunkManager doesn't have) —
   * this returns each building's interior/entrance point for exactly that.
   */
  buildSettlement(
    x: number, groundY: number, z: number,
    rows: number, cols: number, lotSize: number, streetWidth: number,
    wallBlock: number, roofBlock: number, streetBlock: number
  ): {
    count: number;
    buildings: { interior: { x: number; y: number; z: number }; entrance: { x: number; z: number } }[];
  } {
    const nRows = Math.max(1, Math.min(8, Math.round(rows)));
    const nCols = Math.max(1, Math.min(8, Math.round(cols)));
    const lot = Math.max(8, Math.min(20, Math.round(lotSize)));
    const street = Math.max(3, Math.min(8, Math.round(streetWidth)));

    const touched = new Set<LoadedChunk>();
    let count = 0;
    const place = (wx: number, wy: number, wz: number, block: number) => {
      if (wy < 0 || wy >= WORLD_HEIGHT) return;
      const cx = Math.floor(wx / CHUNK_SIZE);
      const cz = Math.floor(wz / CHUNK_SIZE);
      const chunk = this.loaded.get(key(cx, cz));
      if (!chunk) return;
      chunk.blocks[idx(wx - cx * CHUNK_SIZE, wy, wz - cz * CHUNK_SIZE)] = block;
      touched.add(chunk);
      count++;
    };

    const totalW = nCols * lot + (nCols + 1) * street;
    const totalD = nRows * lot + (nRows + 1) * street;

    // Pave and level the whole grid's footprint first — one flat pad, same cut/fill idea as a
    // single building's, just city-block-sized. Buildings get re-leveled individually anyway
    // (layoutBuilding does its own pass per lot), but this is what makes the STREETS flat.
    for (let wx = x; wx < x + totalW; wx++) {
      for (let wz = z; wz < z + totalD; wz++) {
        const actual = this.groundHeightAtWorld(wx, wz);
        if (actual === null) continue;
        for (let wy = actual; wy > groundY; wy--) place(wx, wy, wz, 0);
        for (let wy = actual + 1; wy <= groundY; wy++) place(wx, wy, wz, streetBlock);
        place(wx, groundY, wz, streetBlock);
      }
    }

    const buildings: { interior: { x: number; y: number; z: number }; entrance: { x: number; z: number } }[] = [];
    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        const lotX = x + street + c * (lot + street);
        const lotZ = z + street + r * (lot + street);
        // Door faces whichever street is actually nearest for this row/column, so entrances
        // always face a street instead of a neighboring lot's wall.
        const doorSide: "north" | "south" | "east" | "west" =
          r === 0 ? "north" : r === nRows - 1 ? "south" : c === 0 ? "west" : "east";
        // Per-lot variety without any extra AI round trip — a fixed pseudo-random offset from
        // the lot's own grid position, not Math.random(), so a settlement is reproducible if
        // this were ever re-run with the same origin.
        const seed = Math.sin((r * 928371 + c * 12931 + x * 7 + z * 13) * 0.0001);
        const w = lot - 2 - Math.floor(Math.abs(seed * 4));
        const d = lot - 2 - Math.floor(Math.abs(seed * 4 + 1));
        const h = 4 + Math.floor(Math.abs(seed * 4 + 2)); // 4-10 blocks of wall height, varies per lot
        const result = this.layoutBuilding(place, lotX, groundY, lotZ, w, d, h, wallBlock, roofBlock, doorSide);
        buildings.push(result);
      }
    }

    for (const chunk of touched) this.remesh(chunk);
    return { count, buildings };
  }

  /** Shared geometry for one building — floor, walls, door, windows, gabled roof, plus leveling
   * and a graded apron around it. Used by both buildStructure (one call, one building) and
   * buildSettlement (one call, a whole grid of them) so the actual architecture never diverges
   * between the two. `place` is the caller's own block-write closure (so both can share a single
   * touched-chunks set and remesh once at the end, instead of once per building). */
  private layoutBuilding(
    place: (wx: number, wy: number, wz: number, block: number) => void,
    x: number, groundY: number, z: number,
    width: number, depth: number, height: number,
    wallBlock: number, roofBlock: number,
    doorSide: "north" | "south" | "east" | "west"
  ): { interior: { x: number; y: number; z: number }; entrance: { x: number; z: number } } {
    const w = Math.max(4, Math.min(40, Math.round(width))); // was 11 — pushed up for civilization-scale buildings
    const d = Math.max(4, Math.min(40, Math.round(depth)));
    const h = Math.max(3, Math.min(24, Math.round(height))); // was 8

    const minX = x, maxX = x + w - 1;
    const minZ = z, maxZ = z + d - 1;
    const floorY = groundY;
    const wallTop = groundY + h;

    // Level the footprint to floorY first — same cut/fill idea as build_road. Without this,
    // floorY is just a single flat number floated over whatever terrain happens to be there:
    // a dip leaves the foundation hanging over open air, a rise pokes up through the floor.
    for (let wx = minX; wx <= maxX; wx++) {
      for (let wz = minZ; wz <= maxZ; wz++) {
        const actual = this.groundHeightAtWorld(wx, wz);
        if (actual === null) continue; // chunk not actually loaded — caller should've ensured it is
        for (let wy = actual; wy > floorY; wy--) place(wx, wy, wz, 0); // shave a rise down
        for (let wy = actual + 1; wy <= floorY; wy++) place(wx, wy, wz, wallBlock); // fill a dip up
      }
    }

    // Grade a tapering apron around the footprint too — otherwise a leveled pad on a slope just
    // moves the problem one block out, ending in a small cliff or trench right at its own edge.
    // Blends linearly from flush-with-the-building at the wall out to untouched terrain at the
    // apron's outer edge, and keeps each column's own original surface material (grass stays
    // grass) so a graded hillside still reads as terrain, not a construction pad.
    const APRON = 3;
    for (let wx = minX - APRON; wx <= maxX + APRON; wx++) {
      for (let wz = minZ - APRON; wz <= maxZ + APRON; wz++) {
        const dx = wx < minX ? minX - wx : wx > maxX ? wx - maxX : 0;
        const dz = wz < minZ ? minZ - wz : wz > maxZ ? wz - maxZ : 0;
        const dist = Math.max(dx, dz);
        if (dist === 0 || dist > APRON) continue; // inside the footprint (already leveled) or past the apron
        const actual = this.groundHeightAtWorld(wx, wz);
        if (actual === null) continue;
        const capBlock = this.blockAtWorld(wx, actual, wz);
        const targetY = Math.round(floorY + (actual - floorY) * (dist / APRON));
        for (let wy = actual; wy > targetY; wy--) place(wx, wy, wz, 0); // cut
        for (let wy = actual + 1; wy < targetY; wy++) place(wx, wy, wz, capBlock); // fill under the new cap
        place(wx, targetY, wz, capBlock);
      }
    }

    // Foundation cap, so the building never floats or sinks into an uneven column.
    for (let wx = minX; wx <= maxX; wx++)
      for (let wz = minZ; wz <= maxZ; wz++)
        place(wx, floorY, wz, wallBlock);

    // Walls, with the interior forced to air (clears any terrain bumps/trees already there).
    for (let wy = floorY + 1; wy <= wallTop; wy++) {
      for (let wx = minX; wx <= maxX; wx++) {
        for (let wz = minZ; wz <= maxZ; wz++) {
          const onWall = wx === minX || wx === maxX || wz === minZ || wz === maxZ;
          place(wx, wy, wz, onWall ? wallBlock : 0);
        }
      }
    }

    const midX = Math.round((minX + maxX) / 2);
    const midZ = Math.round((minZ + maxZ) / 2);

    // Door — 2 blocks wide, 3 tall, centered on the chosen wall.
    const doorCells: [number, number][] =
      doorSide === "north" ? [[midX, minZ], [midX + 1, minZ]] :
      doorSide === "south" ? [[midX, maxZ], [midX + 1, maxZ]] :
      doorSide === "west" ? [[minX, midZ], [minX, midZ + 1]] :
      [[maxX, midZ], [maxX, midZ + 1]];
    for (const [dx, dz] of doorCells)
      for (let wy = floorY + 1; wy <= Math.min(wallTop, floorY + 3); wy++)
        place(dx, wy, dz, 0);

    // Small windows on the other three walls, half height, if that wall's long enough.
    const windowY = floorY + Math.max(2, Math.ceil(h / 2));
    if (doorSide !== "north" && d >= 5) place(minX, windowY, midZ, 0), place(maxX, windowY, midZ, 0);
    if (doorSide !== "south" && w >= 5) place(midX, windowY, minZ, 0), place(midX, windowY, maxZ, 0);

    // Gabled roof — a shrinking stack of slabs along X, with a 1-block eave overhang.
    let ry = wallTop + 1;
    for (let lo = minX, hi = maxX; lo <= hi; lo++, hi--, ry++) {
      for (let wx = lo; wx <= hi; wx++)
        for (let wz = minZ - 1; wz <= maxZ + 1; wz++)
          place(wx, ry, wz, roofBlock);
    }

    return {
      interior: { x: midX, y: floorY + 1, z: midZ },
      entrance:
        doorSide === "north" ? { x: midX, z: minZ - 1 } :
        doorSide === "south" ? { x: midX, z: maxZ + 1 } :
        doorSide === "west" ? { x: minX - 1, z: midZ } :
        { x: maxX + 1, z: midZ }
    };
  }

  private remesh(chunk: LoadedChunk) {
    const { solid, water } = buildCulledMesh(chunk.blocks);

    chunk.mesh.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(solid.normals, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(solid.uvs, 2));
    chunk.mesh.geometry = geometry;

    chunk.waterMesh.geometry.dispose();
    const waterGeometry = new THREE.BufferGeometry();
    waterGeometry.setAttribute("position", new THREE.BufferAttribute(water.positions, 3));
    waterGeometry.setAttribute("normal", new THREE.BufferAttribute(water.normals, 3));
    waterGeometry.setAttribute("uv", new THREE.BufferAttribute(water.uvs, 2));
    chunk.waterMesh.geometry = waterGeometry;

    this.physics.setChunkCollider(key(chunk.cx, chunk.cz), solid.positions, chunk.cx * CHUNK_SIZE, chunk.cz * CHUNK_SIZE);
  }
}
