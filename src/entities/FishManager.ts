import * as THREE from "three";
import { Fish } from "./Fish";
import { WATER_LEVEL } from "../utils/Block";
import type { ChunkManager } from "../world/ChunkManager";

const MAX_FISH = 40;
const SPAWN_INTERVAL = 2.5;
const SPAWN_MIN_DIST = 20;
const SPAWN_MAX_DIST = 55;
const DESPAWN_DIST = 90;
const SCHOOL_SIZE_MIN = 2;
const SCHOOL_SIZE_MAX = 5;
const SCAN_DEPTH = 14; // how far below the (fixed, global) water surface to probe for a lake/ocean bottom

/**
 * Ambient fish population — periodically tries to spawn a small school in any water within a
 * ring around the player, and despawns fish that end up far away (the player walked off, or a
 * fish drifted). Population stays roughly steady near wherever the player actually is instead
 * of growing forever.
 */
export class FishManager {
  private scene: THREE.Scene;
  private chunks: ChunkManager;
  fish: Fish[] = [];
  private spawnTimer = 0;

  constructor(scene: THREE.Scene, chunks: ChunkManager) {
    this.scene = scene;
    this.chunks = chunks;
  }

  update(dt: number, elapsed: number, playerPos: THREE.Vector3) {
    for (const f of this.fish) f.update(dt, elapsed);

    for (let i = this.fish.length - 1; i >= 0; i--) {
      if (this.fish[i].position.distanceTo(playerPos) > DESPAWN_DIST) {
        this.fish[i].destroy(this.scene);
        this.fish.splice(i, 1);
      }
    }

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = SPAWN_INTERVAL;
      this.trySpawnSchool(playerPos);
    }
  }

  private findWaterSpot(px: number, pz: number): THREE.Vector3 | null {
    for (let attempt = 0; attempt < 8; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = SPAWN_MIN_DIST + Math.random() * (SPAWN_MAX_DIST - SPAWN_MIN_DIST);
      const x = px + Math.cos(angle) * dist;
      const z = pz + Math.sin(angle) * dist;
      const wx = Math.round(x);
      const wz = Math.round(z);

      for (let y = WATER_LEVEL - 1; y > WATER_LEVEL - 1 - SCAN_DEPTH; y--) {
        if (this.chunks.isWater(wx, y, wz) && this.chunks.isWater(wx, y - 1, wz)) {
          return new THREE.Vector3(x, y - 0.5, z);
        }
      }
    }
    return null;
  }

  private trySpawnSchool(playerPos: THREE.Vector3) {
    if (this.fish.length >= MAX_FISH) return;
    const spot = this.findWaterSpot(playerPos.x, playerPos.z);
    if (!spot) return;

    const schoolSize = Math.min(MAX_FISH - this.fish.length, SCHOOL_SIZE_MIN + Math.floor(Math.random() * (SCHOOL_SIZE_MAX - SCHOOL_SIZE_MIN + 1)));
    for (let i = 0; i < schoolSize; i++) {
      const fx = spot.x + (Math.random() - 0.5) * 3;
      const fz = spot.z + (Math.random() - 0.5) * 3;
      this.fish.push(new Fish(this.chunks, this.scene, fx, spot.y, fz));
    }
  }
}
