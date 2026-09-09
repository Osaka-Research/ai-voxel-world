import * as THREE from "three";
import { Car } from "./Car";
import type { PartSpec } from "./primitives";
import type { ControlBinding, LiftType } from "./controls";
import type { PhysicsWorld } from "../world/PhysicsWorld";
import type { ChunkManager } from "../world/ChunkManager";

export class CarManager {
  private scene: THREE.Scene;
  private physics: PhysicsWorld;
  private chunks: ChunkManager;
  cars: Car[] = [];

  constructor(scene: THREE.Scene, physics: PhysicsWorld, chunks: ChunkManager) {
    this.scene = scene;
    this.physics = physics;
    this.chunks = chunks;
  }

  spawn(x: number, y: number, z: number, parts: PartSpec[], controls?: ControlBinding[], autopilot = false, liftType: LiftType = "vtol"): Car {
    const car = new Car(this.physics, this.chunks, this.scene, x, y, z, parts, controls, autopilot, liftType);
    this.cars.push(car);
    return car;
  }

  findNearby(pos: { x: number; z: number }, maxDist: number): Car | null {
    let best: Car | null = null;
    let bestDist = maxDist;
    for (const car of this.cars) {
      const d = Math.hypot(car.position.x - pos.x, car.position.z - pos.z);
      if (d < bestDist) {
        bestDist = d;
        best = car;
      }
    }
    return best;
  }

  /** Call before physics.step() — sets the driven car's velocity/rotation for this frame. */
  applyDriveInput(dt: number, driving: Car, forwardAxis: number, turnAxis: number, verticalAxis = 0) {
    driving.driveInput(dt, forwardAxis, turnAxis, verticalAxis);
  }

  /** Call before physics.step() — drives every autopilot=true car that isn't the one being driven. */
  updateAutopilots(dt: number, driving: Car | null) {
    for (const car of this.cars) {
      if (car.autopilot && car !== driving) car.autopilotStep(dt);
    }
  }

  /** Call after physics.step() — reflects every car's real (possibly bumped-by-something-else) body transform onto its mesh, and animates any "spin"/"walkCycle" parts. */
  syncAll(elapsed: number) {
    for (const car of this.cars) car.syncMesh(elapsed);
  }
}
