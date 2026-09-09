// "three/webgpu" is the WebGPU-renderer build — it re-exports the same Scene/Mesh/Camera/etc.
// classes as plain "three" (used everywhere else in this codebase) untouched, and its
// WebGPURenderer transparently wraps classic materials via its NodeMaterial adapter, so nothing
// elsewhere needs to change. Only swapped here, in the one file that constructs the renderer.
import * as THREE from "three/webgpu";
import { PhysicsWorld } from "./world/PhysicsWorld";
import { ChunkManager } from "./world/ChunkManager";
import { buildBlockAtlas, buildNightSkyTexture, buildMoonTexture } from "./world/textures";
import { PlayerController } from "./player/PlayerController";
import { CarManager } from "./entities/CarManager";
import { PropManager } from "./entities/PropManager";
import { MobManager } from "./entities/MobManager";
import { FishManager } from "./entities/FishManager";
import { Partner } from "./entities/Partner";
import { ItemManager, type ItemEntry } from "./entities/ItemManager";
import { ProjectileManager, type ProjectileConfig } from "./entities/ProjectileManager";
import { buildPartsGroup, animatePartsGroup, type PartSpec } from "./entities/primitives";
import { AIDirector } from "./ai/AIDirector";
import { mountAIPanel } from "./ai/AIPanel";
import { mountVehicleHud } from "./ui/VehicleHud";
import { mountVehicleTouchControls } from "./ui/VehicleTouchControls";
import { MultiplayerClient } from "./network/MultiplayerClient";
import { mountMultiplayerPanel } from "./ui/MultiplayerPanel";
import { ObjectiveSystem } from "./systems/ObjectiveSystem";
import { mountObjectiveHud } from "./ui/ObjectiveHud";
import { DEFAULT_CONTROLS, resolveAxes } from "./entities/controls";
import { executeToolCall, type World } from "./ai/tools";
import type { ToolCall } from "./ai/MiniMaxClient";
import { loadEdits, appendEdit, loadPlayer, savePlayer } from "./persistence/SaveManager";

const DEFAULT_RELAY_URL = "";
const LOG_SERVER_PORT = 8788;
const AGENT_BRIDGE_PORT = 8789; // see claude-server/ — lets an external CLI agent drive the live game
const AGENT_BRIDGE_URL = `http://${location.hostname}:${AGENT_BRIDGE_PORT}`;

// Best-effort POST to the local log-server (see log-server/) so every AI-generated tool call
// lands in a plain file that can be read directly, for tuning prompts — never breaks anything
// if that server isn't running (e.g. testing without it), errors are just swallowed.
function logGeneratedObjectRemote(name: string, args: string) {
  try {
    fetch(`http://${location.hostname}:${LOG_SERVER_PORT}/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, arguments: args })
    }).catch(() => {});
  } catch {
    // ignore — fire-and-forget
  }
}

// Reports one AIDirector log line to the bridge server so an external CLI agent that queued a
// prompt via POST /prompt can read back what happened via GET /log. Silently no-ops if that
// server isn't running — this is an optional dev tool, not something a normal player needs.
function reportToAgentBridge(text: string) {
  try {
    fetch(`${AGENT_BRIDGE_URL}/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    }).catch(() => {});
  } catch {
    // ignore — fire-and-forget
  }
}

// Polls the bridge server for prompts an external CLI agent queued via POST /prompt and runs
// each one exactly as if typed into the in-game AI panel. Keeps polling even when the server
// isn't reachable — it may simply not be running yet, or get started later mid-session.
function startAgentBridgePolling(director: AIDirector, logToPanel: (msg: string) => void) {
  const POLL_INTERVAL_MS = 1500;
  async function poll() {
    try {
      const res = await fetch(`${AGENT_BRIDGE_URL}/poll`);
      if (res.ok) {
        const prompts: string[] = await res.json();
        for (const text of prompts) {
          logToPanel(`[bridge] ${text}`);
          director.sendPrompt(text);
        }
      }
    } catch {
      // bridge not running — fine, this is optional
    }
    setTimeout(poll, POLL_INTERVAL_MS);
  }
  poll();
}

