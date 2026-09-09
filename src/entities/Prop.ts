import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { buildPartsGroup, computePartBounds, yawFromQuat, animatePartsGroup, type PartSpec } from "./primitives";
import type { PhysicsWorld } from "../world/PhysicsWorld";

export type { PartSpec as PropPart };

const DROP_HEIGHT = 6; // same GTA-style drop-and-land as Car, so a bad AI-guessed y self-corrects

// AI-authored structure built from arbitrary primitive shapes — this is the generic
// "build anything" path (creatures, vehicles, buildings) instead of one hardcoded mesh.
// A real dynamic rigid body, same as Car: Rapier's solver keeps it from sinking into the
// terrain AND from overlapping other props/cars, which the old terrain-only collision
// code could never do (that's why two AI-spawned structures could end up stuck inside
// each other before).
export class Prop {
  mesh: THREE.Group;
  private body: RAPIER.RigidBody;
  private centerOffsetY: number;

  constructor(physics: PhysicsWorld, scene: THREE.Scene, x: number, y: number, z: number, parts: PartSpec[]) {
    const bounds = computePartBounds(parts);
    this.centerOffsetY = (bounds.bottomOffset + bounds.topOffset) / 2;
    const halfHeight = (bounds.topOffset - bounds.bottomOffset) / 2;

    this.mesh = buildPartsGroup(parts);
    scene.add(this.mesh);

    const spawnCenterY = y + DROP_HEIGHT + this.centerOffsetY;
    this.body = physics.createDynamicBox(x, spawnCenterY, z, [bounds.halfWidth, halfHeight, bounds.halfLength]);
    // Yaw-only rotation: an axis-aligned bounding box is a rough stand-in for whatever
    // shape the AI actually described, so letting it tumble freely would look wrong
    // (a "train" flopping onto its side). Keeps it upright while still sliding/settling.
    this.body.setEnabledRotations(false, true, false, true);

    this.syncMesh(0);
  }

  get position(): THREE.Vector3 {
    return this.mesh.position;
  }

  /** Physics (gravity, terrain/object collision) advances via PhysicsWorld.step — this just reflects the body's current transform onto the mesh and idle-animates any "spin" parts (a prop never moves on its own, so speed is always 0 — "walkCycle" parts stay still, which is correct here). Call every frame with a monotonic elapsed-seconds clock. */
  syncMesh(elapsed: number) {
    const t = this.body.translation();
    this.mesh.position.set(t.x, t.y - this.centerOffsetY, t.z);
    this.mesh.rotation.y = yawFromQuat(this.body.rotation());
    animatePartsGroup(this.mesh, 0, elapsed);
  }

  /** Removes this prop from the world entirely — used when a holdable item is picked up. */
  destroy(scene: THREE.Scene, physics: PhysicsWorld) {
    scene.remove(this.mesh);
    physics.removeBody(this.body);
  }

  /** Adds an instantaneous velocity change — used for explosion knockback. */
  applyKnockback(dx: number, dy: number, dz: number) {
    const v = this.body.linvel();
    this.body.setLinvel({ x: v.x + dx, y: v.y + dy, z: v.z + dz }, true);
  }
}
