import * as THREE from "three";
import { Mob } from "./Mob";
import type { PartSpec } from "./primitives";
import type { PhysicsWorld } from "../world/PhysicsWorld";
import type { ChunkManager } from "../world/ChunkManager";

export class MobManager {
  private scene: THREE.Scene;
  private physics: PhysicsWorld;
  private chunks: ChunkManager;
  mobs: Mob[] = [];

  constructor(scene: THREE.Scene, physics: PhysicsWorld, chunks: ChunkManager) {
    this.scene = scene;
    this.physics = physics;
    this.chunks = chunks;
  }

  spawn(x: number, y: number, z: number, parts: PartSpec[], hostile = false): Mob {
    const mob = new Mob(this.physics, this.chunks, this.scene, x, y, z, parts, hostile);
    this.mobs.push(mob);
    return mob;
  }

  update(dt: number, elapsed: number) {
    for (const mob of this.mobs) mob.update(dt, elapsed);
  }
}
