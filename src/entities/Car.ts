import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../world/PhysicsWorld";
import { buildPartsGroup, computePartBounds, yawFromQuat, quatFromYaw, animatePartsGroup, type PartSpec } from "./primitives";
import { DEFAULT_CONTROLS, type ControlBinding, type LiftType } from "./controls";
import { findPath, type Waypoint } from "../world/Pathfinder";
import type { ChunkManager } from "../world/ChunkManager";

const ACCEL = 10;
const MAX_SPEED = 16;
const MAX_REVERSE = 6;
const FRICTION = 6;
const TURN_SPEED = 2.4;
const ASCEND_SPEED = 10;
const RUNWAY_TAKEOFF_SPEED = 8; // "runway" liftType needs at least this much forward speed before it can climb
const DROP_HEIGHT = 6; // spawn above the target y and let Rapier drop it onto the terrain, GTA-style

const AUTOPILOT_SPEED = 4;
const AUTOPILOT_MIN_LEG = 4;
const AUTOPILOT_MAX_LEG = 9;
const AUTOPILOT_WANDER_RADIUS = 16;
const AUTOPILOT_ARRIVE_DIST = 0.8;
const AUTOPILOT_HOVER_OFFSET = 5; // how far above where it lands a flight-capable vehicle hovers
const AUTOPILOT_HOVER_GAIN = 1.5; // proportional altitude correction, clamped to ASCEND_SPEED

// A real dynamic rigid body, driven entirely by AI-authored `parts` (same primitive
// shapes as spawn_structure) — there is no baked-in "car" appearance anywhere here.
// Rapier's solver keeps it from sinking into terrain AND from overlapping other
// vehicles/props, which per-entity terrain-only collision code could never do.
export class Car {
  mesh: THREE.Group;
  controls: ControlBinding[];
  autopilot: boolean;
  private flightCapable: boolean;
  private liftType: LiftType;
  private chunks: ChunkManager;
  private body: RAPIER.RigidBody;
  private centerOffsetY: number;
  private speed = 0;
  private autopilotLegTimer = 0;
  private hoverTargetY: number | null = null;
  private autopilotPath: Waypoint[] = [];
  private autopilotPathIndex = 0;

  constructor(
    physics: PhysicsWorld,
    chunks: ChunkManager,
    scene: THREE.Scene,
    x: number,
    y: number,
    z: number,
    parts: PartSpec[],
    controls?: ControlBinding[],
    autopilot = false,
    liftType: LiftType = "vtol"
  ) {
    this.chunks = chunks;
    this.controls = controls && controls.length > 0 ? controls : DEFAULT_CONTROLS;
    this.autopilot = autopilot;
    this.liftType = liftType;
    this.flightCapable = this.controls.some((c) => c.action === "ascend" || c.action === "descend");
    const bounds = computePartBounds(parts);
    this.centerOffsetY = (bounds.bottomOffset + bounds.topOffset) / 2;
    const halfHeight = (bounds.topOffset - bounds.bottomOffset) / 2;

    this.mesh = buildPartsGroup(parts);
    scene.add(this.mesh);

    const spawnCenterY = y + DROP_HEIGHT + this.centerOffsetY;
    this.body = physics.createDynamicBox(x, spawnCenterY, z, [bounds.halfWidth, halfHeight, bounds.halfLength]);
    this.body.setEnabledRotations(false, true, false, true); // yaw only — a box shouldn't tumble like a rock

    this.syncMesh(0);
  }

  get position(): THREE.Vector3 {
    return this.mesh.position;
  }

  get yaw(): number {
    return yawFromQuat(this.body.rotation());
  }

  /** Call only for the car the player is actively driving. -1..1 axes, same convention as WASD/joystick. verticalAxis only matters for vehicles with ascend/descend bindings (e.g. a helicopter) — 0 elsewhere leaves gravity in charge. */
  driveInput(dt: number, forwardAxis: number, turnAxis: number, verticalAxis = 0) {
    this.hoverTargetY = null; // re-lock autopilot's hover altitude to wherever the player leaves it
    this.speed += forwardAxis * ACCEL * dt;
    if (forwardAxis === 0) {
      const drop = FRICTION * dt;
      this.speed = Math.abs(this.speed) <= drop ? 0 : this.speed - Math.sign(this.speed) * drop;
    }
    this.speed = Math.max(-MAX_REVERSE, Math.min(MAX_SPEED, this.speed));

    let yaw = yawFromQuat(this.body.rotation());
    if (Math.abs(this.speed) > 0.05 || turnAxis !== 0) {
      yaw -= turnAxis * TURN_SPEED * dt * (Math.sign(this.speed) || 1);
    }
    this.body.setRotation(quatFromYaw(yaw), true);

    // "runway" liftType (a fixed-wing plane) can't climb until it's built up forward speed by
    // taxiing/rolling — otherwise it's indistinguishable from a helicopter that lifts off from a stop.
    const canClimb = this.liftType === "vtol" || Math.abs(this.speed) >= RUNWAY_TAKEOFF_SPEED;
    const vy = verticalAxis !== 0 && canClimb ? verticalAxis * ASCEND_SPEED : this.body.linvel().y; // no vertical input (or not fast enough) -> gravity stays in charge
    const vx = -Math.sin(yaw) * this.speed;
    const vz = -Math.cos(yaw) * this.speed;
    this.body.setLinvel({ x: vx, y: vy, z: vz }, true);
  }

