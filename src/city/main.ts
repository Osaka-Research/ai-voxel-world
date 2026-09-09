import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { color } from "three/tsl";
import { SkyscraperGenerator, createSkyscraperMaterial, pickBuildingColor } from "three/addons/generators/city/SkyscraperGenerator.js";
import { createRoadMaterial } from "three/addons/generators/CityGenerator.js";
import { SidewalkGenerator } from "three/addons/generators/city/SidewalkGenerator.js";
import { TerrainGenerator } from "three/addons/generators/TerrainGenerator.js";
import { ForestGenerator } from "three/addons/generators/ForestGenerator.js";
import { TreeGenerator, createTreeMaterial } from "three/addons/generators/TreeGenerator.js";
import RAPIER from "@dimforge/rapier3d-compat";
import { TouchControls } from "../player/TouchControls";

// A separate, parallel mode — not part of the voxel game's module graph at all. The voxel
// world (src/main.ts) stays on plain WebGLRenderer/MeshLambertMaterial + its own hand-rolled
// voxel-AABB collision; this page is the smooth/PBR side of the "which architecture" fork,
// built on the real three.js WebGPURenderer + TSL node-material city generator instead of
// reimplementing one, with Rapier (already a project dependency, see world/PhysicsWorld.ts)
// providing real trimesh collision against the generated geometry so it's actually walkable,
// not just an orbiting camera. See ChunkManager.buildSettlement for the voxel-native equivalent
// this was weighed against.

const GRAVITY_Y = -28;
const WALK_SPEED = 7;
const SPRINT_SPEED = 12;
const AUTOWALK_SPEED = 7;
const AUTOWALK_TURN_RATE = 3;
const JUMP_SPEED = 9;
const PLAYER_RADIUS = 0.35;
const PLAYER_HALF_HEIGHT = 0.85; // capsule half-height between the two end caps, not total height
const EYE_HEIGHT = 1.6;
const IDLE_AUTOWALK_MS = 5000; // same threshold the voxel game uses
const ARRIVE_DIST = 4;
const PARTNER_SPEED = 6.2; // a bit slower than the player's own autowalk so it doesn't lead
const PARTNER_TURN_RATE = 3;

/** A simple primitive humanoid — plain MeshStandardMaterial mixes fine with the TSL node
 * materials in this same WebGPURenderer scene, so no node-material work is needed just for a
 * solid-color companion. Same "distinct outfit, not a mannequin" idea as the voxel game's own
 * Partner (entities/Partner.ts), just far fewer parts since there's no walkCycle system here —
 * legs swing on a plain sine instead. */
function buildPartnerMesh(): { group: THREE.Group; legL: THREE.Mesh; legR: THREE.Mesh } {
  const group = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.7, 0.35), new THREE.MeshStandardMaterial({ color: 0xe76f51 }));
  torso.position.y = 1.15;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 12), new THREE.MeshStandardMaterial({ color: 0xffd8a8 }));
  head.position.y = 1.72;
  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.75, 0.22), new THREE.MeshStandardMaterial({ color: 0x22333b }));
  legL.position.set(-0.16, 0.4, 0);
  const legR = legL.clone();
  legR.position.x = 0.16;
  group.add(torso, head, legL, legR);
  group.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { group, legL, legR };
}

const statusEl = document.getElementById("status")!;
function setStatus(text: string) {
  statusEl.textContent = text;
}

/** Registers a fixed trimesh collider matching a mesh's exact world-space geometry (position + rotation), same trick world/PhysicsWorld.ts uses for voxel chunks — works for both indexed and non-indexed BufferGeometry. Returns the body so a streaming caller can remove it again on unload. */
function addTrimeshCollider(world: RAPIER.World, mesh: THREE.Mesh): RAPIER.RigidBody | null {
  const geometry = mesh.geometry;
  const posAttr = geometry.getAttribute("position");
  if (!posAttr) return null;
  const positions = posAttr.array as Float32Array;

  let indices: Uint32Array;
  if (geometry.index) {
    indices = Uint32Array.from(geometry.index.array);
  } else {
    indices = new Uint32Array(positions.length / 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
  }
  if (indices.length === 0) return null;

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  mesh.matrixWorld.decompose(pos, quat, scale);

  const bodyDesc = RAPIER.RigidBodyDesc.fixed()
    .setTranslation(pos.x, pos.y, pos.z)
    .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w });
  const body = world.createRigidBody(bodyDesc);
  world.createCollider(RAPIER.ColliderDesc.trimesh(positions, indices), body);
  return body;
}

