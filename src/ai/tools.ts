import { BLOCK_NAMES, BLOCK_NAME_TO_ID } from "../utils/Block";
import type { ChunkManager } from "../world/ChunkManager";
import type { CarManager } from "../entities/CarManager";
import type { PropManager } from "../entities/PropManager";
import type { MobManager } from "../entities/MobManager";
import type { ItemManager } from "../entities/ItemManager";
import type { ProjectileConfig } from "../entities/ProjectileManager";
import type { PartSpec } from "../entities/primitives";
import type { ControlBinding, ControlAction, LiftType } from "../entities/controls";
import type { ToolDef, ToolCall } from "./MiniMaxClient";

const CONTROL_ACTIONS: ControlAction[] = ["forward", "reverse", "turnLeft", "turnRight", "ascend", "descend"];

export interface World {
  chunks: ChunkManager;
  cars: CarManager;
  props: PropManager;
  mobs: MobManager;
  items: ItemManager;
}

// The shape vocabulary for spawn_object — same primitives regardless of behavior, so a
// new kind of object never needs a new tool, only a new parts list.
const PARTS_SCHEMA = {
  type: "array",
  description: "primitive shapes, positioned relative to x,y,z",
  items: {
    type: "object",
    properties: {
      shape: { type: "string", enum: ["box", "sphere", "cylinder", "cone"] },
      size: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "[width, height, depth] in blocks, max 20 each" },
      offset: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "[dx, dy, dz] from the origin" },
      color: { type: "string", description: "CSS color, e.g. '#33cc55' or 'crimson'" },
      rotationY: { type: "number", description: "radians, optional" },
      animate: { type: "string", enum: ["spin", "walkCycle"], description: "Optional procedural animation for this one part — no image assets, it's just rotated live based on the object's current speed. 'spin' for wheels, propellers, or any decorative spinning bit (idles gently, speeds up with movement). 'walkCycle' for legs (swings back and forth, still at rest, more pronounced the faster it's moving)." }
    },
    required: ["shape", "size", "offset"]
  }
};

// Lets the AI declare its own control scheme for a 'controllable' spawn_object instead of
// being locked to fixed WASD driving — a helicopter can bind ascend/descend to real keys.
// The action vocabulary stays fixed (no raw code) but the key choice and on-screen label are free.
const CONTROLS_SCHEMA = {
  type: "array",
  description: "Optional custom control scheme, shown to the player as an on-screen hint when they enter. Omit for the default forward(W)/reverse(S)/turnLeft(A)/turnRight(D) car controls.",
  items: {
    type: "object",
    properties: {
      key: { type: "string", description: "a JS KeyboardEvent.code, e.g. 'KeyW', 'Space', 'ShiftLeft', 'ArrowUp'" },
      action: { type: "string", enum: CONTROL_ACTIONS },
      label: { type: "string", description: "short label shown on screen, e.g. 'Ascend'" }
    },
    required: ["key", "action", "label"]
  }
};

// Only meaningful for behavior='holdable' — designs what firing the item actually launches,
// instead of every weapon shooting an identical generic pellet.
const PROJECTILE_SCHEMA = {
  type: "object",
  description: "Only for behavior='holdable'. Omit entirely for a plain default pellet.",
  properties: {
    parts: PARTS_SCHEMA,
    speed: { type: "number", description: "blocks/second, default 40" },
    explosive: { type: "boolean", description: "true for a rocket-launcher-style explosion with real physics knockback in a radius on impact, instead of just pushing whatever it directly hits" },
    blastRadius: { type: "number", description: "explosive only — radius in blocks, max 20, default 5" }
  }
};