  /** Call every frame for a car with autopilot=true that nobody is currently driving. Resumes automatically the moment the player exits. */
  autopilotStep(dt: number) {
    if (this.flightCapable) {
      this.autopilotFlightStep(dt);
    } else {
      this.autopilotGroundStep(dt);
    }
  }

  // Ground autopilot: bakes an A* route over the terrain to a random nearby destination and
  // follows it, same approach as spawn_creature — avoids driving straight into obstacles.
  private autopilotGroundStep(dt: number) {
    this.autopilotLegTimer -= dt;
    if (this.autopilotLegTimer <= 0) {
      this.autopilotLegTimer = AUTOPILOT_MIN_LEG + Math.random() * (AUTOPILOT_MAX_LEG - AUTOPILOT_MIN_LEG);
      const pos = this.body.translation();
      const angle = Math.random() * Math.PI * 2;
      const dist = AUTOPILOT_WANDER_RADIUS * (0.4 + Math.random() * 0.6);
      const path = findPath(this.chunks, pos, pos.x + Math.cos(angle) * dist, pos.z + Math.sin(angle) * dist, 600); // was 250, same reasoning as Mob's wander repath
      this.autopilotPath = path ?? [];
      this.autopilotPathIndex = 0;
    }

    const pos = this.body.translation();
    let vx = 0, vz = 0;

    if (this.autopilotPathIndex < this.autopilotPath.length) {
      const wp = this.autopilotPath[this.autopilotPathIndex];
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      if (Math.hypot(dx, dz) < AUTOPILOT_ARRIVE_DIST) {
        this.autopilotPathIndex++;
      } else {
        const yaw = Math.atan2(-dx, -dz);
        this.body.setRotation(quatFromYaw(yaw), true);
        vx = -Math.sin(yaw) * AUTOPILOT_SPEED;
        vz = -Math.cos(yaw) * AUTOPILOT_SPEED;
      }
    }

    this.body.setLinvel({ x: vx, y: this.body.linvel().y, z: vz }, true); // gravity stays in charge vertically
    this.speed = Math.hypot(vx, vz); // drives wheel/leg animation the same as manual driving does
  }

  // Flight autopilot: 3D obstacle avoidance isn't implemented, so this stays a simpler
  // hover-and-wander (pick a random heading, hold altitude) rather than a baked route.
  private autopilotFlightStep(dt: number) {
    this.autopilotLegTimer -= dt;
    if (this.autopilotLegTimer <= 0) {
      this.autopilotLegTimer = AUTOPILOT_MIN_LEG + Math.random() * (AUTOPILOT_MAX_LEG - AUTOPILOT_MIN_LEG);
      this.body.setRotation(quatFromYaw(Math.random() * Math.PI * 2), true);
    }

    const yaw = yawFromQuat(this.body.rotation());
    const currentY = this.body.translation().y;
    if (this.hoverTargetY === null) this.hoverTargetY = currentY + AUTOPILOT_HOVER_OFFSET;
    const vy = Math.max(-ASCEND_SPEED, Math.min(ASCEND_SPEED, (this.hoverTargetY - currentY) * AUTOPILOT_HOVER_GAIN));

    const vx = -Math.sin(yaw) * AUTOPILOT_SPEED;
    const vz = -Math.cos(yaw) * AUTOPILOT_SPEED;
    this.body.setLinvel({ x: vx, y: vy, z: vz }, true);
    this.speed = AUTOPILOT_SPEED;
  }

  /** Reflect the physics body's actual (possibly bumped-by-something-else) transform onto the mesh, and animate any "spin"/"walkCycle" parts. Call every frame for every car with a monotonic elapsed-seconds clock. */
  syncMesh(elapsed: number) {
    const t = this.body.translation();
    this.mesh.position.set(t.x, t.y - this.centerOffsetY, t.z);
    this.mesh.rotation.y = yawFromQuat(this.body.rotation());
    animatePartsGroup(this.mesh, this.speed, elapsed);
  }

  /** Adds an instantaneous velocity change — used for explosion knockback. */
  applyKnockback(dx: number, dy: number, dz: number) {
    const v = this.body.linvel();
    this.body.setLinvel({ x: v.x + dx, y: v.y + dy, z: v.z + dz }, true);
  }
}
