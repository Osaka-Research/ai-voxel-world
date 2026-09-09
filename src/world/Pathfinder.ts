import type { ChunkManager } from "./ChunkManager";

export interface Waypoint {
  x: number;
  y: number;
  z: number;
}

const SQRT2 = Math.SQRT2;

/** Ground solid underfoot, two blocks of clear air above it — a generic "something can stand here" check, independent of any one entity's exact size. */
function isWalkable(chunks: ChunkManager, x: number, y: number, z: number): boolean {
  return chunks.isSolid(x, y - 1, z) && !chunks.isSolid(x, y, z) && !chunks.isSolid(x, y + 1, z);
}

/** Finds the nearest walkable surface at this (x,z) column, searching up then down from a reference height. Returns null if nothing walkable is in range (cliff too tall, ceiling too low, etc). */
function findSurfaceY(chunks: ChunkManager, x: number, z: number, aroundY: number, maxUp: number, maxDown: number): number | null {
  for (let dy = 0; dy <= maxUp; dy++) {
    if (isWalkable(chunks, x, z, aroundY + dy)) return aroundY + dy;
  }
  for (let dy = 1; dy <= maxDown; dy++) {
    if (isWalkable(chunks, x, z, aroundY - dy)) return aroundY - dy;
  }
  return null;
}

interface NodeData {
  x: number;
  z: number;
  y: number;
  g: number;
  f: number;
  parent: string | null;
}

const key = (x: number, z: number) => `${x},${z}`;

/**
 * Grid A* over the voxel terrain — this is what "baking" a route means here: run it once
 * when an entity picks a new destination, then have it walk the returned waypoints, instead
 * of driving/walking in a straight random line and slamming into whatever's in the way.
 * Bounded by maxIterations so a bad/unreachable target can't stall the frame.
 */
export function findPath(
  chunks: ChunkManager,
  start: Waypoint,
  goalX: number,
  goalZ: number,
  maxIterations = 300
): Waypoint[] | null {
  const startX = Math.floor(start.x);
  const startZ = Math.floor(start.z);
  const startY = findSurfaceY(chunks, startX, startZ, Math.round(start.y), 2, 4) ?? Math.round(start.y);
  const goalXi = Math.floor(goalX);
  const goalZi = Math.floor(goalZ);

  const heuristic = (x: number, z: number) => Math.hypot(x - goalXi, z - goalZi);

  const nodes = new Map<string, NodeData>();
  const open = new Set<string>();
  const closed = new Set<string>();

  const startKey = key(startX, startZ);
  nodes.set(startKey, { x: startX, z: startZ, y: startY, g: 0, f: heuristic(startX, startZ), parent: null });
  open.add(startKey);

  let iterations = 0;
  let currentKey: string | null = null;

  while (open.size > 0 && iterations < maxIterations) {
    iterations++;

    let bestKey: string | null = null;
    let bestF = Infinity;
    for (const k of open) {
      const n = nodes.get(k)!;
      if (n.f < bestF) {
        bestF = n.f;
        bestKey = k;
      }
    }
    currentKey = bestKey!;
    const current = nodes.get(currentKey)!;

    if (Math.hypot(current.x - goalXi, current.z - goalZi) <= 1) break;

    open.delete(currentKey);
    closed.add(currentKey);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dz === 0) continue;
        const nx = current.x + dx;
        const nz = current.z + dz;
        const nk = key(nx, nz);
        if (closed.has(nk)) continue;

        // Up to 2 blocks up — matches what a double-jump can actually clear (see KinematicEntity),
        // so a route over a real "double block" ledge is a legitimate, plannable move here instead
        // of something the entity can only ever detour around no matter how far that detour is.
        const ny = findSurfaceY(chunks, nx, nz, current.y, 2, 3);
        if (ny === null) continue;

        // A 2-block step costs more than a 1-block one — same direction, still prefers the
        // gentler route when one's available, just no longer refuses the steep one outright.
        const stepCost = (dx !== 0 && dz !== 0 ? SQRT2 : 1) + Math.abs(ny - current.y) * 0.5;
        const g = current.g + stepCost;
        const existing = nodes.get(nk);
        if (!existing || g < existing.g) {
          nodes.set(nk, { x: nx, z: nz, y: ny, g, f: g + heuristic(nx, nz), parent: currentKey });
          open.add(nk);
        }
      }
    }
  }

  if (currentKey === null) return null;
  const last = nodes.get(currentKey)!;
  if (Math.hypot(last.x - goalXi, last.z - goalZi) > 1) return null; // ran out of budget/reachable area without arriving

  const path: Waypoint[] = [];
  let cursor: string | null = currentKey;
  while (cursor !== null) {
    const n: NodeData = nodes.get(cursor)!;
    path.push({ x: n.x + 0.5, y: n.y, z: n.z + 0.5 });
    cursor = n.parent;
  }
  path.reverse();
  return path;
}