// Sends one line to the CODING agent (Claude Code, in the terminal claude-server runs from) —
// a request to change the game's actual source files, not a world-edit prompt for the in-game
// AIDirector. That agent polls GET /dev-request on its own schedule; this just queues it.
function sendDevRequest(text: string) {
  try {
    fetch(`${AGENT_BRIDGE_URL}/dev-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    }).catch(() => {});
  } catch {
    // ignore — fire-and-forget
  }
}

// Polls the bridge server for progress the coding agent reported via POST /dev-log while
// working a request queued through sendDevRequest, and echoes it into the AI panel.
function startDevLogPolling(logToPanel: (msg: string) => void) {
  const POLL_INTERVAL_MS = 3000;
  let since = Date.now();
  async function poll() {
    try {
      const res = await fetch(`${AGENT_BRIDGE_URL}/dev-log?since=${since}`);
      if (res.ok) {
        const lines: { text: string; at: number }[] = await res.json();
        for (const line of lines) {
          logToPanel(`[claude code] ${line.text}`);
          since = Math.max(since, line.at);
        }
      }
    } catch {
      // bridge not running — fine, this is optional
    }
    setTimeout(poll, POLL_INTERVAL_MS);
  }
  poll();
}

async function main() {
  const physics = new PhysicsWorld();
  await physics.init();

  // WebGPURenderer auto-detects: uses the WebGPU backend when navigator.gpu is available,
  // otherwise silently falls back to its WebGL2 backend — same API either way.
  const renderer = new THREE.WebGPURenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  document.body.appendChild(renderer.domElement);
  await renderer.init();

  const scene = new THREE.Scene();
  const SKY_COLOR = 0x050a24;
  const UNDERWATER_COLOR = 0x0d3a5c;
  scene.background = new THREE.Color(SKY_COLOR);
  scene.fog = new THREE.Fog(SKY_COLOR, 60, 200);

  const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 500);

  scene.add(new THREE.AmbientLight(0x8fa8ff, 0.28));
  const moonLight = new THREE.DirectionalLight(0xaebfff, 0.55);
  moonLight.position.set(-60, 110, -50);
  scene.add(moonLight);

  // Night skybox — a big BackSide sphere carrying the starfield texture, re-centered on the
  // camera every frame (see the render loop) so the player can never reach its edge.
  const skyGeometry = new THREE.SphereGeometry(400, 32, 16);
  const skyMaterial = new THREE.MeshBasicMaterial({
    map: buildNightSkyTexture(),
    side: THREE.BackSide,
    fog: false,
    depthWrite: false
  });
  const skybox = new THREE.Mesh(skyGeometry, skyMaterial);
  scene.add(skybox);

  // Moon — unlit so it reads as a bright light source rather than another shaded object,
  // held at a fixed direction+distance from the camera like a real celestial body.
  const moonDirection = new THREE.Vector3(-0.45, 0.6, -0.4).normalize();
  const moonDistance = 350;
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(14, 24, 24),
    new THREE.MeshBasicMaterial({ map: buildMoonTexture(), fog: false })
  );
  scene.add(moon);

  const seed = 1337;
  const atlasTexture = buildBlockAtlas();
  const chunks = new ChunkManager(scene, seed, physics, atlasTexture);
  const player = new PlayerController(camera, chunks, renderer.domElement);

  // Real spawn height at (0,0) instead of a hardcoded guess — terrain generation has changed
  // more than once (mountains added real elevation), so a fixed y buries the player in solid
  // ground the moment the actual terrain height there ends up taller than the guess.
  const spawnGroundY = chunks.estimateGroundHeight(0, 0);
  player.position.set(0, spawnGroundY + 2, 0);

  const savedPlayer = loadPlayer();
  // A saved position at/below bedrock means it was recorded before the world had a floor (or
  // from some other fall-through-terrain bug) — restoring it would just drop the player right
  // back into the void, so treat it as corrupt and use the fresh spawn point above instead.
  if (savedPlayer && savedPlayer.y > 0) {
    player.position.set(savedPlayer.x, savedPlayer.y, savedPlayer.z);
    player.setYaw(savedPlayer.yaw);
  } else if (savedPlayer) {
    // logToPanel isn't wired up yet this early in main() — plain console log is enough here.
    console.log("[spawn] saved position was below the world — respawned at the surface instead");
  }
  const cars = new CarManager(scene, physics, chunks);
  const props = new PropManager(scene, physics);
  const mobs = new MobManager(scene, physics, chunks);
  const fish = new FishManager(scene, chunks);
  const items = new ItemManager();
  const projectiles = new ProjectileManager(scene, physics);
  const world: World = { chunks, cars, props, mobs, items };

  const multiplayer = new MultiplayerClient(scene, world);

  let logToPanel: (msg: string) => void = (msg) => console.log("[ai]", msg);
  function onLocalEdit(call: ToolCall) {
    multiplayer.sendEdit(call.function.name, call.function.arguments);
    appendEdit({ name: call.function.name, arguments: call.function.arguments });
    logGeneratedObjectRemote(call.function.name, call.function.arguments);
  }
  const director = new AIDirector(
    world,
    () => player.position,
    (msg) => { logToPanel(msg); reportToAgentBridge(msg); },
    onLocalEdit
  );
  startAgentBridgePolling(director, (msg) => logToPanel(msg));

  // Runs one tool call locally, outside the LLM loop, but through the exact same executeToolCall
  // path an AI-issued call takes — so deterministic/procedural world-gen (the building each
  // objective spawns inside) still persists, replays on reload, and syncs to multiplayer
  // identically to something the AI built, instead of being a special case that only exists once.
  let localCallSeq = 0;
  function runLocalTool(name: string, args: Record<string, unknown>): string {
    const call: ToolCall = { id: `local-${localCallSeq++}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
    const outcome = executeToolCall(call, world);
    onLocalEdit(call);
    return outcome;
  }
  const panel = mountAIPanel(director, sendDevRequest);
  logToPanel = panel.log;
  startDevLogPolling((msg) => logToPanel(msg));
  const vehicleHud = mountVehicleHud();
  const vehicleTouch = mountVehicleTouchControls();
  mountMultiplayerPanel(multiplayer, DEFAULT_RELAY_URL);

  const objectives = new ObjectiveSystem(scene, chunks);
  objectives.onLog = (msg) => logToPanel(msg);
  const objectiveHud = mountObjectiveHud();
  const OBJECTIVE_MIN_DIST = 70;
  const OBJECTIVE_MAX_DIST = 100;

  // AI companion — bakes its own route to the current objective from its own position (not
  // the player's), so it naturally approaches from a different angle/path over time.
  let partner: Partner | null = null;
  let currentObjectiveXZ: { x: number; z: number } | null = null; // survives the startup race below
  let currentObjectiveGroundY: number | null = null; // needed alongside x/z to re-bake the trail if auto-walk ever gets stuck
  function trySpawnPartner() {
    const px = Math.round(player.position.x + 4);
    const pz = Math.round(player.position.z + 4);
    const groundY = chunks.groundHeightAtWorld(px, pz);
    if (groundY === null) {
      setTimeout(trySpawnPartner, 500);
      return;
    }
    partner = new Partner(chunks, scene, px, groundY, pz);
    partner.onLog = (msg) => logToPanel(msg);
    logToPanel("partner joined");
    // The objective's own spawn timer fires at the same ~2500ms mark as this one — whichever
    // wins the race, the other's goTo() call would otherwise be silently skipped by the null
    // check. Catch up here if an objective already exists by the time the partner does.
    if (currentObjectiveXZ) partner.goTo(currentObjectiveXZ.x, currentObjectiveXZ.z);
  }
  setTimeout(trySpawnPartner, 2500);

  /**
   * Builds a house around (x,z) once its footprint's chunks are actually loaded — the target
   * is often near the edge of render distance at objective-spawn time, and build_structure
   * (like fill_box) silently no-ops against an unloaded chunk, so placing it immediately could
   * quietly build nothing. Polls instead of retrying forever blind: this only ever resolves
   * because reaching the objective requires the player to walk within render distance of it
   * anyway, which is exactly when the chunk streams in.
   */
  function buildObjectiveStructure(x: number, z: number, groundY: number, onReady: () => void) {
    const width = 5 + Math.floor(Math.random() * 5); // 5-9
    const depth = 5 + Math.floor(Math.random() * 5);
    const height = 4 + Math.floor(Math.random() * 3); // 4-6
    const originX = x - Math.floor(width / 2);
    const originZ = z - Math.floor(depth / 2);
    let loggedWaiting = false;

    const attempt = () => {
      const corners: [number, number][] = [
        [originX, originZ], [originX + width - 1, originZ],
        [originX, originZ + depth - 1], [originX + width - 1, originZ + depth - 1]
      ];
      const ready = corners.every(([cx, cz]) => chunks.groundHeightAtWorld(cx, cz) !== null);
      if (!ready) {
        if (!loggedWaiting) {
          loggedWaiting = true;
          logToPanel("objective building: waiting for terrain to load nearby before constructing it");
        }
        setTimeout(attempt, 1000);
        return;
      }
      // Door faces back toward wherever the player actually is once it's time to build, so the
      // approach reads as designed rather than random.
      const ddx = player.position.x - x;
      const ddz = player.position.z - z;
      const doorSide = Math.abs(ddx) > Math.abs(ddz) ? (ddx > 0 ? "east" : "west") : (ddz > 0 ? "south" : "north");
      const wallBlock = Math.random() < 0.5 ? "plank" : "brick";
      runLocalTool("build_structure", { x: originX, y: groundY, z: originZ, width, depth, height, wallBlock, roofBlock: "stone", doorSide });
      // Keep this chunk loaded no matter how the player wanders from here — otherwise it can
      // regenerate blank from pure terrain noise before they actually arrive (see pinArea).
      // Padded by 3 to also cover the graded apron build_structure cuts around the footprint.
      chunks.pinArea(originX - 3, originZ - 3, originX + width + 2, originZ + depth + 2);
      logToPanel("objective building constructed");
      onReady();
    };
    attempt();
  }

  function spawnRandomObjective() {
    const angle = Math.random() * Math.PI * 2;
    const dist = OBJECTIVE_MIN_DIST + Math.random() * (OBJECTIVE_MAX_DIST - OBJECTIVE_MIN_DIST);
    const x = Math.round(player.position.x + Math.cos(angle) * dist);
    const z = Math.round(player.position.z + Math.sin(angle) * dist);
    // A far objective's chunk usually isn't loaded yet — fall back to the exact noise-based
    // estimate (terrain has no caves/overhangs, so it matches the real block once streamed in)
    // instead of retry-looping until the player has already wandered close enough.
    const groundY = chunks.groundHeightAtWorld(x, z) ?? chunks.estimateGroundHeight(x, z);
    objectives.spawn(x, groundY, z, player.position);
    logToPanel(`new objective ~${Math.round(dist)}m away, inside a building`);
    currentObjectiveXZ = { x, z };
    currentObjectiveGroundY = groundY;
    partner?.goTo(x, z);

    // Reward waits for the building to actually exist (chunk loaded, see buildObjectiveStructure)
    // before the AI places anything — spawning it now, before terrain streams in, would drop it
    // into an unloaded column with no physics collider yet and it'd just fall through the world.
    buildObjectiveStructure(x, z, groundY, () => {
      // The trail above was baked before the walls existed, so it runs straight through where
      // solid wall now stands instead of through the door — re-bake it now that build_structure
      // has actually carved a real doorway, so auto-walk/the partner route through it instead.
      objectives.spawn(x, groundY, z, player.position);
      partner?.goTo(x, z);

      const rewardPrompt = Math.random() < 0.5
        ? `Spawn one hostile enemy guarding exactly x=${x}, y=${groundY}, z=${z}, inside the building ` +
          `that's already there — spawn_object with behavior='wander' and hostile=true, design a ` +
          `menacing look for it. Fixed target location, not necessarily near the player right now.`
        : `Build one surprising, rewarding thing to find, exactly at x=${x}, y=${groundY}, z=${z}, ` +
          `inside the building that's already there — a fixed target location, not necessarily near ` +
          `the player right now. One focused idea (a creature, a small structure, a holdable item, ` +
          `anything) — don't build several unrelated things.`;
      director.sendPrompt(rewardPrompt);
    });
  }
  objectives.onComplete = () => {
    chunks.unpinAll(); // the finished objective's building no longer needs protecting from unload
    logToPanel("objective complete!");
    setTimeout(spawnRandomObjective, 800);
  };
  setTimeout(spawnRandomObjective, 2500); // let terrain stream in around the player first

  // Ambient generation near the player — the objective's own reward waits on its chunk to load
  // (see buildObjectiveStructure), so without this nothing visibly happens close by in between.
  // Runs independently, through the director's own busy/queue guard, so it never collides with
  // the reward prompt.
  director.start(45000);

  // Give chunk streaming a couple seconds to load terrain around the restored player position
  // before replaying saved edits — terrain edits silently no-op against an unloaded chunk.
  setTimeout(() => {
    const savedEdits = loadEdits();
    for (const edit of savedEdits) executeToolCall({ id: "restore", type: "function", function: edit }, world);
    if (savedEdits.length > 0) logToPanel(`restored ${savedEdits.length} saved edit(s)`);
  }, 2000);

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  let enterPressed = false;
  let pickupPressed = false;
  document.addEventListener("keydown", (e) => {
    if (e.code === "KeyE") enterPressed = true;
    if (e.code === "KeyF") pickupPressed = true;
  });

  // AFK auto-walk: any key/mouse/touch activity resets the idle clock. Typing in the AI panel
  // counts too (it's still a keydown), so it correctly doesn't trigger auto-walk mid-chat.
  const IDLE_AUTOWALK_MS = 5000;
  let lastInputTime = performance.now();
  let wasAutoWalking = false;
  let wasEngaging = false;

  // Stuck detector for auto-walk: the trail is only ever baked once (objective spawn, or once
  // more when its building finishes — see buildObjectiveStructure). Any OTHER wall that shows up
  // after that — an AI-built structure elsewhere, a player edit — has no such rebake trigger, so
  // without this the player would just push uselessly against it forever. If barely any ground
  // is covered over a few seconds while actively auto-walking, re-bake from here instead.
  const STUCK_CHECK_INTERVAL = 3; // seconds
  const STUCK_MIN_PROGRESS = 1.5; // blocks
  let stuckCheckTimer = 0;
  let stuckCheckPos = { x: 0, z: 0 };

  // AFK combat assist: while auto-walking with a weapon in hand, chase and fire at the
  // nearest hostile mob in range instead of continuing toward the objective.
  const FIRE_RANGE = 15;
  const FIRE_COOLDOWN = 0.6;
  let fireCooldownTimer = 0;
  function findNearestHostileMob() {
    let best = null;
    let bestDist = FIRE_RANGE;
    for (const mob of mobs.mobs) {
      if (!mob.hostile) continue;
      const d = Math.hypot(mob.position.x - player.position.x, mob.position.z - player.position.z);
      if (d < bestDist) {
        bestDist = d;
        best = mob;
      }
    }
    return best;
  }

  // Occasional "glance at the partner" while auto-walking — see the glance block in frame().
  const GLANCE_DURATION = 1.8;
  const GLANCE_MIN_GAP = 8;
  const GLANCE_MAX_GAP = 16;
  let glanceTimer = GLANCE_MIN_GAP + Math.random() * (GLANCE_MAX_GAP - GLANCE_MIN_GAP);
  let glanceElapsed = 0;
  let glancing = false;
  function shortestAngleDiff(a: number, b: number): number {
    let diff = b - a;
    diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    return diff;
  }

  const markActivity = () => { lastInputTime = performance.now(); };
  window.addEventListener("keydown", markActivity);
  window.addEventListener("mousedown", markActivity);
  window.addEventListener("mousemove", markActivity);
  window.addEventListener("touchstart", markActivity);
  window.addEventListener("touchmove", markActivity);

  let heldItem: { color: string; parts: PartSpec[]; projectile: ProjectileConfig; viewmodel: THREE.Group } | null = null;
  const heldOffset = new THREE.Vector3(0.35, -0.3, -0.6);

  // Real physics knockback on nearby cars/mobs/props when an explosive projectile detonates.
  projectiles.onExplode = (position, radius) => {
    const applyBlast = (entityPos: THREE.Vector3, knockback: (dx: number, dy: number, dz: number) => void) => {
      const dx = entityPos.x - position.x;
      const dy = entityPos.y - position.y;
      const dz = entityPos.z - position.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > radius || dist < 0.001) return;
      const force = (1 - dist / radius) * 25;
      knockback((dx / dist) * force, (dy / dist) * force + 4, (dz / dist) * force);
    };
    for (const car of cars.cars) applyBlast(car.position, (x, y, z) => car.applyKnockback(x, y, z));
    for (const mob of mobs.mobs) applyBlast(mob.position, (x, y, z) => mob.applyKnockback(x, y, z));
    for (const prop of props.props) applyBlast(prop.position, (x, y, z) => prop.applyKnockback(x, y, z));

    // Carve the terrain out too — an explosion that only pushes entities but leaves every block
    // standing doesn't read as an explosion at all. Routed through runLocalTool (not
    // chunks.fillSphere directly) so the crater persists across reload and syncs to multiplayer
    // exactly like any other terrain edit.
    runLocalTool("fill_sphere", {
      x: Math.round(position.x), y: Math.round(position.y), z: Math.round(position.z),
      radius: Math.min(16, Math.round(radius)),
      block: "air"
    });
  };

  function equipItem(entry: ItemEntry) {
    if (heldItem) {
      // swap: drop whatever's currently held back into the world at the player's feet first.
      // Pushed straight into items.items (not items.register) so it doesn't immediately
      // trigger auto-equip and re-grab itself.
      scene.remove(heldItem.viewmodel);
      const dropPos = player.position;
      const droppedProp = props.spawn(dropPos.x, dropPos.y, dropPos.z, heldItem.parts);
      items.items.push({ prop: droppedProp, parts: heldItem.parts, color: heldItem.color, projectile: heldItem.projectile });
      heldItem = null;
    }
    const viewmodel = buildPartsGroup(entry.parts);
    viewmodel.scale.setScalar(0.5);
    scene.add(viewmodel);
    heldItem = { color: entry.color, parts: entry.parts, projectile: entry.projectile, viewmodel };
    entry.prop.destroy(scene, physics);
    props.remove(entry.prop);
    items.remove(entry);
    logToPanel("equipped item — left-click to use");
  }

  // A holdable item goes straight into the player's hand the moment it's spawned, instead
  // of dropping on the ground somewhere to walk over and press F for — you asked for it, you
  // should just have it.
  items.onSpawned = (entry) => {
    if (!driving) equipItem(entry);
  };

  function fireHeldItem() {
    if (!heldItem) return;
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const origin = camera.position.clone().add(dir.clone().multiplyScalar(0.6));
    projectiles.fire(origin, dir, heldItem.color, heldItem.projectile);
  }

  // Small expanding flash at a punch's impact point — same fade-and-grow idea as an explosion's
  // flash (ProjectileManager), just self-contained since this fires from bare hands, not a
  // projectile hit.
  function spawnPunchFlash(position: THREE.Vector3) {
    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xff8833, transparent: true, opacity: 1 })
    );
    flash.position.copy(position);
    scene.add(flash);
    const start = performance.now();
    const DURATION_MS = 220;
    (function animateFlash() {
      const t = (performance.now() - start) / DURATION_MS;
      if (t >= 1) {
        scene.remove(flash);
        return;
      }
      flash.scale.setScalar(1 + t * 2.5);
      (flash.material as THREE.MeshBasicMaterial).opacity = 1 - t;
      requestAnimationFrame(animateFlash);
    })();
  }

  const PUNCH_REACH = 4.5;
  const PUNCH_STEP = 0.1;

  // No weapon in hand -> bare-handed punch instead: breaks whatever block is directly in front
  // of the player within reach. Walks the look direction in small steps (this world has no
  // raycast-vs-voxel helper yet) until it hits a solid block, then clears it exactly like an
  // AI-issued set_block edit — same persistence/multiplayer-sync path as everything else that
  // changes terrain.
  function punchBreakBlock() {
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const origin = camera.position;
    for (let d = 0; d <= PUNCH_REACH; d += PUNCH_STEP) {
      const p = origin.clone().addScaledVector(dir, d);
      const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z);
      if (chunks.isSolid(bx, by, bz)) {
        runLocalTool("set_block", { x: bx, y: by, z: bz, block: "air" });
        spawnPunchFlash(p);
        return;
      }
    }
  }

  renderer.domElement.addEventListener("click", () => {
    if (document.pointerLockElement !== renderer.domElement) return;
    if (driving) return;
    if (heldItem) fireHeldItem();
    else punchBreakBlock();
  });

  let driving: ReturnType<CarManager["findNearby"]> = null;
  const chaseOffset = new THREE.Vector3();

  function saveCurrentPosition() {
    const pos = driving ? driving.position : player.position;
    const yaw = driving ? driving.yaw : player.getYaw();
    savePlayer({ x: pos.x, y: pos.y, z: pos.z, yaw });
  }
  window.addEventListener("beforeunload", saveCurrentPosition);
  let saveTimer = 0;

  const clock = new THREE.Clock();
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.1);
    const elapsed = clock.getElapsedTime();

    const mobileEnterPressed = player.consumeEnterPress();
    if (enterPressed || mobileEnterPressed) {
      enterPressed = false;
      if (driving) {
        player.position.set(driving.position.x + 1.5, driving.position.y, driving.position.z);
        driving = null;
        vehicleHud.hide();
        vehicleTouch.hide();
      } else {
        driving = cars.findNearby(player.position, 3.5);
        if (driving) {
          vehicleHud.show(driving.controls);
          vehicleTouch.show(driving.controls);
        }
      }
    }

    if (pickupPressed || player.consumePickupPress()) {
      pickupPressed = false;
      if (!driving) {
        const entry = items.findNearby(player.position, 3);
        if (entry) equipItem(entry); // swaps with whatever's already held, if anything
      }
    }

    if (player.consumeFirePress() && !driving) {
      if (heldItem) fireHeldItem();
      else punchBreakBlock();
    }

    const autoWalking = !driving && objectives.hasActive && performance.now() - lastInputTime > IDLE_AUTOWALK_MS;
    if (autoWalking !== wasAutoWalking) {
      logToPanel(autoWalking ? "auto-walking to the objective" : "auto-walk stopped");
      wasAutoWalking = autoWalking;
    }

    const hostileTarget = autoWalking && heldItem ? findNearestHostileMob() : null;
    if (!!hostileTarget !== wasEngaging) {
      wasEngaging = !!hostileTarget;
      if (wasEngaging) logToPanel("hostile detected — engaging");
    }

    if (driving) {
      // Default controls also get the movement joystick; a custom AI-defined scheme uses
      // keyboard OR the matching generated touch buttons (mountVehicleTouchControls).
      const axes = driving.controls === DEFAULT_CONTROLS
        ? { forward: player.inputForward(), turn: player.inputTurn(), vertical: 0 }
        : resolveAxes(driving.controls, (b) => player.isKeyHeld(b.key) || vehicleTouch.isActionHeld(b.action));
      cars.applyDriveInput(dt, driving, axes.forward, axes.turn, axes.vertical);
    } else if (autoWalking) {
      // A hostile in range takes priority over the objective — chase and fire at it instead,
      // resuming the walk once nothing hostile is left nearby.
      const wp = hostileTarget ? { x: hostileTarget.position.x, z: hostileTarget.position.z } : objectives.getNextWaypoint();
      if (wp) player.autoWalk(dt, wp.x, wp.z);
      else player.update(dt);

      // Only checked while genuinely trying to reach the objective (not mid-fight, which
      // legitimately holds position) and only if there's actually a target to re-bake toward.
      if (!hostileTarget && currentObjectiveXZ && currentObjectiveGroundY !== null) {
        stuckCheckTimer += dt;
        if (stuckCheckTimer >= STUCK_CHECK_INTERVAL) {
          const moved = Math.hypot(player.position.x - stuckCheckPos.x, player.position.z - stuckCheckPos.z);
          if (moved < STUCK_MIN_PROGRESS) {
            logToPanel("auto-walk: stuck, re-baking a route around whatever's blocking it");
            objectives.spawn(currentObjectiveXZ.x, currentObjectiveGroundY, currentObjectiveXZ.z, player.position);
            partner?.goTo(currentObjectiveXZ.x, currentObjectiveXZ.z);
          }
          stuckCheckTimer = 0;
          stuckCheckPos = { x: player.position.x, z: player.position.z };
        }
      } else {
        stuckCheckTimer = 0;
      }

      fireCooldownTimer -= dt;
      if (hostileTarget && fireCooldownTimer <= 0) {
        fireHeldItem();
        fireCooldownTimer = FIRE_COOLDOWN;
      }

      // Auto-pick-up any holdable item passed along the way, but only if hands are empty —
      // swapping drops the old item at the player's feet, still within pickup range, so
      // checking every frame during a swap would just ping-pong between the two forever.
      if (!heldItem) {
        const nearbyItem = items.findNearby(player.position, 3);
        if (nearbyItem) equipItem(nearbyItem);
      }

      // Every so often, glance over at the partner mid-walk — smoothly turns the camera
      // toward them and back, purely visual (doesn't touch player.getYaw(), so the actual
      // walking direction never changes). Skipped while fighting so it doesn't look away
      // from a threat.
      if (partner && !hostileTarget) {
        glanceTimer -= dt;
        if (!glancing && glanceTimer <= 0) {
          glancing = true;
          glanceElapsed = 0;
        }
        if (glancing) {
          glanceElapsed += dt;
          const t = Math.min(1, glanceElapsed / GLANCE_DURATION);
          const amount = Math.sin(t * Math.PI); // eases in, peaks mid-glance, eases back out
          const dx = partner.position.x - player.position.x;
          const dz = partner.position.z - player.position.z;
          const glanceYaw = Math.atan2(-dx, -dz);
          const movementYaw = player.getYaw();
          camera.rotation.y = movementYaw + shortestAngleDiff(movementYaw, glanceYaw) * amount;
          if (glanceElapsed >= GLANCE_DURATION) {
            glancing = false;
            glanceTimer = GLANCE_MIN_GAP + Math.random() * (GLANCE_MAX_GAP - GLANCE_MIN_GAP);
          }
        }
      }
    } else {
      player.update(dt);
    }
    cars.updateAutopilots(dt, driving);

    physics.step(dt);
    cars.syncAll(elapsed);
    props.update(elapsed);
    mobs.update(dt, elapsed);
    fish.update(dt, elapsed, player.position);
    partner?.update(dt, elapsed);

    if (driving) {
      chaseOffset.set(Math.sin(driving.yaw) * 6, 3.2, Math.cos(driving.yaw) * 6);
      camera.position.set(driving.position.x + chaseOffset.x, driving.position.y + chaseOffset.y, driving.position.z + chaseOffset.z);
      camera.lookAt(driving.position.x, driving.position.y + 0.8, driving.position.z);
    }

    if (heldItem && !driving) {
      const worldOffset = heldOffset.clone().applyQuaternion(camera.quaternion);
      heldItem.viewmodel.position.copy(camera.position).add(worldOffset);
      heldItem.viewmodel.quaternion.copy(camera.quaternion);
      animatePartsGroup(heldItem.viewmodel, 0, elapsed);
    }
    projectiles.update();

    const objectiveDist = objectives.update(elapsed, player.position);
    objectiveHud.update(objectiveDist);

    const netPos = driving ? driving.position : player.position;
    const netYaw = driving ? driving.yaw : player.getYaw();
    multiplayer.update(dt, netPos, netYaw);

    saveTimer += dt;
    if (saveTimer >= 3) {
      saveTimer = 0;
      saveCurrentPosition();
    }

    // Underwater fog/background swap — short, dark, blue-tinted view while the camera's
    // submerged, back to the normal night sky the instant it isn't.
    const underwater = !driving && player.isHeadUnderwater();
    const fogColor = underwater ? UNDERWATER_COLOR : SKY_COLOR;
    (scene.fog as THREE.Fog).color.setHex(fogColor);
    (scene.fog as THREE.Fog).near = underwater ? 1 : 60;
    (scene.fog as THREE.Fog).far = underwater ? 40 : 200;
    (scene.background as THREE.Color).setHex(fogColor);

    chunks.update(player.position.x, player.position.z);

    skybox.position.copy(camera.position);
    moon.position.copy(camera.position).addScaledVector(moonDirection, moonDistance);
    moon.lookAt(camera.position);

    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

main();
