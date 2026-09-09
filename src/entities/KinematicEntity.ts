import * as THREE from "three";
import type { ChunkManager } from "../world/ChunkManager";

const MAX_STEP = 0.9; // caps how far a single collision-resolution step can move, so a big dt can't tunnel through a block

/**
 * The player's actual movement/collision/jump system, extracted so anything else that needs
 * to "walk around like a player" — right now just the AI Partner — genuinely reuses it instead
 * of maintaining a separate, weaker reimplementation. Voxel-AABB collision (not a Rapier body):
 * precise onGround detection, double-jump, and the same walkKinematic() used for AFK auto-walk.
 */
export abstract class KinematicEntity {
  position: THREE.Vector3;
  protected velocity = new THREE.Vector3();
  protected yaw = 0;
  protected onGround = false;
  protected jumpsUsed = 0;

  protected chunks: ChunkManager;
  private radius: number;
  private height: number;

  constructor(chunks: ChunkManager, radius: number, height: number, x: number, y: number, z: number) {
    this.chunks = chunks;
    this.radius = radius;
    this.height = height;
    this.position = new THREE.Vector3(x, y, z);
  }

  protected isSolidAABB(x: number, y: number, z: number): boolean {
    const minX = Math.floor(x - this.radius);
    const maxX = Math.floor(x + this.radius);
    const minY = Math.floor(y);
    const maxY = Math.floor(y + this.height);
    const minZ = Math.floor(z - this.radius);
    const maxZ = Math.floor(z + this.radius);

    for (let bx = minX; bx <= maxX; bx++) {
      for (let by = minY; by <= maxY; by++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          if (this.chunks.isSolid(bx, by, bz)) return true;
        }
      }
    }
    return false;
  }

  // Steps in chunks no bigger than MAX_STEP so a big dt (chunk-load hitch, tab resume) can
  // never skip a whole block and tunnel through the floor.
  protected moveAndCollide(axis: "x" | "y" | "z", delta: number) {
    let remaining = delta;

    while (remaining !== 0) {
      const step = Math.sign(remaining) * Math.min(Math.abs(remaining), MAX_STEP);
      const next = this.position.clone();
      next[axis] += step;

      if (!this.isSolidAABB(next.x, next.y, next.z)) {
        this.position[axis] = next[axis];
        remaining -= step;
        continue;
      }

      if (axis === "y") {
        if (step < 0) {
          this.position.y = Math.floor(next.y) + 1;
          this.onGround = true;
          this.jumpsUsed = 0;
        } else {
          this.position.y = Math.floor(next.y + this.height) - this.height;
        }
        this.velocity.y = 0;
      } else if (this.onGround) {
        // Auto-step: a lip exactly one block tall with clear headroom above just gets walked up
        // smoothly, no jump needed — this is what most ordinary uneven terrain actually is, and
        // without it every small bump forces a real jump. Genuinely taller obstacles (a wall, a
        // cliff) still block outright, same as before.
        const stepY = this.position.y + 1;
        if (!this.isSolidAABB(next.x, stepY, next.z)) {
          this.position.y = stepY;
          this.position[axis] = next[axis];
          remaining -= step;
          continue;
        }
      }
      break; // blocked on this axis, stop stepping
    }
  }

  /**
   * Turns smoothly toward (targetX,targetZ), walks in the facing direction (not straight at
   * the target, so movement and facing stay consistent while the turn catches up). A 1-block
   * lip is handled by moveAndCollide's own auto-step (no jump, just glides up); a 2-block "double
   * block" ledge is now something the baked A* path actually plans through (see Pathfinder's
   * maxUp=2), so it gets one deliberate double-jump instead of a detour — climbable is checked
   * first so anything genuinely taller (a wall, a cliff — never something the path would route
   * through) doesn't get jumped at uselessly over and over.
   */
  protected walkKinematic(
    dt: number,
    targetX: number,
    targetZ: number,
    walkSpeed: number,
    turnRate: number,
    gravity: number,
    jumpSpeed: number,
    maxJumps: number
  ) {
    const dx = targetX - this.position.x;
    const dz = targetZ - this.position.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.15) {
      const desiredYaw = Math.atan2(-dx, -dz); // matches forward = (-sin(yaw), 0, -cos(yaw))
      let diff = desiredYaw - this.yaw;
      diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; // shortest signed turn
      const maxTurn = turnRate * dt;
      this.yaw += Math.max(-maxTurn, Math.min(maxTurn, diff));

      this.velocity.x = -Math.sin(this.yaw) * walkSpeed;
      this.velocity.z = -Math.cos(this.yaw) * walkSpeed;

      if (this.jumpsUsed < maxJumps) {
        const lookX = this.position.x - Math.sin(this.yaw) * 0.5;
        const lookZ = this.position.z - Math.cos(this.yaw) * 0.5;
        const blocked = this.isSolidAABB(lookX, this.position.y + 0.1, lookZ);
        const climbable = !this.isSolidAABB(lookX, this.position.y + 2.6, lookZ);
        if (blocked && climbable) {
          this.velocity.y = jumpSpeed;
          this.jumpsUsed++;
          this.onGround = false;
        }
      }
    } else {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }
    this.velocity.y = Math.max(this.velocity.y + gravity * dt, -50);

    this.moveAndCollide("x", this.velocity.x * dt);
    this.moveAndCollide("z", this.velocity.z * dt);
    this.onGround = false;
    this.moveAndCollide("y", this.velocity.y * dt);
  }
}
