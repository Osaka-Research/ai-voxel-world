import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { buildPartsGroup, computePartBounds, yawFromQuat, quatFromYaw, animatePartsGroup, type PartSpec } from "./primitives";
import { findPath, type Waypoint } from "../world/Pathfinder";
import type { PhysicsWorld } from "../world/PhysicsWorld";
import type { ChunkManager } from "../world/ChunkManager";

const DROP_HEIGHT = 6;
const WALK_SPEED = 2.5;
const MIN_LEG_TIME = 4;
const MAX_LEG_TIME = 9;
const WANDER_RADIUS = 14;
const WAYPOINT_ARRIVE_DIST = 0.6;

// An autonomous creature/robot: picks a random nearby destination, bakes a path to it with
// A* over the voxel terrain, and walks the route — instead of blindly walking in a straight
// random line and slamming into whatever's in the way. Never responds to player input
// (spawn_car is the enterable/controllable path). Same rigid-body approach as Car/Prop, so
// it still collides properly with terrain and everything else along the way.
export class Mob {
  mesh: THREE.Group;
  /** True marks this as an enemy — the player's AFK auto-walk detects and fires at hostile mobs; false (default) is a friendly/neutral wander creature it leaves alone. */
  hostile: boolean;
  private body: RAPIER.RigidBody;
  private chunks: ChunkManager;
  private centerOffsetY: number;
  private legTimer = 0;
  private path: Waypoint[] = [];
  private pathIndex = 0;

  constructor(physics: PhysicsWorld, chunks: ChunkManager, scene: THREE.Scene, x: number, y: number, z: number, parts: PartSpec[], hostile = false) {
    this.chunks = chunks;
    this.hostile = hostile;
    const bounds = computePartBounds(parts);
    this.centerOffsetY = (bounds.bottomOffset + bounds.topOffset) / 2;
    const halfHeight = (bounds.topOffset - bounds.bottomOffset) / 2;

    this.mesh = buildPartsGroup(parts);
    scene.add(this.mesh);

    const spawnCenterY = y + DROP_HEIGHT + this.centerOffsetY;
    this.body = physics.createDynamicBox(x, spawnCenterY, z, [bounds.halfWidth, halfHeight, bounds.halfLength]);
    this.body.setEnabledRotations(false, true, false, true);

    this.syncMesh(0, 0);
  }

  get position(): THREE.Vector3 {
    return this.mesh.position;
  }

  /** Call every frame with a monotonic elapsed-seconds clock — follows a baked path toward a periodically-chosen random nearby destination, letting Rapier handle collisions with terrain/props/cars along the way. */
  update(dt: number, elapsed: number) {
    this.legTimer -= dt;
    if (this.legTimer <= 0) {
      this.legTimer = MIN_LEG_TIME + Math.random() * (MAX_LEG_TIME - MIN_LEG_TIME);
      this.pickNewDestination();
    }

    const pos = this.body.translation();
    let vx = 0, vz = 0;

    if (this.pathIndex < this.path.length) {
      const wp = this.path[this.pathIndex];
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      const dist = Math.hypot(dx, dz);

      if (dist < WAYPOINT_ARRIVE_DIST) {
        this.pathIndex++;
      } else {
        const yaw = Math.atan2(-dx, -dz); // matches the forward = (-sin(yaw), 0, -cos(yaw)) convention used everywhere
        this.body.setRotation(quatFromYaw(yaw), true);
        vx = -Math.sin(yaw) * WALK_SPEED;
        vz = -Math.cos(yaw) * WALK_SPEED;
      }
    }
    // no path (couldn't find a route, or finished it) -> stands still until the next leg timer fires,
    // rather than blindly wandering into whatever blocked the last attempt

    const vy = this.body.linvel().y; // gravity stays in charge vertically
    this.body.setLinvel({ x: vx, y: vy, z: vz }, true);

    this.syncMesh(Math.hypot(vx, vz), elapsed);
  }

  private pickNewDestination() {
    const pos = this.body.translation();
    const angle = Math.random() * Math.PI * 2;
    const dist = WANDER_RADIUS * (0.4 + Math.random() * 0.6);
    const targetX = pos.x + Math.cos(angle) * dist;
    const targetZ = pos.z + Math.sin(angle) * dist;

    const path = findPath(this.chunks, { x: pos.x, y: pos.y, z: pos.z }, targetX, targetZ, 600); // was 250 — more robust wander routing around a dense settlement; kept lower than the one-time trail bakes since this reruns every wander cycle, for every mob
    this.path = path ?? [];
    this.pathIndex = 0;
  }

  private syncMesh(speed: number, elapsed: number) {
    const t = this.body.translation();
    this.mesh.position.set(t.x, t.y - this.centerOffsetY, t.z);
    this.mesh.rotation.y = yawFromQuat(this.body.rotation());
    animatePartsGroup(this.mesh, speed, elapsed);
  }

  /** Adds an instantaneous velocity change — used for explosion knockback. */
  applyKnockback(dx: number, dy: number, dz: number) {
    const v = this.body.linvel();
    this.body.setLinvel({ x: v.x + dx, y: v.y + dy, z: v.z + dz }, true);
  }
}
