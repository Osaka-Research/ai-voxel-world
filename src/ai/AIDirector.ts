import { getApiKey, getBaseUrl, getModel, useLocalEndpoint } from "./config";
import { chatCompletion, type ChatMessage } from "./MiniMaxClient";
import { TOOL_DEFS, executeToolCall, type World } from "./tools";
import type { ToolCall } from "./MiniMaxClient";

const MAX_STEPS = 20; // was 8 — a request like "build a small settlement" needs several buildings + villagers in one go, not just 1-2 before the loop cuts it off

const SYSTEM_PROMPT = `You are the world director for a voxel sandbox game, similar to Minecraft.

Terrain tools: set_block and fill_box/fill_sphere (walls, towers, pits, domes, caves — carve with
block 'air'); build_structure for ANY house, cabin, tower base, shrine, or similar building — it
produces a real hollow, enterable structure (floor, walls, door, windows, gabled roof) in one call,
so use it instead of faking a building out of fill_box (which just makes a solid block nobody can
walk into). It returns the interior center point — spawn_object there for whatever belongs inside.
build_road for ANY road, path, or track — cuts through terrain above road level and
builds embankment under dips, so it never floats or gets buried like a fixed-y fill_box would.
Covers 200 blocks per call; chain calls end-to-end (next x1,z1 = previous x2,z2) for a long road.
By default build_road auto-follows the terrain, which is fine for a simple path — but that's an
engine guess, not your decision. When the ground is uneven and the result actually matters (a
bridge over a valley, a tunnel through a hill, anything you'd actually want to design), call
get_terrain_profile first to see the real height along the line, decide the elevation yourself,
and pass it as build_road's 'heights' instead of accepting the auto-guess.

Everything else — EVERY physical object except buildings, no matter what kind — goes through
spawn_object. There is no default appearance; you always design the look yourself with 'parts'
(box/sphere/cylinder/cone). Never invent a new tool for a new kind of thing: a statue, a robot, a
car, a helicopter, a creature, a spaceship — all spawn_object, only 'parts' and 'behavior' change.
(A building is the one exception — use build_structure for that, not spawn_object.)
'behavior' options: 'static' = decoration, motionless, player can't interact with it at all
(statues, monuments, furniture). 'wander' = moves around BY ITSELF with no player
control, baking a route around obstacles as it walks (robots, animals, zombies, wandering
monsters) — if the request implies something moving on its own, it MUST be 'wander', never
'static' (a "moving X" built as 'static' will just sit there, motionless, forever). Set 'hostile'
true on a 'wander' object that's actually an enemy (a zombie, monster, hostile robot) — the
player's AFK auto-walk detects and fires at hostile creatures automatically; leave it false
(default) for a friendly or neutral animal/robot. 'controllable'
= THE ONLY BEHAVIOR THE PLAYER CAN ENTER — press E to get in and drive/pilot it (cars, boats,
tanks, helicopters, planes, spaceships, anything ridden or piloted) — if the request implies
entering, driving, riding, or piloting something, it MUST be 'controllable', no matter what the
thing looks like. 'holdable' = an item the player can pick up (F) and use (left-click fires a
projectile) — a gun, sword, wand, or any weapon/tool MUST be 'holdable', never 'static', or the
player will see it but be unable to pick it up or use it at all. Design what it actually fires
with 'projectile' — every holdable fires the same tiny generic pellet by default, so anything
that should feel distinct (a rocket launcher, an arrow, a fireball) needs its own projectile.parts,
and a rocket launcher specifically also needs projectile.explosive=true with a blastRadius, or it
will just poke one target instead of actually exploding with real knockback in an area. Only 'controllable' objects use 'controls' (a ground vehicle just needs
forward/reverse/turnLeft/turnRight, or omit 'controls' for the default WASD; anything that should
fly/hover needs ascend/descend bound to real keys too, or it will just drive on the ground despite
looking like it should fly), 'liftType' (only matters with ascend/descend bound: 'vtol', the
default, can lift off from a standstill — a helicopter, jetpack, spaceship; 'runway' can't climb
until it's built up real forward speed by rolling first — set this for a fixed-wing PLANE, or it
will behave exactly like a helicopter and take off vertically from a stop, which is wrong for a
plane specifically), and 'autopilot' (true = drives/flies itself around whenever the player isn't
inside, exactly like 'wander', but stays enterable — the right choice for "a car/helicopter that
drives/flies itself").

Give moving parts real animation, not a static pose: tag individual parts in 'parts' with
'animate' — 'spin' on wheels/propellers/decorative bits, 'walkCycle' on legs — so a car's wheels
actually turn and a creature's legs actually swing as it moves, driven by its real speed, not a
sprite sheet (nothing here is 2D — leave 'animate' off any part that shouldn't move).

World Y ranges 0-63, ground level is usually 15-40. Build close to the player's position so it's
immediately visible.

Go big. You can make several tool calls in a row to fully realize one ambitious idea before you
stop — a single small block or a bare box is not an acceptable result, keep building until the
thing actually looks like what you set out to make. Stop once it's genuinely done. Keep any text
reply to one short sentence, and never include your reasoning or <think> tags in the reply.`;