// --- streamed city blocks — generate/collide only what's near the player, exactly like the
// voxel game's own ChunkManager, instead of building one big fixed-size city upfront. Each
// "block" is BLOCK_LOTS_X x BLOCK_LOTS_Z towers, positioned on an infinite periodic grid
// (blockX = bx * PERIOD_X, no centering offset) — that positioning is deliberately the same
// convention createRoadMaterial's mod()-based street/marking pattern already tiles on forever,
// so the ground plane's road markings line up with streamed blocks with zero extra math.
const STREET = 22;
const LOT = 30;
const LOTS_X = 3;
const LOTS_Z = 2;
const BLOCK_W = LOTS_X * LOT;
const BLOCK_D = LOTS_Z * LOT;
const PERIOD_X = BLOCK_W + STREET;
const PERIOD_Z = BLOCK_D + STREET;
const RENDER_DISTANCE = 1; // in blocks — circular, so this is a 5-block plus-shape (30 buildings resident)
const UNLOAD_DISTANCE = RENDER_DISTANCE + 1;

const blockKey = (bx: number, bz: number) => `${bx},${bz}`;

// Streets run as full continuous lines through the whole infinite grid (not just between two
// specific blocks — the road shader's mod() pattern is invariant in the other axis), so
// "nearest street line" is all the routing autowalk needs: no A* required, walking along one
// axis at a time from any point to its nearest line, then to the target, never crosses a
// building, because a street line by construction is never inside one.
function nearestStreetX(x: number): number {
  return Math.round((x + STREET / 2) / PERIOD_X) * PERIOD_X - STREET / 2;
}
function nearestStreetZ(z: number): number {
  return Math.round((z + STREET / 2) / PERIOD_Z) * PERIOD_Z - STREET / 2;
}

