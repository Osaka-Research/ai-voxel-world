import * as THREE from "three";
import type { ChunkManager } from "../world/ChunkManager";
import { TouchControls } from "./TouchControls";
import { KinematicEntity } from "../entities/KinematicEntity";

const GRAVITY = -28;
const JUMP_SPEED = 9;
const WALK_SPEED = 5.5;
const SPRINT_SPEED = 9;
const PLAYER_RADIUS = 0.3;
const PLAYER_HEIGHT = 1.8;
const EYE_HEIGHT = 1.62;
const SWIM_SPEED = 3.6;
const SWIM_VERTICAL_SPEED = 3.2;
const WATER_SINK_ACCEL = -5; // gentle drift toward the bottom when neither swim key is held
const WATER_TERMINAL_VSPEED = 3;
const TOUCH_LOOK_SENSITIVITY = 0.0035;
const AUTO_WALK_TURN_RATE = 3; // radians/sec, auto-walk only — how fast the camera turns to face a new direction
const MAX_JUMPS = 2; // double jump — lets a 2-block step be cleared, not just a 1-block one

export class PlayerController extends KinematicEntity {
  camera: THREE.PerspectiveCamera;
  private domElement: HTMLElement;

  private pitch = 0;
  private keys = new Set<string>();
  private touch: TouchControls;
  private jumpPressed = false;
  private smoothedEyeY: number | null = null; // auto-walk only — eases camera height instead of snapping to every step/jump

  constructor(camera: THREE.PerspectiveCamera, chunks: ChunkManager, domElement: HTMLElement) {
    super(chunks, PLAYER_RADIUS, PLAYER_HEIGHT, 0, 40, 0); // feet position (bottom-center of the AABB)
    this.camera = camera;
    this.domElement = domElement;
    this.touch = new TouchControls();

    if (!this.touch.isMobile) {
      domElement.addEventListener("click", () => domElement.requestPointerLock());
      document.addEventListener("mousemove", (e) => this.onMouseMove(e));
    }
    document.addEventListener("keydown", (e) => {
      this.keys.add(e.code);
      if (e.code === "Space" && !e.repeat) this.jumpPressed = true; // edge-triggered so holding Space can't spam jumps
    });
    document.addEventListener("keyup", (e) => this.keys.delete(e.code));
  }

  private consumeJumpPress(): boolean {
    const v = this.jumpPressed || this.touch.consumeJumpEdge();
    this.jumpPressed = false;
    return v;
  }

  private onMouseMove(e: MouseEvent) {
    if (document.pointerLockElement !== this.domElement) return;
    const sensitivity = 0.0022;
    this.applyLook(e.movementX * sensitivity, e.movementY * sensitivity);
  }

  private applyLook(dYaw: number, dPitch: number) {
    this.yaw -= dYaw;
    this.pitch -= dPitch;
    const limit = Math.PI / 2 - 0.01;
    this.pitch = Math.max(-limit, Math.min(limit, this.pitch));
  }

  /** Reusable input axes, e.g. for driving a vehicle instead of walking. -1..1. */
  inputForward(): number {
    let f = 0;
    if (this.keys.has("KeyW")) f += 1;
    if (this.keys.has("KeyS")) f -= 1;
    f += this.touch.joystick.z;
    return Math.max(-1, Math.min(1, f));
  }

  inputTurn(): number {
    let t = 0;
    if (this.keys.has("KeyA")) t -= 1;
    if (this.keys.has("KeyD")) t += 1;
    t += this.touch.joystick.x;
    return Math.max(-1, Math.min(1, t));
  }

  /** Generic key lookup for AI-defined custom vehicle controls, which don't know about WASD in advance. Keyboard only — custom control schemes don't have a mobile mapping yet. */
  isKeyHeld(code: string): boolean {
    return this.keys.has(code);
  }

  consumeEnterPress(): boolean {
    return this.touch.consumeEnterPress();
  }

  getYaw(): number {
    return this.yaw;
  }

  setYaw(yaw: number) {
    this.yaw = yaw;
  }

  consumeFirePress(): boolean {
    return this.touch.consumeFirePress();
  }

  consumePickupPress(): boolean {
    return this.touch.consumePickupPress();
  }

  /** True with the player's midsection in a water block — the threshold for swim physics kicking in. */
  isSwimming(): boolean {
    return this.chunks.isWater(Math.floor(this.position.x), Math.floor(this.position.y + PLAYER_HEIGHT * 0.5), Math.floor(this.position.z));
  }

