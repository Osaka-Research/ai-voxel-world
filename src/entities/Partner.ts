import * as THREE from "three";
import { buildPartsGroup, computePartBounds, animatePartsGroup, type PartSpec } from "./primitives";
import { findPath, type Waypoint } from "../world/Pathfinder";
import { KinematicEntity } from "./KinematicEntity";
import type { ChunkManager } from "../world/ChunkManager";

const GRAVITY = -28;
const WALK_SPEED = 3.2; // a bit faster than a Mob's wander pace, so it doesn't lag behind
const TURN_RATE = 3;
const WAYPOINT_ARRIVE_DIST = 0.6;
const JUMP_SPEED = 9;
const MAX_JUMPS = 2; // matches the player's double jump

// A distinct "outfit" (jacket + pants + backpack), not just a flat single-color mannequin —
// gives it its own silhouette, especially useful since you mostly see it from behind while
// it travels alongside you.
const DEFAULT_PARTS: PartSpec[] = [
  { shape: "box", size: [0.6, 0.7, 0.35], offset: [0, 1.15, 0], color: "#e76f51" }, // jacket
  { shape: "box", size: [0.62, 0.12, 0.1], offset: [0, 0.85, 0.23], color: "#2a9d8f" }, // belt accent
  { shape: "sphere", size: [0.42, 0.42, 0.42], offset: [0, 1.75, 0], color: "#ffd8a8" }, // head
  { shape: "box", size: [0.5, 0.55, 0.22], offset: [0, 1.2, -0.32], color: "#6d4c41" }, // backpack
  { shape: "box", size: [0.22, 0.75, 0.22], offset: [-0.16, 0.4, 0], color: "#22333b", animate: "walkCycle" }, // left pant leg
  { shape: "box", size: [0.22, 0.75, 0.22], offset: [0.16, 0.4, 0], color: "#22333b", animate: "walkCycle" }, // right pant leg
  { shape: "box", size: [0.18, 0.6, 0.18], offset: [-0.42, 1.15, 0], color: "#e76f51", animate: "walkCycle" }, // left sleeve
  { shape: "box", size: [0.18, 0.6, 0.18], offset: [0.42, 1.15, 0], color: "#e76f51", animate: "walkCycle" } // right sleeve
];

// An AI companion. Movement/collision/jump is the SAME KinematicEntity code the player's own
// controller uses (walkKinematic + voxel-AABB collision) — not a separate reimplementation —
// so it's exactly as reliable at not getting stuck. Only the mesh and the pathfinding-driven
// target come from here. It bakes its own A* route (same pathfinder as spawn_creature/
// autopilot) to whatever target it's given — normally the current objective — from ITS OWN
// position, not the player's, so it naturally approaches from a different angle/path over time.
export class Partner extends KinematicEntity {
  mesh: THREE.Group;
  onLog?: (msg: string) => void;
  private path: Waypoint[] = [];
  private pathIndex = 0;
  // KinematicEntity's `position` is feet-level (ground contact), but `parts` offsets can be
  // authored around any origin convention — this converts between the two every frame, same
  // idea as Car/Prop/Mob's centerOffsetY, just feet-relative instead of center-relative.
  private bottomOffset: number;

  constructor(chunks: ChunkManager, scene: THREE.Scene, x: number, y: number, z: number, parts: PartSpec[] = DEFAULT_PARTS) {
    const bounds = computePartBounds(parts);
    const radius = Math.max(bounds.halfWidth, bounds.halfLength);
    const height = bounds.topOffset - bounds.bottomOffset;
    super(chunks, radius, height, x, y, z); // KinematicEntity's position is feet-level like the player's

    this.bottomOffset = bounds.bottomOffset;
    this.mesh = buildPartsGroup(parts);
    scene.add(this.mesh);
    this.syncMesh(0, 0);
  }

  /** Bakes a fresh route from wherever the partner currently is to (x,z) — call whenever a new objective spawns. */
  goTo(x: number, z: number) {
    let path = findPath(this.chunks, this.position, x, z, 2500); // same budget bump as ObjectiveSystem — 400 was tight over 70-100m plus a building to route around
    if (!path) {
      // Same lesson as ObjectiveSystem's trail: A* can legitimately fail (no headroom exactly
      // at the target, too many detours for the budget) — silently sitting there forever
      // instead of falling back is exactly the bug class that's bitten this project before.
      path = this.straightLineFallback(this.position.x, this.position.z, x, z);
      this.onLog?.("partner: couldn't bake a full route, using a straight line instead");
    }
    this.path = path;
    this.pathIndex = 0;
  }

  private straightLineFallback(fromX: number, fromZ: number, targetX: number, targetZ: number): Waypoint[] {
    const dx = targetX - fromX;
    const dz = targetZ - fromZ;
    const length = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(length));
    const points: Waypoint[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = fromX + dx * t;
      const pz = fromZ + dz * t;
      const y = this.chunks.groundHeightAtWorld(Math.round(px), Math.round(pz));
      if (y === null) continue; // that spot's chunk isn't loaded — skip it, not a reason to drop the whole route
      points.push({ x: px, y, z: pz });
    }
    return points;
  }

  /** Call every frame with a monotonic elapsed-seconds clock. */
  update(dt: number, elapsed: number) {
    if (this.pathIndex < this.path.length) {
      const wp = this.path[this.pathIndex];
      const dist = Math.hypot(wp.x - this.position.x, wp.z - this.position.z);
      if (dist < WAYPOINT_ARRIVE_DIST) this.pathIndex++;
    }

    const target = this.pathIndex < this.path.length ? this.path[this.pathIndex] : this.position;
    const speed = this.pathIndex < this.path.length ? WALK_SPEED : 0;
    this.walkKinematic(dt, target.x, target.z, WALK_SPEED, TURN_RATE, GRAVITY, JUMP_SPEED, MAX_JUMPS);
    this.syncMesh(speed, elapsed);
  }

  private syncMesh(speed: number, elapsed: number) {
    this.mesh.position.set(this.position.x, this.position.y - this.bottomOffset, this.position.z);
    this.mesh.rotation.y = this.yaw;
    animatePartsGroup(this.mesh, speed, elapsed);
  }
}