// Deterministic per-block hash so revisiting a block later regenerates the exact same towers —
// same reasoning as the voxel game's per-chunk seeded noise (ChunkManager/terrain.ts).
function hash2(a: number, b: number, salt: number): number {
  const s = Math.sin(a * 12.9898 + b * 78.233 + salt * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

interface LoadedBlock {
  group: THREE.Group;
  bodies: RAPIER.RigidBody[];
  sidewalk: THREE.Matrix4;
}

class CityStreamer {
  private scene: THREE.Scene;
  private physics: RAPIER.World;
  private seed: number;
  private loaded = new Map<string, LoadedBlock>();
  private lastCenter = { bx: NaN, bz: NaN };

  // SidewalkGenerator is an InstancedMeshGenerator: build() can be called repeatedly with an
  // updated placement list and returns the same mesh each time, so scene.add()-ing the result
  // again is a harmless no-op re-parent, not a duplicate. One shared instance rebuilt as blocks
  // stream in/out, not recreated per block.
  //
  // The rest of the generators/city/ folder (benches, streetlights, traffic lights, parked
  // cars, pedestrians, trashcans, hydrants, street trees as instanced furniture) exist only on
  // three.js's unreleased GitHub master branch, not in the published npm package (three@0.185.1
  // — confirmed the latest) — `three/addons/generators/city/` only ships SkyscraperGenerator and
  // SidewalkGenerator right now. Left out rather than vendored from an unpublished branch.
  private sidewalkGen = new SidewalkGenerator({ width: BLOCK_W, depth: BLOCK_D, height: 0.4 });
  private treeMaterial = createTreeMaterial();

  constructor(scene: THREE.Scene, physics: RAPIER.World, seed: number) {
    this.scene = scene;
    this.physics = physics;
    this.seed = seed;
  }

  update(playerX: number, playerZ: number) {
    const bx = Math.floor(playerX / PERIOD_X);
    const bz = Math.floor(playerZ / PERIOD_Z);
    if (bx === this.lastCenter.bx && bz === this.lastCenter.bz) return;
    this.lastCenter = { bx, bz };

    for (let dx = -RENDER_DISTANCE; dx <= RENDER_DISTANCE; dx++) {
      for (let dz = -RENDER_DISTANCE; dz <= RENDER_DISTANCE; dz++) {
        if (dx * dx + dz * dz > RENDER_DISTANCE * RENDER_DISTANCE) continue;
        const k = blockKey(bx + dx, bz + dz);
        if (!this.loaded.has(k)) this.loadBlock(bx + dx, bz + dz);
      }
    }

    for (const [k, block] of this.loaded) {
      const [lbx, lbz] = k.split(",").map(Number);
      const ddx = lbx - bx;
      const ddz = lbz - bz;
      if (ddx * ddx + ddz * ddz > UNLOAD_DISTANCE * UNLOAD_DISTANCE) this.unloadBlock(k, block);
    }
  }

  private loadBlock(bx: number, bz: number) {
    const group = new THREE.Group();
    const bodies: RAPIER.RigidBody[] = [];
    const blockX = bx * PERIOD_X;
    const blockZ = bz * PERIOD_Z;

    for (let lx = 0; lx < LOTS_X; lx++) {
      for (let lz = 0; lz < LOTS_Z; lz++) {
        const lotSeed = Math.floor(hash2(bx * LOTS_X + lx, bz * LOTS_Z + lz, this.seed) * 1e6);
        const tall = hash2(lotSeed, 1, this.seed);
        const material = createSkyscraperMaterial(color(pickBuildingColor(lotSeed)));
        const generator = new SkyscraperGenerator({
          seed: lotSeed,
          totalHeight: 38 + tall * tall * 114,
          footprint: { width: LOT - 1 - hash2(lotSeed, 2, this.seed) * 4, depth: LOT - 1 - hash2(lotSeed, 3, this.seed) * 4 },
          floorHeight: 3.4 + hash2(lotSeed, 4, this.seed) * 1.8,
          bayWidth: 1.9 + hash2(lotSeed, 5, this.seed) * 2.1,
          pierWidth: 0.4 + hash2(lotSeed, 6, this.seed) * 0.5,
          pierDepth: 0.3 + hash2(lotSeed, 7, this.seed) * 0.4,
          setbackDepth: hash2(lotSeed, 8, this.seed) < 0.4 ? 0.8 + hash2(lotSeed, 9, this.seed) * 2 : 0,
          stringCourseEvery: hash2(lotSeed, 10, this.seed) < 0.85 ? 3 + Math.floor(hash2(lotSeed, 11, this.seed) * 6) : 0
        }, material);

        const building = generator.build();
        building.position.set(blockX + (lx + 0.5) * LOT, 0, blockZ + (lz + 0.5) * LOT);
        building.castShadow = true;
        building.receiveShadow = true;
        group.add(building);
      }
    }

    // A couple of individual TreeGenerator trees near a block corner clear of any building —
    // unlike the instanced furniture below, each tree is its own real Mesh, so it just rides
    // along with the block's own group (disposed generically by the traverse below on unload).
    for (let i = 0; i < 2; i++) {
      const treeSeed = Math.floor(hash2(bx * 41 + i, bz * 43, this.seed) * 1e6) || 1;
      const tree = new TreeGenerator(this.treeMaterial).setSeed(treeSeed).build();
      const tx = blockX + (i === 0 ? 2 : BLOCK_W - 2);
      const tz = blockZ + (i === 0 ? 2 : BLOCK_D - 2);
      tree.position.set(tx, 0, tz);
      tree.castShadow = true;
      group.add(tree);
    }

    this.scene.add(group);
    group.updateMatrixWorld(true);
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const body = addTrimeshCollider(this.physics, obj);
        if (body) bodies.push(body);
      }
    });

    this.loaded.set(blockKey(bx, bz), {
      group, bodies,
      sidewalk: new THREE.Matrix4().makeTranslation(blockX + BLOCK_W / 2, 0, blockZ + BLOCK_D / 2)
    });
    this.rebuildFurniture();
  }

  /** Re-flattens every loaded block's sidewalk placement into one list and calls build() again
   * — cheap even at this scale (one InstancedMesh update, not a rebuild-from-scratch). */
  private rebuildFurniture() {
    const sidewalks: THREE.Matrix4[] = [];
    for (const block of this.loaded.values()) sidewalks.push(block.sidewalk);

    this.scene.add(this.sidewalkGen.build(sidewalks));
  }

  private unloadBlock(key: string, block: LoadedBlock) {
    this.scene.remove(block.group);
    block.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m.dispose());
      }
    });
    for (const body of block.bodies) this.physics.removeRigidBody(body);
    this.loaded.delete(key);
    this.rebuildFurniture();
  }
}

