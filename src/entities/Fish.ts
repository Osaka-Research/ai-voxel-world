import * as THREE from "three";
import { buildPartsGroup, type PartSpec } from "./primitives";
import type { ChunkManager } from "../world/ChunkManager";

const SWIM_SPEED = 1.2;
const TURN_RATE = 2.5;
const WANDER_RADIUS = 5;
const MIN_LEG_TIME = 3;
const MAX_LEG_TIME = 7;
const ARRIVE_DIST = 0.4;

const FISH_COLORS = ["#e8935a", "#9fb0bd", "#5a8fc2", "#c2a15a", "#7ec27e"];

/**
 * A small ambient fish — no Rapier body, no gravity, just a simple wander confined to water:
 * picks a nearby point that's actually still water and swims there, retrying elsewhere if none
 * found. Purely decorative (no interaction), which is why it skips the whole
 * KinematicEntity/Mob rigid-body machinery those need for real physics/collision.
 */
export class Fish {
  mesh: THREE.Group;
  position: THREE.Vector3;
  private chunks: ChunkManager;
  private yaw = Math.random() * Math.PI * 2;
  private target: THREE.Vector3;
  private legTimer = 0;
  private tailMesh: THREE.Object3D;
  private phase = Math.random() * Math.PI * 2;

  constructor(chunks: ChunkManager, scene: THREE.Scene, x: number, y: number, z: number) {
    this.chunks = chunks;
    const color = FISH_COLORS[Math.floor(Math.random() * FISH_COLORS.length)];
    // Forward is -Z at yaw 0 (same convention as the player/every other entity here), so the
    // tail sits at +Z — behind the body.
    const parts: PartSpec[] = [
      { shape: "box", size: [0.22, 0.18, 0.5], offset: [0, 0, 0], color },
      { shape: "box", size: [0.03, 0.16, 0.22], offset: [0, 0, 0.32], color }
    ];
    this.mesh = buildPartsGroup(parts);
    this.tailMesh = this.mesh.children[1];
    scene.add(this.mesh);

    this.position = new THREE.Vector3(x, y, z);
    this.target = this.position.clone();
    this.mesh.position.copy(this.position);
  }

  private pickNewTarget() {
    for (let i = 0; i < 6; i++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = WANDER_RADIUS * (0.3 + Math.random() * 0.7);
      const tx = this.position.x + Math.cos(angle) * dist;
      const tz = this.position.z + Math.sin(angle) * dist;
      const ty = this.position.y + (Math.random() - 0.5) * 2;
      if (this.chunks.isWater(Math.round(tx), Math.round(ty), Math.round(tz))) {
        this.target.set(tx, ty, tz);
        return;
      }
    }
    // no water found nearby (a shrinking pond, terrain edited under it) — just idle in place
    // until the next leg timer gives pickNewTarget another try.
  }

  update(dt: number, elapsed: number) {
    this.legTimer -= dt;
    if (this.legTimer <= 0 || this.position.distanceTo(this.target) < ARRIVE_DIST) {
      this.legTimer = MIN_LEG_TIME + Math.random() * (MAX_LEG_TIME - MIN_LEG_TIME);
      this.pickNewTarget();
    }

    const dx = this.target.x - this.position.x;
    const dy = this.target.y - this.position.y;
    const dz = this.target.z - this.position.z;
    const dist = Math.hypot(dx, dy, dz);

    if (dist > 0.05) {
      const desiredYaw = Math.atan2(-dx, -dz);
      let diff = desiredYaw - this.yaw;
      diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      const maxTurn = TURN_RATE * dt;
      this.yaw += Math.max(-maxTurn, Math.min(maxTurn, diff));

      this.position.x += -Math.sin(this.yaw) * SWIM_SPEED * dt;
      this.position.z += -Math.cos(this.yaw) * SWIM_SPEED * dt;
      this.position.y += Math.sign(dy) * Math.min(Math.abs(dy), SWIM_SPEED * dt);
    }

    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.yaw;
    this.tailMesh.rotation.y = Math.sin(elapsed * 6 + this.phase) * 0.6;
  }

  destroy(scene: THREE.Scene) {
    scene.remove(this.mesh);
  }
}
