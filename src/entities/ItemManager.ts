import { Prop } from "./Prop";
import type { PartSpec } from "./primitives";
import type { ProjectileConfig } from "./ProjectileManager";

export interface ItemEntry {
  prop: Prop;
  parts: PartSpec[]; // kept so a picked-up item's viewmodel can be built from the same look
  color: string;
  projectile: ProjectileConfig; // what firing this item actually launches — a rocket vs. a generic pellet
}

// Tracks holdable spawn_object items lying in the world so the player can walk up and pick
// one up (F). Once picked up an item leaves this list entirely — no drop mechanic yet.
export class ItemManager {
  items: ItemEntry[] = [];
  /** Fired right after a new holdable item is registered — main.ts wires this to auto-equip it directly into the player's hand instead of leaving it on the ground to walk over to. */
  onSpawned?: (entry: ItemEntry) => void;

  register(prop: Prop, parts: PartSpec[], projectile: ProjectileConfig = {}) {
    const color = parts[0]?.color ?? "#888888";
    const entry: ItemEntry = { prop, parts, color, projectile };
    this.items.push(entry);
    this.onSpawned?.(entry);
  }

  findNearby(pos: { x: number; z: number }, maxDist: number): ItemEntry | null {
    let best: ItemEntry | null = null;
    let bestDist = maxDist;
    for (const entry of this.items) {
      const d = Math.hypot(entry.prop.position.x - pos.x, entry.prop.position.z - pos.z);
      if (d < bestDist) {
        bestDist = d;
        best = entry;
      }
    }
    return best;
  }

  remove(entry: ItemEntry) {
    const i = this.items.indexOf(entry);
    if (i >= 0) this.items.splice(i, 1);
  }
}