  /** True with the camera/eye itself submerged — used for an underwater screen effect, distinct from isSwimming's waist-level check. */
  isHeadUnderwater(): boolean {
    return this.chunks.isWater(Math.floor(this.position.x), Math.floor(this.position.y + EYE_HEIGHT), Math.floor(this.position.z));
  }

  update(dt: number) {
    if (this.touch.isMobile) {
      const look = this.touch.consumeLookDelta();
      this.applyLook(look.x * TOUCH_LOOK_SENSITIVITY, look.y * TOUCH_LOOK_SENSITIVITY);
    }

    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    let moveX = 0;
    let moveZ = 0;
    if (this.keys.has("KeyW")) { moveX += forward.x; moveZ += forward.z; }
    if (this.keys.has("KeyS")) { moveX -= forward.x; moveZ -= forward.z; }
    if (this.keys.has("KeyD")) { moveX += right.x; moveZ += right.z; }
    if (this.keys.has("KeyA")) { moveX -= right.x; moveZ -= right.z; }

    if (this.touch.isMobile) {
      const { x: jx, z: jz } = this.touch.joystick;
      moveX += forward.x * jz + right.x * jx;
      moveZ += forward.z * jz + right.z * jx;
    }

    const swimming = this.isSwimming();
    const jumpEdge = this.consumeJumpPress(); // always consumed so a buffered press can't fire a jump right after surfacing

    const len = Math.hypot(moveX, moveZ);
    const speed = swimming ? SWIM_SPEED : this.keys.has("ShiftLeft") ? SPRINT_SPEED : WALK_SPEED;
    if (len > 0) {
      moveX = (moveX / len) * speed;
      moveZ = (moveZ / len) * speed;
    }

    if (swimming) {
      // Space swims up, Shift swims down (Shift's land-only job, sprint, doesn't apply while
      // submerged) — held continuously, not edge-triggered like a jump.
      const up = this.keys.has("Space") || jumpEdge ? 1 : 0; // keyboard holds Space; touch only gets an edge-triggered pop upward
      const down = this.keys.has("ShiftLeft") ? 1 : 0;
      if (up || down) {
        this.velocity.y = (up - down) * SWIM_VERTICAL_SPEED;
      } else {
        this.velocity.y = Math.max(this.velocity.y + WATER_SINK_ACCEL * dt, -WATER_TERMINAL_VSPEED);
      }
      this.jumpsUsed = 0; // fresh double-jump the moment the player climbs back onto land
    } else {
      if (jumpEdge && this.jumpsUsed < MAX_JUMPS) {
        this.velocity.y = JUMP_SPEED;
        this.jumpsUsed++;
        this.onGround = false;
      }
      this.velocity.y = Math.max(this.velocity.y + GRAVITY * dt, -50); // terminal velocity
    }
    this.velocity.x = moveX;
    this.velocity.z = moveZ;

    // resolve one axis at a time so sliding along a wall/floor works
    this.moveAndCollide("x", this.velocity.x * dt);
    this.moveAndCollide("z", this.velocity.z * dt);
    this.onGround = false;
    this.moveAndCollide("y", this.velocity.y * dt);

    this.smoothedEyeY = null; // manual play snaps straight to the body again next autoWalk() call
    this.syncCamera();
  }

  /** Drives the same movement/collision/jump code as update() (via the shared KinematicEntity base), but from a target point instead of keyboard/joystick input — used for AFK auto-walk toward an objective. Still respects walls, gravity, and terrain, unlike a raw position teleport. */
  autoWalk(dt: number, targetX: number, targetZ: number) {
    this.walkKinematic(dt, targetX, targetZ, WALK_SPEED, AUTO_WALK_TURN_RATE, GRAVITY, JUMP_SPEED, MAX_JUMPS);
    this.syncCamera(dt);
  }

  private syncCamera(smoothDt?: number) {
    const targetEyeY = this.position.y + EYE_HEIGHT;

    // Manual play (no dt passed) snaps straight to the body — precise, responsive. Auto-walk
    // eases toward it instead, so step-ups and jump/land pops don't read as a hard camera snap.
    if (smoothDt === undefined) {
      this.camera.position.set(this.position.x, targetEyeY, this.position.z);
    } else {
      if (this.smoothedEyeY === null) this.smoothedEyeY = targetEyeY;
      const smoothing = 1 - Math.pow(0.00002, smoothDt); // ~small time constant, frame-rate independent
      this.smoothedEyeY += (targetEyeY - this.smoothedEyeY) * smoothing;
      this.camera.position.set(this.position.x, this.smoothedEyeY, this.position.z);
    }

    this.camera.rotation.order = "YXZ";
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch;
  }
}