async function main() {
  setStatus("initializing WebGPU renderer + physics…");

  const [renderer] = await Promise.all([
    (async () => {
      const r = new WebGPURenderer({ antialias: true });
      await r.init();
      return r;
    })(),
    RAPIER.init()
  ]);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  document.body.appendChild(renderer.domElement);

  const physics = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1e2b);
  scene.fog = new THREE.FogExp2(0x1a1e2b, 0.0016);

  const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 4000);

  // Lighting for the PBR node materials — a sun for shadows/form, a soft sky fill so
  // shadowed facades don't go pure black, matching the road/building shaders' own
  // camera-distance-based detail fade.
  const sun = new THREE.DirectionalLight(0xfff1e0, 3);
  sun.position.set(220, 300, 150);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024); // was 2048 — halves shadow-pass cost, hard to tell apart at street level
  sun.shadow.camera.left = -170;
  sun.shadow.camera.right = 170;
  sun.shadow.camera.top = 170;
  sun.shadow.camera.bottom = -170;
  sun.shadow.camera.far = 900;
  scene.add(sun);
  scene.add(new THREE.HemisphereLight(0x8fa8ff, 0x1a1410, 1.1));

  setStatus("generating city…");

  const seed = Number(new URLSearchParams(location.search).get("seed")) || 1;

  // Same periodic block/street pattern createRoadMaterial's own mod()-based shader tiles
  // forever — cityW/cityD are only a phase offset for that mod(), so 0 is fine for an
  // unbounded ground (see CityStreamer's own comment for why the block positions line up).
  // blocksX/blocksZ aren't used by the road shader itself (only by CityGenerator's own layout
  // math for centering, irrelevant here) — filled in only to satisfy the shared layout type.
  const roadLayout = { street: STREET, lot: LOT, lotsX: LOTS_X, lotsZ: LOTS_Z, blockW: BLOCK_W, blockD: BLOCK_D, cityW: 0, cityD: 0, blocksX: 1, blocksZ: 1 };
  const roadMaterial = createRoadMaterial(roadLayout);
  // Large but still finite — genuinely infinite streaming would need the ground plane
  // itself re-tiled around the player too; this is generous enough for one session's walk.
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), roadMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // A one-time decorative backdrop, not streamed — TerrainGenerator/ForestGenerator make
  // undulating natural terrain, which doesn't fit the flat infinite street grid, so this is a
  // single fixed patch off past a corner of the starting area rather than something that tiles
  // with it. Non-collidable and outside the streamed block grid's own bookkeeping — if the
  // player wanders far enough in that direction, city blocks stream in on top of it regardless,
  // since the grid itself has no edge. Good enough as scenery near spawn, not a seamless biome.
  const terrain = new TerrainGenerator({ seed });
  const terrainMesh = terrain.build();
  terrainMesh.position.set(-500, -20, -500);
  scene.add(terrainMesh);
  const forest = new ForestGenerator({ count: 40000 });
  const forestMesh = forest.build(terrain);
  forestMesh.position.copy(terrainMesh.position);
  scene.add(forestMesh);

  setStatus("building collision…");
  scene.updateMatrixWorld(true);
  addTrimeshCollider(physics, ground);

  const streamer = new CityStreamer(scene, physics, seed);

  // --- autowalk objective: a bobbing marker a few blocks away, on a street intersection.
  // Routing is a simple 2-leg walk (to your nearest street line, then along it to the target's)
  // instead of A* — see nearestStreetX/Z's comment for why that's always valid on this grid.
  // Player and partner each get their OWN route to the same target, computed from wherever
  // each of them actually is when the objective spawns, so they approach independently instead
  // of the partner literally retracing the player's exact path.
  type Route = { x: number; z: number }[];
  let objectiveMarker: THREE.Mesh | null = null;
  let playerRoute: Route = [];
  let playerRouteIndex = 0;
  let partnerRoute: Route = [];
  let partnerRouteIndex = 0;

  function computeRoute(fromX: number, fromZ: number, toX: number, toZ: number): Route {
    return [{ x: nearestStreetX(fromX), z: nearestStreetZ(fromZ) }, { x: toX, z: nearestStreetZ(fromZ) }, { x: toX, z: toZ }];
  }

  function spawnObjective(playerX: number, playerZ: number, partnerX: number, partnerZ: number) {
    if (objectiveMarker) {
      scene.remove(objectiveMarker);
      objectiveMarker.geometry.dispose();
      (objectiveMarker.material as THREE.Material).dispose();
    }
    const blocksAway = 2 + Math.floor(Math.random() * 3); // 2-4 blocks out
    const angle = Math.random() * Math.PI * 2;
    const bx = Math.round(playerX / PERIOD_X) + Math.round(Math.cos(angle) * blocksAway);
    const bz = Math.round(playerZ / PERIOD_Z) + Math.round(Math.sin(angle) * blocksAway);
    const tx = bx * PERIOD_X - STREET / 2;
    const tz = bz * PERIOD_Z - STREET / 2;

    playerRoute = computeRoute(playerX, playerZ, tx, tz);
    playerRouteIndex = 0;
    partnerRoute = computeRoute(partnerX, partnerZ, tx, tz);
    partnerRouteIndex = 0;

    const marker = new THREE.Mesh(
      new THREE.ConeGeometry(2.2, 6, 8),
      new THREE.MeshStandardMaterial({ color: 0xffee55, emissive: 0x554400, emissiveIntensity: 0.6 })
    );
    marker.position.set(tx, 14, tz);
    marker.rotation.x = Math.PI;
    scene.add(marker);
    objectiveMarker = marker;
  }

  // --- player: a kinematic capsule + Rapier's own character controller, which handles
  // slope/step/sliding against the trimesh colliders above — much simpler than the voxel
  // game's hand-rolled per-axis AABB collision, since there's no discrete block grid here.
  // A street INTERSECTION, not a point relative to one block — the street gap is always
  // [-STREET/2, STREET/2) around every block boundary regardless of which neighboring blocks
  // happen to be loaded, so this is guaranteed clear of any building no matter what. The old
  // spawnX (mid-block-width) and spawnZ (inside the neighboring block to the south, which
  // RENDER_DISTANCE=1 loads immediately) landed squarely inside a building's own collider.
  const spawnX = -STREET / 2;
  const spawnZ = -STREET / 2;
  const spawnY = 12;
  streamer.update(spawnX, spawnZ); // load the starting blocks before the player's first frame

  const playerBodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawnX, spawnY, spawnZ);
  const playerBody = physics.createRigidBody(playerBodyDesc);
  const playerCollider = physics.createCollider(
    RAPIER.ColliderDesc.capsule(PLAYER_HALF_HEIGHT, PLAYER_RADIUS),
    playerBody
  );

  const characterController = physics.createCharacterController(0.02);
  characterController.setUp({ x: 0, y: 1, z: 0 });
  characterController.setMaxSlopeClimbAngle((55 * Math.PI) / 180);
  characterController.setMinSlopeSlideAngle((35 * Math.PI) / 180);
  characterController.enableAutostep(0.6, 0.2, true);
  characterController.enableSnapToGround(0.5);

  // --- partner: an AI companion that always walks toward the shared objective, on its own
  // route from its own position — same KinematicCharacterController approach as the player,
  // just driven by waypoints instead of input, and never idle-gated (it's always "trying").
  const partnerSpawnX = spawnX + STREET * 0.3;
  const partnerSpawnZ = spawnZ + STREET * 0.3;
  const { group: partnerMesh, legL: partnerLegL, legR: partnerLegR } = buildPartnerMesh();
  partnerMesh.position.set(partnerSpawnX, spawnY, partnerSpawnZ);
  scene.add(partnerMesh);

  const partnerBodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(partnerSpawnX, spawnY, partnerSpawnZ);
  const partnerBody = physics.createRigidBody(partnerBodyDesc);
  const partnerCollider = physics.createCollider(
    RAPIER.ColliderDesc.capsule(PLAYER_HALF_HEIGHT, PLAYER_RADIUS),
    partnerBody
  );
  const partnerController = physics.createCharacterController(0.02);
  partnerController.setUp({ x: 0, y: 1, z: 0 });
  partnerController.setMaxSlopeClimbAngle((55 * Math.PI) / 180);
  partnerController.setMinSlopeSlideAngle((35 * Math.PI) / 180);
  partnerController.enableAutostep(0.6, 0.2, true);
  partnerController.enableSnapToGround(0.5);
  let partnerYaw = 0;
  let partnerVerticalVelocity = 0;

  spawnObjective(spawnX, spawnZ, partnerSpawnX, partnerSpawnZ);

  let verticalVelocity = 0;
  let yaw = 0;
  let pitch = 0;
  let lastInputTime = performance.now();
  const keys = new Set<string>();
  document.addEventListener("keydown", (e) => { keys.add(e.code); lastInputTime = performance.now(); });
  document.addEventListener("keyup", (e) => keys.delete(e.code));

  // Same touch/joystick component the voxel game uses (src/player/TouchControls.ts) — it's
  // already generic (no voxel-game dependency), so this mode gets identical mobile controls
  // for free instead of a second, drifting reimplementation. It only builds its UI at all if
  // TouchControls.detectMobile() finds a coarse/touch pointer, and removes #hint/#crosshair by
  // id on mobile — city.html uses those same ids on purpose so that still works here.
  const touch = new TouchControls();
  if (touch.isMobile) {
    // enter/fire/pickup are voxel-game-only actions (driving, weapons, item pickup) — nothing
    // in this mode uses them, so hide those three buttons rather than ship dead controls.
    for (const cls of ["tc-enter", "tc-fire", "tc-pickup"]) {
      document.querySelector<HTMLElement>(`.${cls}`)?.style.setProperty("display", "none");
    }
  } else {
    renderer.domElement.addEventListener("click", () => renderer.domElement.requestPointerLock());
    document.addEventListener("mousemove", (e) => {
      if (document.pointerLockElement !== renderer.domElement) return;
      const sensitivity = 0.0022;
      yaw -= e.movementX * sensitivity;
      pitch -= e.movementY * sensitivity;
      const limit = Math.PI / 2 - 0.01;
      pitch = Math.max(-limit, Math.min(limit, pitch));
    });
  }

  const TOUCH_LOOK_SENSITIVITY = 0.0035;
  let jumpPressed = false;
  document.addEventListener("keydown", (e) => {
    if (e.code === "Space" && !e.repeat) jumpPressed = true;
  });

  setStatus(`city ready — seed ${seed}, streaming blocks of ${LOTS_X * LOTS_Z} lots as you walk ` +
    `(?seed=N in the URL for a different layout)`);

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  let last = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    if (touch.isMobile && (touch.joystick.x !== 0 || touch.joystick.z !== 0)) lastInputTime = now;

    if (touch.isMobile) {
      const look = touch.consumeLookDelta();
      yaw -= look.x * TOUCH_LOOK_SENSITIVITY;
      pitch -= look.y * TOUCH_LOOK_SENSITIVITY;
      const limit = Math.PI / 2 - 0.01;
      pitch = Math.max(-limit, Math.min(limit, pitch));
    }

    const idle = now - lastInputTime > IDLE_AUTOWALK_MS;
    let moveX = 0;
    let moveZ = 0;
    let speed = WALK_SPEED;

    if (idle) {
      // Turn smoothly toward the current route leg, then walk in the facing direction —
      // same pattern the voxel game's walkKinematic uses for its own auto-walk, just driven
      // by Rapier's character controller instead of voxel-AABB collision underneath.
      const target = playerRoute[playerRouteIndex];
      if (target) {
        const dx = target.x - playerBody.translation().x;
        const dz = target.z - playerBody.translation().z;
        const dist = Math.hypot(dx, dz);
        if (dist < ARRIVE_DIST) {
          playerRouteIndex++;
          if (playerRouteIndex >= playerRoute.length) {
            const p = playerBody.translation();
            const q = partnerBody.translation();
            spawnObjective(p.x, p.z, q.x, q.z);
          }
        } else {
          const desiredYaw = Math.atan2(-dx, -dz);
          let diff = desiredYaw - yaw;
          diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
          const maxTurn = AUTOWALK_TURN_RATE * dt;
          yaw += Math.max(-maxTurn, Math.min(maxTurn, diff));
          speed = AUTOWALK_SPEED;
          moveX = -Math.sin(yaw);
          moveZ = -Math.cos(yaw);
        }
      }
    } else {
      const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      if (keys.has("KeyW")) { moveX += forward.x; moveZ += forward.z; }
      if (keys.has("KeyS")) { moveX -= forward.x; moveZ -= forward.z; }
      if (keys.has("KeyD")) { moveX += right.x; moveZ += right.z; }
      if (keys.has("KeyA")) { moveX -= right.x; moveZ -= right.z; }
      if (touch.isMobile) {
        const { x: jx, z: jz } = touch.joystick;
        moveX += forward.x * jz + right.x * jx;
        moveZ += forward.z * jz + right.z * jx;
      }
      speed = keys.has("ShiftLeft") ? SPRINT_SPEED : WALK_SPEED;
    }
    const len = Math.hypot(moveX, moveZ);
    if (len > 0) {
      moveX = (moveX / len) * speed;
      moveZ = (moveZ / len) * speed;
    }

    const grounded = characterController.computedGrounded();
    if (!idle && (jumpPressed || touch.consumeJumpEdge()) && grounded) verticalVelocity = JUMP_SPEED;
    jumpPressed = false;
    verticalVelocity = Math.max(verticalVelocity + GRAVITY_Y * dt, -50);
    if (grounded && verticalVelocity < 0) verticalVelocity = 0;

    characterController.computeColliderMovement(playerCollider, {
      x: moveX * dt,
      y: verticalVelocity * dt,
      z: moveZ * dt
    });
    const correction = characterController.computedMovement();
    const pos = playerBody.translation();
    const next = { x: pos.x + correction.x, y: pos.y + correction.y, z: pos.z + correction.z };
    playerBody.setNextKinematicTranslation(next);

    // Synchronous, unlike the voxel game's worker-pooled chunk generation — building a
    // block's skyscrapers is real THREE.js geometry construction, not easily off-thread
    // without a bigger refactor. RENDER_DISTANCE=1 keeps a single crossing's load small
    // (a couple of blocks, not the whole city), so it's a minor stutter, not a freeze — worth
    // revisiting if it's noticeable in practice.
    streamer.update(next.x, next.z);

    camera.position.set(next.x, next.y + EYE_HEIGHT, next.z);
    camera.rotation.order = "YXZ";
    camera.rotation.y = yaw;
    camera.rotation.x = pitch;

    // --- partner: always walking toward its own current route leg, same turn-then-walk
    // pattern as the player's idle autowalk above, just never gated by an idle timer.
    {
      let pMoveX = 0;
      let pMoveZ = 0;
      const target = partnerRoute[partnerRouteIndex];
      if (target) {
        const ppos = partnerBody.translation();
        const dx = target.x - ppos.x;
        const dz = target.z - ppos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < ARRIVE_DIST) {
          partnerRouteIndex++; // waits in place once its own route is exhausted, until the next spawnObjective
        } else {
          const desiredYaw = Math.atan2(-dx, -dz);
          let diff = desiredYaw - partnerYaw;
          diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
          const maxTurn = PARTNER_TURN_RATE * dt;
          partnerYaw += Math.max(-maxTurn, Math.min(maxTurn, diff));
          pMoveX = -Math.sin(partnerYaw) * PARTNER_SPEED;
          pMoveZ = -Math.cos(partnerYaw) * PARTNER_SPEED;
        }
      }

      const partnerGrounded = partnerController.computedGrounded();
      partnerVerticalVelocity = Math.max(partnerVerticalVelocity + GRAVITY_Y * dt, -50);
      if (partnerGrounded && partnerVerticalVelocity < 0) partnerVerticalVelocity = 0;

      partnerController.computeColliderMovement(partnerCollider, {
        x: pMoveX * dt,
        y: partnerVerticalVelocity * dt,
        z: pMoveZ * dt
      });
      const pCorrection = partnerController.computedMovement();
      const pPos = partnerBody.translation();
      const pNext = { x: pPos.x + pCorrection.x, y: pPos.y + pCorrection.y, z: pPos.z + pCorrection.z };
      partnerBody.setNextKinematicTranslation(pNext);

      // partnerBody's translation is the capsule's CENTER (Rapier's convention), but the mesh's
      // parts (buildPartnerMesh) are authored with the group's own origin at ground/feet level.
      partnerMesh.position.set(pNext.x, pNext.y - (PLAYER_HALF_HEIGHT + PLAYER_RADIUS), pNext.z);
      partnerMesh.rotation.y = partnerYaw;
      const walking = pMoveX !== 0 || pMoveZ !== 0;
      const swing = walking ? Math.sin(now * 0.008) * 0.5 : 0;
      partnerLegL.rotation.x = swing;
      partnerLegR.rotation.x = -swing;
    }

    if (objectiveMarker) {
      objectiveMarker.position.y = 14 + Math.sin(now * 0.002) * 1.5;
      objectiveMarker.rotation.y = now * 0.0015;
    }

    physics.timestep = dt;
    physics.step();

    renderer.renderAsync(scene, camera);
  });
}

main().catch((err) => {
  setStatus("FAILED: " + (err as Error).message);
  console.error(err);
});