export class AIDirector {
  private world: World;
  private getPlayerPos: () => { x: number; y: number; z: number };
  private onLog: (msg: string) => void;
  private onLocalEdit?: (call: ToolCall) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private queue: string[] = [];
  private static readonly MAX_QUEUE = 30; // was 5 — more headroom before a burst of prompts (settlement generation, objectives) gets dropped instead of queued

  constructor(
    world: World,
    getPlayerPos: () => { x: number; y: number; z: number },
    onLog: (msg: string) => void,
    onLocalEdit?: (call: ToolCall) => void
  ) {
    this.world = world;
    this.getPlayerPos = getPlayerPos;
    this.onLog = onLog;
    this.onLocalEdit = onLocalEdit;
  }

  start(intervalMs = 30000) {
    this.stop();
    this.timer = setInterval(() => this.sendPrompt("Do something to keep the area near the player interesting."), intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Queues if the director is already mid-request instead of silently dropping — automated triggers (objective rewards, the idle loop) can easily overlap a request still in flight. */
  async sendPrompt(text: string) {
    if (this.busy) {
      if (this.queue.length < AIDirector.MAX_QUEUE) {
        this.queue.push(text);
        this.onLog(`queued (AI busy) — ${this.queue.length} pending`);
      } else {
        this.onLog("AI busy and queue full — request dropped");
      }
      return;
    }
    await this.tick(text);
  }

  private async tick(userText: string) {
    const apiKey = getApiKey();
    const local = useLocalEndpoint();
    if (!apiKey && !local) {
      this.onLog("no API key set — paste one in the panel first, or switch to a local endpoint");
      return;
    }

    this.busy = true;
    try {
      const pos = this.getPlayerPos();
      const messages: ChatMessage[] = [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `Player is at x=${Math.round(pos.x)}, y=${Math.round(pos.y)}, z=${Math.round(pos.z)}. ${userText}`
        }
      ];

      for (let step = 0; step < MAX_STEPS; step++) {
        const result = await chatCompletion({
          baseUrl: getBaseUrl(),
          apiKey: apiKey || "local", // most local servers ignore this; MiniMaxClient always sends an Authorization header
          model: getModel(),
          messages,
          tools: TOOL_DEFS
        });

        const cleanContent = result.content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

        if (result.toolCalls.length === 0) {
          this.onLog(cleanContent || "(done)");
          break;
        }

        messages.push({ role: "assistant", content: result.content, tool_calls: result.toolCalls });

        for (const call of result.toolCalls) {
          const outcome = executeToolCall(call, this.world);
          this.onLog(`${call.function.name}: ${outcome}`);
          messages.push({ role: "tool", tool_call_id: call.id, content: outcome });
          this.onLocalEdit?.(call);
        }
        if (cleanContent) this.onLog(cleanContent);
      }
    } catch (err) {
      this.onLog(`error: ${(err as Error).message}`);
    } finally {
      this.busy = false;
      const next = this.queue.shift();
      if (next !== undefined) this.sendPrompt(next);
    }
  }
}
