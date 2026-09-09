import * as THREE from "three";
import { findPath, type Waypoint } from "../world/Pathfinder";
import type { ChunkManager } from "../world/ChunkManager";

const ARRIVE_DIST = 3;
const BOB_SPEED = 2;
const BOB_HEIGHT = 0.4;
const DOT_STRIDE = 2; // render every 2nd waypoint — a dot every ~1 block is too dense to read as a trail
const DOT_PASS_DIST = 1.5; // a dot disappears once the player gets this close, so the trail "eats" as you walk it

interface Dot {
  mesh: THREE.Mesh;
  x: number;
  z: number;
}

// A lightweight visual waypoint — deliberately NOT a physics body (Prop/Car/Mob), since a
// marker should float exactly where placed regardless of terrain bumps and never collide
// with anything. Just a bobbing/spinning beacon, a baked breadcrumb trail of dots leading to
// it (same A* pathfinder spawn_creature/autopilot use, baked once at spawn — not repathed
// live, since it's just a visual guide, not something the player needs obstacle-avoidance
// for), and a distance check against the player.
export class ObjectiveSystem {
  private scene: THREE.Scene;
  private chunks: ChunkManager;
  private marker: THREE.Group | null = null;
  private target: THREE.Vector3 | null = null;
  private baseY = 0;
  private dots: Dot[] = [];

  onComplete?: () => void;
  onLog?: (msg: string) => void;

  constructor(scene: THREE.Scene, chunks: ChunkManager) {
    this.scene = scene;
    this.chunks = chunks;
  }

  spawn(x: number, y: number, z: number, fromPos: { x: number; y: number; z: number }) {
    this.clear();
    this.baseY = y + 1.6;
    this.target = new THREE.Vector3(x, this.baseY, z);

    const group = new THREE.Group();
    const beacon = new THREE.Mesh(
      new THREE.ConeGeometry(0.5, 1.4, 6),
      new THREE.MeshBasicMaterial({ color: 0xffee55 })
    );
    beacon.rotation.x = Math.PI; // point downward like a marker
    group.add(beacon);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.7, 0.08, 8, 16),
      new THREE.MeshBasicMaterial({ color: 0xffee55 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.9;
    group.add(ring);

    group.position.copy(this.target);
    this.scene.add(group);
    this.marker = group;

    this.bakeTrail(fromPos, x, z);
  }

  private bakeTrail(fromPos: { x: number; y: number; z: number }, targetX: number, targetZ: number) {
    // Budget generous — this runs once per objective, not per frame, and at 70-100m over real
    // hills plus circumnavigating a building's walls, 400 was tight enough to legitimately run
    // out before finding the door, silently falling back to a straight line that walks right
    // through solid wall instead of around it.
    let path = findPath(this.chunks, fromPos, targetX, targetZ, 2500);
    if (!path) {
      // A* can legitimately fail (no 2-block headroom exactly at the target, or too many
      // detours for the iteration budget) — rather than silently place zero dots, fall back
      // to a straight ground-following line so a trail is always visible.
      path = this.straightLineFallback(fromPos, targetX, targetZ);
      this.onLog?.("objective trail: couldn't bake a full route, using a straight line instead");
    }
    if (path.length === 0) {
      this.onLog?.("objective trail: no walkable ground found along the way, no dots placed");
      return;
    }

    const dotGeometry = new THREE.SphereGeometry(0.22, 8, 6);
    const dotMaterial = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    for (let i = 0; i < path.length; i += DOT_STRIDE) {
      const wp = path[i];
      const mesh = new THREE.Mesh(dotGeometry, dotMaterial);
      mesh.position.set(wp.x, wp.y + 0.4, wp.z);
      this.scene.add(mesh);
      this.dots.push({ mesh, x: wp.x, z: wp.z });
    }
    this.onLog?.(`objective trail: ${this.dots.length} dot(s) placed`);
  }

  private straightLineFallback(fromPos: { x: number; y: number; z: number }, targetX: number, targetZ: number): Waypoint[] {
    const dx = targetX - fromPos.x;
    const dz = targetZ - fromPos.z;
    const length = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(length));
    const points: Waypoint[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = fromPos.x + dx * t;
      const z = fromPos.z + dz * t;
      // A far objective's chunk usually isn't loaded — estimateGroundHeight gives the exact
      // noise-based height anyway (no caves/overhangs in this terrain), so the trail still
      // reaches all the way to the target instead of stopping wherever chunks happen to be loaded.
      const y = this.chunks.groundHeightAtWorld(Math.round(x), Math.round(z)) ?? this.chunks.estimateGroundHeight(Math.round(x), Math.round(z));
      points.push({ x, y, z });
    }
    return points;
  }

  clear() {
    if (this.marker) {
      this.scene.remove(this.marker);
      this.marker = null;
    }
    for (const dot of this.dots) this.scene.remove(dot.mesh);
    this.dots = [];
    this.target = null;
  }

  get hasActive(): boolean {
    return this.target !== null;
  }

  /** The next point to walk toward — the nearest remaining trail dot, or the objective itself once the trail's been walked. Null if no objective is active. Used for AFK auto-walk. */
  getNextWaypoint(): { x: number; z: number } | null {
    if (this.dots.length > 0) return { x: this.dots[0].x, z: this.dots[0].z };
    if (this.target) return { x: this.target.x, z: this.target.z };
    return null;
  }

  /** Call every frame with a monotonic elapsed-seconds clock — animates the marker, clears trail dots the player has walked past, and returns the current distance to the objective (null if none active), auto-completing when the player arrives. */
  update(elapsed: number, playerPos: { x: number; z: number }): number | null {
    if (!this.marker || !this.target) return null;

    this.marker.position.y = this.baseY + Math.sin(elapsed * BOB_SPEED) * BOB_HEIGHT;
    this.marker.rotation.y = elapsed * 1.5;

    for (let i = this.dots.length - 1; i >= 0; i--) {
      const dot = this.dots[i];
      if (Math.hypot(playerPos.x - dot.x, playerPos.z - dot.z) < DOT_PASS_DIST) {
        this.scene.remove(dot.mesh);
        this.dots.splice(i, 1);
      }
    }

    const dist = Math.hypot(playerPos.x - this.target.x, playerPos.z - this.target.z);
    if (dist < ARRIVE_DIST) {
      this.clear();
      this.onComplete?.();
      return null;
    }
    return dist;
  }
}