export const TOOL_DEFS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "set_block",
      description: "Place or remove a single block in the world near the player.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "integer", description: "world X coordinate" },
          y: { type: "integer", description: "world Y coordinate, 0-63" },
          z: { type: "integer", description: "world Z coordinate" },
          block: { type: "string", enum: BLOCK_NAMES, description: "block type, 'air' removes it" }
        },
        required: ["x", "y", "z", "block"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fill_box",
      description: "Fill an axis-aligned box of blocks near the player. Good for walls, towers, pits, platforms. Max 32 blocks per axis.",
      parameters: {
        type: "object",
        properties: {
          x1: { type: "integer" }, y1: { type: "integer" }, z1: { type: "integer" },
          x2: { type: "integer" }, y2: { type: "integer" }, z2: { type: "integer" },
          block: { type: "string", enum: BLOCK_NAMES }
        },
        required: ["x1", "y1", "z1", "x2", "y2", "z2", "block"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fill_sphere",
      description: "Fill a sphere of blocks near the player. Good for domes, hills, craters, caves (use block 'air' to carve). Radius max 16.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "integer" }, y: { type: "integer" }, z: { type: "integer" },
          radius: { type: "integer" },
          block: { type: "string", enum: BLOCK_NAMES }
        },
        required: ["x", "y", "z", "radius", "block"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "build_road",
      description: "Build a road/path segment from (x1,z1) to (x2,z2). Cuts through terrain above road level and builds embankment under dips, so it never floats or gets buried, unlike fill_box at one fixed y. Use this instead of fill_box for ANY road, path, or track. Covers up to 200 blocks of length per call — for a long road, chain several calls end-to-end (each new call's x1,z1 = the previous call's x2,z2). By default it auto-follows the terrain's centerline height (fine for a simple path). For anything that needs a real design decision — a bridge over a valley, a level causeway, a custom grade — call get_terrain_profile first to see the actual ground height, then pass your own 'heights' here instead of leaving it to the automatic guess.",
      parameters: {
        type: "object",
        properties: {
          x1: { type: "integer" }, z1: { type: "integer" },
          x2: { type: "integer" }, z2: { type: "integer" },
          width: { type: "integer", description: "road width in blocks, max 8" },
          block: { type: "string", enum: BLOCK_NAMES, description: "road surface material, e.g. 'stone'" },
          heights: {
            type: "array",
            items: { type: "integer" },
            minItems: 2,
            maxItems: 20,
            description: "Optional: 2-20 y-values you choose yourself, evenly spaced from start to end and interpolated between — overrides the automatic terrain-following grade entirely. Use this to decide a bridge (keep values level across a dip), a cutting, or any custom elevation."
          }
        },
        required: ["x1", "z1", "x2", "z2", "width", "block"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "build_structure",
      description: "Build a real building — solid floor, hollow interior, four walls, a door, small windows, and a gabled roof — instead of faking one out of fill_box calls (which just produces a solid block, not somewhere you can walk in). Use this for ANY house, cabin, tower base, shrine, or similar structure. (x,y,z) is the SOUTH-WEST GROUND corner (y = ground height, same as get_terrain_profile/the player's y). Returns JSON {count, interior:{x,y,z}, entrance:{x,z}} — interior is the walkable center point inside (spawn_object there for whatever's inside), entrance is just outside the door (aim a path/road there).",
      parameters: {
        type: "object",
        properties: {
          x: { type: "integer" }, y: { type: "integer" }, z: { type: "integer" },
          width: { type: "integer", description: "east-west size in blocks, 4-40 — go big for a hall, tower base, or civilization-scale building" },
          depth: { type: "integer", description: "north-south size in blocks, 4-40" },
          height: { type: "integer", description: "wall height in blocks, 3-24" },
          wallBlock: { type: "string", enum: BLOCK_NAMES },
          roofBlock: { type: "string", enum: BLOCK_NAMES },
          doorSide: { type: "string", enum: ["north", "south", "east", "west"] }
        },
        required: ["x", "y", "z", "width", "depth", "height", "wallBlock", "roofBlock", "doorSide"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "get_terrain_profile",
      description: "Read the actual ground height at up to 20 evenly-spaced points along a line from (x1,z1) to (x2,z2) — use this BEFORE build_road when the path crosses uneven ground and you want to make a real decision (bridge vs. cutting vs. custom grade) instead of leaving it to build_road's automatic guess. Returns [{x,z,y}], y is null where that spot isn't loaded yet.",
      parameters: {
        type: "object",
        properties: {
          x1: { type: "integer" }, z1: { type: "integer" },
          x2: { type: "integer" }, z2: { type: "integer" },
          samples: { type: "integer", description: "how many points to sample, 2-20" }
        },
        required: ["x1", "z1", "x2", "z2", "samples"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "spawn_object",
      description: "Spawn ANY physical object in the world — a statue, a robot, an animal, a car, a helicopter, a monument, a creature, a vehicle, a weapon or tool, literally anything imaginable — built from primitive shapes (box/sphere/cylinder/cone) via 'parts'. There is no default appearance; you always design the look yourself. This ONE tool covers every kind of object — never invent a new tool for a new noun, only change 'parts' and 'behavior'. 'behavior' picks what it does: 'static' = decoration, motionless, player can't interact with it (statues, monuments, furniture, buildings). 'wander' = moves around BY ITSELF with no player control — it bakes a route around obstacles and walks it, pauses, repeats (robots, animals, zombies, wandering monsters); set 'hostile' true to mark it as an enemy the player's AFK auto-walk will detect and fire at. 'controllable' = THE ONLY BEHAVIOR THE PLAYER CAN ENTER — press E (or the on-screen ENTER button) to get in and drive/pilot it (cars, boats, tanks, helicopters, planes, spaceships, anything ridden or piloted). 'holdable' = an item lying in the world the player can pick up (press F nearby) and use (left-click fires a projectile — this is the ONLY tool that makes a gun, sword, wand, rocket launcher, or any other weapon/tool actually usable; a 'static' gun is just decoration nobody can pick up). Only 'controllable' objects use 'controls' (custom key bindings with on-screen labels — a ground vehicle needs forward/reverse/turnLeft/turnRight or just omit 'controls' for the WASD default; anything that should fly/hover needs ascend/descend bound to real keys too, or it will just drive on the ground despite looking like it flies), 'liftType' (only matters if it has ascend/descend: 'vtol' — default — can lift off from a standstill, for a helicopter/jetpack/spaceship; 'runway' means it can't climb until it's built up real forward speed by rolling first, for a fixed-wing PLANE — without this every 'plane' behaves like a helicopter and takes off vertically from a stop), and 'autopilot' (true = it drives/flies itself around whenever the player isn't inside, exactly like 'wander' behavior, but stays enterable — the player can take manual control anytime and it resumes automatically on exit). Only 'holdable' objects use 'projectile' — design what firing it actually launches: every weapon fires a generic tiny pellet by default, so a rocket launcher, bow, or anything distinct MUST set its own projectile.parts (e.g. an actual rocket shape) and, for something explosive, projectile.explosive=true with a projectile.blastRadius — otherwise a 'rocket launcher' just shoots the same pellet as every other gun.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "integer" },
          y: { type: "integer", description: "ground height, same as the player's current y" },
          z: { type: "integer" },
          parts: PARTS_SCHEMA,
          behavior: { type: "string", enum: ["static", "wander", "controllable", "holdable"] },
          liftType: { type: "string", enum: ["vtol", "runway"], description: "controllable + flight only — 'runway' needs takeoff speed like a real plane, 'vtol' (default) can lift off from a stop" },
          controls: CONTROLS_SCHEMA,
          autopilot: { type: "boolean", description: "controllable only — true if it should drive/fly itself around when the player isn't in it" },
          projectile: PROJECTILE_SCHEMA,
          hostile: { type: "boolean", description: "wander only — true marks it as an enemy (a zombie, monster, hostile robot): the player's AFK auto-walk will detect and fire at it automatically when idle and holding a weapon. Leave false (default) for a friendly/neutral animal or robot that should just be left alone." }
        },
        required: ["x", "y", "z", "parts", "behavior"]
      }
    }
  }
];

export function executeToolCall(call: ToolCall, world: World): string {
  const args = JSON.parse(call.function.arguments || "{}");
  const blockId = BLOCK_NAME_TO_ID[args.block] ?? 0;

  switch (call.function.name) {
    case "set_block": {
      const ok = world.chunks.setBlock(args.x, args.y, args.z, blockId);
      return ok ? `placed ${args.block} at (${args.x},${args.y},${args.z})` : "target chunk not loaded, skipped";
    }
    case "fill_box": {
      const count = world.chunks.fillBox(args.x1, args.y1, args.z1, args.x2, args.y2, args.z2, blockId);
      return `filled ${count} blocks of ${args.block}`;
    }
    case "build_road": {
      const heights = (args.heights ?? undefined) as number[] | undefined;
      const count = world.chunks.buildRoad(args.x1, args.z1, args.x2, args.z2, args.width, blockId, heights);
      return `paved ${count} blocks of road from (${args.x1},${args.z1}) to (${args.x2},${args.z2})${heights?.length ? " using your own elevation" : ""}`;
    }
    case "build_structure": {
      const wallBlock = BLOCK_NAME_TO_ID[args.wallBlock] ?? 3;
      const roofBlock = BLOCK_NAME_TO_ID[args.roofBlock] ?? 3;
      const doorSide = (["north", "south", "east", "west"].includes(args.doorSide) ? args.doorSide : "south") as "north" | "south" | "east" | "west";
      const result = world.chunks.buildStructure(args.x, args.y, args.z, args.width, args.depth, args.height, wallBlock, roofBlock, doorSide);
      return JSON.stringify(result);
    }
    case "get_terrain_profile": {
      const profile = world.chunks.getTerrainProfile(args.x1, args.z1, args.x2, args.z2, args.samples ?? 10);
      return JSON.stringify(profile);
    }
    case "fill_sphere": {
      const count = world.chunks.fillSphere(args.x, args.y, args.z, args.radius, blockId);
      return `filled sphere of ${count} blocks of ${args.block}`;
    }
    case "spawn_object": {
      const parts = (args.parts ?? []) as PartSpec[];
      switch (args.behavior) {
        case "wander": {
          const hostile = !!args.hostile;
          world.mobs.spawn(args.x, args.y, args.z, parts, hostile);
          return `spawned a ${parts.length}-part wandering object${hostile ? " (hostile)" : ""} at (${args.x},${args.y},${args.z})`;
        }
        case "controllable": {
          const controls = (args.controls ?? undefined) as ControlBinding[] | undefined;
          const autopilot = !!args.autopilot;
          const liftType = (args.liftType === "runway" ? "runway" : "vtol") as LiftType;
          world.cars.spawn(args.x, args.y, args.z, parts, controls, autopilot, liftType);
          return `spawned a ${parts.length}-part controllable object${controls?.length ? " with custom controls" : ""}${autopilot ? " (autopilot)" : ""}${liftType === "runway" ? " (runway takeoff)" : ""} at (${args.x},${args.y},${args.z})`;
        }
        case "holdable": {
          const prop = world.props.spawn(args.x, args.y, args.z, parts);
          const projectile = (args.projectile ?? {}) as ProjectileConfig;
          world.items.register(prop, parts, projectile);
          return `placed a ${parts.length}-part holdable item${projectile.explosive ? " (explosive)" : ""} at (${args.x},${args.y},${args.z}) — walk up and press F to pick it up`;
        }
        default: {
          world.props.spawn(args.x, args.y, args.z, parts);
          return `built a ${parts.length}-part static object at (${args.x},${args.y},${args.z})`;
        }
      }
    }
    default:
      return `unknown tool: ${call.function.name}`;
  }
}
