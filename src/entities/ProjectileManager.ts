import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { buildPartsGroup, computePartBounds, type PartSpec } from "./primitives";
import type { PhysicsWorld } from "../world/PhysicsWorld";

const DEFAULT_SPEED = 40;
const LIFETIME_MS = 3000;
const DEFAULT_HALF_SIZE = 0.12;
const IMPACT_SLOWDOWN_RATIO = 0.4; // if speed drops below this fraction of launch speed, count it as a hit
const FLASH_LIFETIME_MS = 350;

export interface ProjectileConfig {
  parts?: PartSpec[]; // AI-designed look, e.g. an actual rocket shape instead of a generic pellet
  speed?: number;
  explosive?: boolean;
  blastRadius?: number;
}

interface ActiveProjectile {
  mesh: THREE.Object3D;
  body: RAPIER.RigidBody;
  expiresAt: number;
  launchSpeed: number;
  explosive: boolean;
  blastRadius: number;
}

interface ActiveFlash {
  mesh: THREE.Mesh;
  expiresAt: number;
  startedAt: number;
}

// A fired holdable-item projectile: a real dynamic rigid body, so hitting a creature,
// vehicle, or prop actually pushes it via Rapier's normal collision response. Explosive
// projectiles (a rocket) also apply an outward knockback impulse in a radius on impact —
// detected as a sharp velocity drop from hitting something solid, since there's no
// contact-event API wired up yet, just continuous transform/velocity reads. There's still no
// health/damage system anywhere — knockback is the honest scope of "using a weapon" here.
export class ProjectileManager {
  private scene: THREE.Scene;
  private physics: PhysicsWorld;
  private active: ActiveProjectile[] = [];
  private flashes: ActiveFlash[] = [];

  /** Set by main.ts to apply real knockback to nearby cars/mobs/props when an explosive projectile detonates. */
  onExplode?: (position: THREE.Vector3, radius: number) => void;

  constructor(scene: THREE.Scene, physics: PhysicsWorld) {
    this.scene = scene;
    this.physics = physics;
  }

  fire(origin: THREE.Vector3, direction: THREE.Vector3, color: string, config: ProjectileConfig = {}) {
    const speed = config.speed ?? DEFAULT_SPEED;
    const hasParts = !!config.parts && config.parts.length > 0;
    const bounds = hasParts ? computePartBounds(config.parts!) : null;
    const halfExtents: [number, number, number] = bounds
      ? [bounds.halfWidth, (bounds.topOffset - bounds.bottomOffset) / 2, bounds.halfLength]
      : [DEFAULT_HALF_SIZE, DEFAULT_HALF_SIZE, DEFAULT_HALF_SIZE];

    const body = this.physics.createDynamicBox(origin.x, origin.y, origin.z, halfExtents);
    body.setLinvel({ x: direction.x * speed, y: direction.y * speed, z: direction.z * speed }, true);
    body.setEnabledRotations(false, true, false, true);

    let mesh: THREE.Object3D;
    if (hasParts) {
      mesh = buildPartsGroup(config.parts!);
    } else {
      let hex = 0xffcc33;
      try {
        hex = new THREE.Color(color || "#ffcc33").getHex();
      } catch {
        // invalid color string — fall back to the default
      }
      mesh = new THREE.Mesh(
        new THREE.BoxGeometry(DEFAULT_HALF_SIZE * 2, DEFAULT_HALF_SIZE * 2, DEFAULT_HALF_SIZE * 2),
        new THREE.MeshBasicMaterial({ color: hex })
      );
    }
    mesh.position.copy(origin);
    mesh.lookAt(origin.clone().add(direction));
    this.scene.add(mesh);

    this.active.push({
      mesh,
      body,
      expiresAt: performance.now() + LIFETIME_MS,
      launchSpeed: speed,
      explosive: !!config.explosive,
      blastRadius: Math.min(20, Math.max(1, config.blastRadius ?? 5))
    });
  }

  /** Call every frame — syncs visuals from physics, detects impact (for explosives), and cleans up expired shots. */
  update() {
    const now = performance.now();
    for (let i = this.active.length - 1; i >= 0; i--) {
      const p = this.active[i];
      const t = p.body.translation();
      const v = p.body.linvel();
      const currentSpeed = Math.hypot(v.x, v.y, v.z);
      const hitSomething = p.explosive && currentSpeed < p.launchSpeed * IMPACT_SLOWDOWN_RATIO;

      if (hitSomething || now > p.expiresAt) {
        if (p.explosive) this.explode(new THREE.Vector3(t.x, t.y, t.z), p.blastRadius);
        this.scene.remove(p.mesh);
        this.physics.removeBody(p.body);
        this.active.splice(i, 1);
        continue;
      }
      p.mesh.position.set(t.x, t.y, t.z);
    }

    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      if (now > f.expiresAt) {
        this.scene.remove(f.mesh);
        this.flashes.splice(i, 1);
        continue;
      }
      const progress = (now - f.startedAt) / FLASH_LIFETIME_MS;
      f.mesh.scale.setScalar(1 + progress * 4);
      (f.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - progress;
    }
  }

  private explode(position: THREE.Vector3, radius: number) {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.6, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xffaa33, transparent: true, opacity: 1 })
    );
    mesh.position.copy(position);
    this.scene.add(mesh);
    this.flashes.push({ mesh, expiresAt: performance.now() + FLASH_LIFETIME_MS, startedAt: performance.now() });

    this.onExplode?.(position, radius);
  }
}
