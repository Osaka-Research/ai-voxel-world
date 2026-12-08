# ai-voxel-world

**A browser 3D voxel sandbox where an LLM director builds terrain, enterable buildings, drivable/flyable vehicles, weapons, and wandering mobs in real time—running on Three.js WebGPU and Rapier3D with local or cloud AI.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![Three.js WebGPU](https://img.shields.io/badge/Three.js-WebGPU%20%2B%20WebGL2-000000?logo=threedotjs&logoColor=white)](package.json)
[![Rapier3D](https://img.shields.io/badge/Physics-Rapier3D-orange)](package.json)
[![Live Demo](https://img.shields.io/badge/Demo-GitHub%20Pages-2ea44f)](https://osaka-research.github.io/ai-voxel-world/)
[![GitHub Stars](https://img.shields.io/github/stars/Osaka-Research/ai-voxel-world?style=social)](https://github.com/Osaka-Research/ai-voxel-world)

```mermaid
flowchart LR
    Player["Player / Terminal CLI<br/>(Browser UI or POST /prompt)"] --> Director["AI Director<br/>(src/ai/AIDirector.ts)"]
    Director -->|"OpenAI-compatible /v1/chat/completions"| LLM["Cloud (MiniMax) or Local<br/>(claude-server / Ollama / LM Studio)"]
    LLM -->|"7 World Tools"| Exec["Tool Executor<br/>(src/ai/tools.ts)"]
    Exec --> Terrain["Chunk Terrain & Structures<br/>(ChunkManager + Web Worker)"]
    Exec --> Entities["Vehicles, Mobs, Weapons & Props<br/>(Rapier3D Physics + Primitives)"]
    Exec --> Sync["localStorage Replay +<br/>WebSocket Relay (:8787)"]
```

[Live Demo](https://osaka-research.github.io/ai-voxel-world/) · [WebGPU City Mode](https://osaka-research.github.io/ai-voxel-world/city.html) · [Quick Start](#quick-start) · [Features](#features) · [How It Works](#how-it-works) · [Configuration](#configuration)

---

## Why This Exists

Most AI 3D demos generate static meshes you can only orbit around. `ai-voxel-world` connects an OpenAI-compatible tool-calling loop directly to a playable voxel engine, letting natural-language prompts construct interactive world systems on the fly.

| Capability | Static AI 3D Demos | Traditional Voxel Sandboxes | `ai-voxel-world` |
| --- | --- | --- | --- |
| **Output Type** | Non-interactive static mesh | Pre-coded blocks & entities | Live blocks, hollow buildings, vehicles, weapons & mobs |
| **Vehicle & Flight Physics** | None | Mod-dependent | AI-defined `controls`, `vtol` hover, or `runway` takeoff |
| **Weapon & Explosion Loop** | None | Hardcoded items | Custom projectile shapes, physics knockback & terrain craters |
| **AI Backend** | Locked to one cloud API | None | Cloud (MiniMax) or local (`claude-server`, Ollama, LM Studio) |
| **Runtime** | Heavy server or native binary | Native client | Pure browser client (`WebGPURenderer` with WebGL2 fallback) |

---

## Features

- **7-Tool Live World Director**: Prompt the in-game AI panel (or toggle the 30s auto-director) to run `set_block`, `fill_box`, `fill_sphere`, `build_road`, `build_structure`, `get_terrain_profile`, and `spawn_object` with up to 20 multi-step tool calls per request.
- **Interactive Primitive Builder (`spawn_object`)**: Composes `box`, `sphere`, `cylinder`, and `cone` parts with procedural `spin` (wheels/rotors) and `walkCycle` (legs) animations across four behaviors:
  - `static` — statues, furniture, monuments.
  - `wander` — A*-pathfinding creatures/robots (optional `hostile: true` flag).
  - `controllable` — enterable vehicles (`E`) with custom keybindings, optional `autopilot`, and `vtol` or `runway` flight physics.
  - `holdable` — equippable items (`F`) that fire custom projectiles (`Left Click`), including explosive rounds that carve `fill_sphere` craters and apply radial Rapier3D knockback.
- **4-Biome Procedural Terrain & Web Worker Meshing**: Streams `16×128×16` chunks (`RENDER_DISTANCE = 6`) with `plains`, `forest`, `desert`, and `tundra` biomes, water at `y = 20`, rock at `y = 80`, and snow caps above `y = 92`, meshed off the main thread in `src/world/chunkWorker.ts`.
- **Autonomous Companion, Objectives & AFK Auto-Walk**: Spawns distant objective buildings (`70–100m` away) with A* breadcrumb trails, an independent AI `Partner` companion, and an idle auto-walk mode (activates after `5s` of no input) that navigates terrain, picks up items, and fires at hostile mobs within `15` blocks.
- **Optional Local Dev & Multiplayer Stack**: Includes a zero-dependency Anthropic-to-OpenAI proxy + CLI prompt bridge (`claude-server/` on `:8789`), a WebSocket multiplayer relay (`relay-server/` on `:8787`), and a JSONL tool-call logger (`log-server/` on `:8788`).
- **Parallel WebGPU/TSL City Mode**: Dedicated `city.html` entry point built on `three/webgpu` procedural city/terrain/forest generators paired with Rapier3D trimesh colliders and the same `5s` idle auto-walk companion loop.

---

## Quick Start

### 1. Clone and install

```bash
git clone https://github.com/Osaka-Research/ai-voxel-world.git
cd ai-voxel-world
npm install
```

### 2. Start the Vite dev server

```bash
npm run dev
```

Open the local URL printed by Vite (default `http://localhost:5173/ai-voxel-world/`). Add `city.html` for the WebGPU procedural city mode.

### 3. Connect an AI backend (optional—world exploration works offline)

Click the **AI** button in the top-right corner of the game:

- **Cloud (default)**: Keep `Use local AI endpoint` unchecked, paste a MiniMax API key (`https://api.minimax.io`, model `MiniMax-M2`), and click **Save**.
- **Local Anthropic Proxy (`claude-server/`)**: Check `Use local AI endpoint` (defaults to `http://localhost:8789/v1`, model `claude-sonnet-5`) and run:
  ```bash
  cd claude-server
  ANTHROPIC_API_KEY=sk-ant-... npm start
  ```
- **Local Ollama / LM Studio / llama.cpp**: Check `Use local AI endpoint` and set **Base URL** and **Model** to match your local OpenAI-compatible server.

Verify a production build anytime with:

```bash
npm run build
```

---

## Controls

| Input | Action |
| --- | --- |
| `Click canvas` | Lock mouse pointer |
| `W A S D` / `Space` / `Shift` | Move / Jump (double jump) & swim up / Sprint |
| `Left Click` | Break block (within `4.5` blocks) or fire equipped weapon |
| `E` | Enter or exit nearby `controllable` vehicle (within `3.5` blocks) |
| `F` | Pick up / swap nearby `holdable` item (within `3` blocks) |
| Touch screen (mobile) | Auto-enables virtual joystick, look drag, Jump, Enter, Fire & Pickup buttons |

---

## How It Works

1. **Deterministic Seed & Edits Replay**: The world generates from a fixed seed (`1337`). Local player coordinates and up to `8,000` executed tool calls are saved to `localStorage` and replayed on reload.
2. **Terrain & Physics Coupling**: `ChunkManager` builds voxel chunk meshes in `chunkWorker.ts` and registers fixed Rapier3D trimesh colliders in `PhysicsWorld.ts`, while `KinematicEntity` handles voxel-AABB player, partner, and mob movement.
3. **Multiplayer Sync**: Connecting via the top-right 👥 panel to `relay-server/` (`ws://localhost:8787` or a hosted `wss://` relay) broadcasts player positions and replays up to `3,000` shared tool-call edits to joining peers.

### Key Files

| Path | Purpose |
| --- | --- |
| [src/main.ts](src/main.ts) | Main voxel game loop, renderer init, AFK auto-walk, combat & persistence wiring |
| [src/ai/AIDirector.ts](src/ai/AIDirector.ts) | Multi-step LLM tool-calling loop, prompt queue (`MAX_QUEUE = 30`), and auto-director timer |
| [src/ai/tools.ts](src/ai/tools.ts) | Tool JSON schemas and `executeToolCall` dispatcher for terrain and `spawn_object` |
| [src/world/ChunkManager.ts](src/world/ChunkManager.ts) | Chunk streaming, road grading (`build_road`), hollow buildings (`build_structure`) |
| [src/world/terrain.ts](src/world/terrain.ts) | Multi-octave noise terrain, ridged mountains, biome selection, and tree placement |
| [src/city/main.ts](src/city/main.ts) | Standalone WebGPU/TSL procedural city + Rapier3D trimesh demo (`city.html`) |
| [claude-server/server.js](claude-server/server.js) | Local OpenAI-to-Anthropic proxy, CLI `/prompt` bridge, and `/dev-request` queue |
| [relay-server/server.js](relay-server/server.js) | WebSocket multiplayer state and edit-history relay |
| [log-server/server.js](log-server/server.js) | Local JSONL sink logging AI tool calls to `log-server/generated-objects.log` |

---

## Configuration

### Companion Servers & Environment Variables

| Component | Command | Env Vars | Default Port | Notes |
| --- | --- | --- | --- | --- |
| **Vite App** | `npm run dev` / `npm run build` | — | `5173` | Base path `/ai-voxel-world/` configured in `vite.config.ts` |
| **Claude Proxy & Bridge** | `cd claude-server && npm start` | `ANTHROPIC_API_KEY`, `PORT` | `8789` | Exposes `/v1/chat/completions`, `/prompt`, `/poll`, `/log`, `/dev-request` |
| **Multiplayer Relay** | `cd relay-server && npm install && npm start` | `PORT` | `8787` | WebSocket relay with `SEED = 1337` and `MAX_EDITS = 3000` |
| **Object Logger** | `cd log-server && node server.js` | `PORT` | `8788` | Appends `POST /log` tool payloads to `log-server/generated-objects.log` |

### CLI Agent Bridge (`claude-server`)

When `claude-server` is running, external scripts or terminal agents can drive the live browser session without touching the UI:

```bash
# Queue an in-game prompt (polled every 1.5s by src/main.ts)
curl -X POST http://localhost:8789/prompt \
  -H 'content-type: application/json' \
  -d '{"text":"build a stone bridge across the valley and spawn a helicopter"}'

# Read AI Director execution logs
curl http://localhost:8789/log
```

---

## Contributing

Issues and pull requests are welcome. Run `npm run build` before opening a PR to verify TypeScript compilation (`tsc -b`) and the multi-page Vite bundle (`index.html` + `city.html`).

If this project was useful or fun to explore, consider starring the repository so others can find it.
