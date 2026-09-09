import * as THREE from "three";

export type ShapeType = "box" | "sphere" | "cylinder" | "cone";
export type PartAnimation = "spin" | "walkCycle";

export interface PartSpec {
  shape: ShapeType;
  size: [number, number, number]; // [width, height, depth] in blocks
  offset: [number, number, number]; // [dx, dy, dz] from the group's origin
  color?: string;
  rotationY?: number; // radians
  animate?: PartAnimation; // "spin" for wheels/propellers/decorative bits, "walkCycle" for legs
}

const MAX_PARTS = 40;
const MAX_DIM = 20;

function buildGeometry(shape: ShapeType, [w, h, d]: [number, number, number]): THREE.BufferGeometry {
  switch (shape) {
    case "sphere":
      return new THREE.SphereGeometry(Math.max(w, h, d) / 2, 14, 10);
    case "cylinder":
      return new THREE.CylinderGeometry(w / 2, w / 2, h, 14);
    case "cone":
      return new THREE.ConeGeometry(w / 2, h, 14);
    default:
      return new THREE.BoxGeometry(w, h, d);
  }
}

// Shared by anything the AI can visually design from primitives — decorative props
// (spawn_structure) and vehicle bodies (spawn_car) alike, so a "car" is just whatever
// shapes the AI describes instead of one hardcoded mesh.
export function buildPartsGroup(parts: PartSpec[]): THREE.Group {
  const group = new THREE.Group();

  for (const part of parts.slice(0, MAX_PARTS)) {
    const size: [number, number, number] = [
      Math.min(MAX_DIM, Math.max(0.1, part.size?.[0] ?? 1)),
      Math.min(MAX_DIM, Math.max(0.1, part.size?.[1] ?? 1)),
      Math.min(MAX_DIM, Math.max(0.1, part.size?.[2] ?? 1))
    ];

    let color = 0x888888;
    try {
      color = new THREE.Color(part.color || "#888888").getHex();
    } catch {
      // invalid color string from the model — fall back to gray
    }

    const geometry = buildGeometry(part.shape, size);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color }));
    const [dx, dy, dz] = part.offset ?? [0, 0, 0];
    mesh.position.set(dx, dy, dz);
    if (part.rotationY) mesh.rotation.y = part.rotationY;
    if (part.animate === "spin" || part.animate === "walkCycle") {
      mesh.userData.animate = part.animate;
      mesh.userData.animatePhase = Math.random() * Math.PI * 2; // desyncs multiple legs/wheels so they don't move in lockstep
    }
    group.add(mesh);
  }

  return group;
}

/**
 * Procedurally animates any child mesh tagged with `animate` in buildPartsGroup — no sprite
 * sheets or external assets, just rotating the part itself each frame based on the entity's
 * current speed. "spin" idles gently and speeds up with movement (wheels, propellers,
 * decorative bits); "walkCycle" oscillates back and forth, amplitude scaling with speed, and
 * sits still at speed 0 (legs). Call every frame with a monotonic elapsed-seconds clock —
 * rotation is set absolutely from it, not accumulated, so there's nothing to desync.
 */
export function animatePartsGroup(group: THREE.Object3D, speed: number, elapsed: number) {
  const absSpeed = Math.abs(speed);
  for (const child of group.children) {
    const kind = child.userData.animate as PartAnimation | undefined;
    if (!kind) continue;
    const phase = (child.userData.animatePhase as number) ?? 0;

    if (kind === "spin") {
      const rate = 0.8 + absSpeed * 0.6;
      child.rotation.x = elapsed * rate + phase;
    } else if (kind === "walkCycle") {
      const amplitude = Math.min(1, absSpeed / 4) * 0.6;
      child.rotation.x = Math.sin(elapsed * 6 + phase) * amplitude;
    }
  }
}

// Bodies here are yaw-locked (roll/pitch disabled), so a quaternion's rotation is always
// pure yaw around Y — these two are just that special-case conversion.
export function yawFromQuat(q: { x: number; y: number; z: number; w: number }): number {
  return 2 * Math.atan2(q.y, q.w);
}
export function quatFromYaw(yaw: number): { x: number; y: number; z: number; w: number } {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

export interface PartBounds {
  halfWidth: number;
  halfLength: number;
  bottomOffset: number; // lowest point of the structure, relative to its origin
  topOffset: number; // highest point, relative to its origin
}

// Approximate AABB from the parts list (ignores rotation for simplicity) so gravity/collision
// can work on any AI-designed shape without knowing its layout in advance.
export function computePartBounds(parts: PartSpec[]): PartBounds {
  if (parts.length === 0) return { halfWidth: 0.5, halfLength: 0.5, bottomOffset: -0.5, topOffset: 0.5 };

  let halfWidth = 0, halfLength = 0, bottomOffset = Infinity, topOffset = -Infinity;
  for (const part of parts) {
    const [sx, sy, sz] = part.size ?? [1, 1, 1];
    const [dx, dy, dz] = part.offset ?? [0, 0, 0];
    halfWidth = Math.max(halfWidth, Math.abs(dx) + sx / 2);
    halfLength = Math.max(halfLength, Math.abs(dz) + sz / 2);
    bottomOffset = Math.min(bottomOffset, dy - sy / 2);
    topOffset = Math.max(topOffset, dy + sy / 2);
  }
  return { halfWidth, halfLength, bottomOffset, topOffset };
}
