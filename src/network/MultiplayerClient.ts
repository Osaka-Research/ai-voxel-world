import * as THREE from "three";
import { buildPartsGroup } from "../entities/primitives";
import { executeToolCall, type World } from "../ai/tools";

interface RemoteAvatar {
  mesh: THREE.Group;
  targetX: number;
  targetY: number;
  targetZ: number;
  targetYaw: number;
}

const LERP_RATE = 10;
const MOVE_SEND_INTERVAL = 0.1; // 10Hz

/**
 * Relays player positions and world-edit tool calls through a small WebSocket server (see
 * relay-server/) so multiple browsers share the same world. Honest limitation: only the
 * STRUCTURAL edits (terrain changes, spawned objects' initial placement) are synced — each
 * client still runs its own local physics/AI-wander simulation, so autonomous creatures,
 * autopilot vehicles, and anyone's driving will drift apart between clients over time. True
 * lockstep physics sync would need an authoritative simulation somewhere; out of scope here.
 */
export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private scene: THREE.Scene;
  private world: World;
  private avatars = new Map<number, RemoteAvatar>();
  private moveAccumulator = 0;

  localId: number | null = null;
  connected = false;
  onStatusChanged: (msg: string) => void = () => {};

  constructor(scene: THREE.Scene, world: World) {
    this.scene = scene;
    this.world = world;
  }

  connect(url: string) {
    this.disconnect();
    try {
      this.ws = new WebSocket(url);
    } catch (err) {
      this.onStatusChanged(`connect failed: ${(err as Error).message}`);
      return;
    }

    this.ws.onopen = () => {
      this.connected = true;
      this.onStatusChanged("connected, joining...");
    };
    this.ws.onclose = () => {
      this.connected = false;
      this.onStatusChanged("disconnected");
    };
    this.ws.onerror = () => {
      this.onStatusChanged("connection error (check the server URL / that it's still running)");
    };
    this.ws.onmessage = (ev) => this.handleMessage(ev.data);
  }

  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    for (const a of this.avatars.values()) this.scene.remove(a.mesh);
    this.avatars.clear();
    this.connected = false;
    this.localId = null;
  }

  private handleMessage(raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.type) {
      case "welcome":
        this.localId = msg.id;
        this.onStatusChanged(`joined as player ${msg.id} — ${msg.players.length} other player(s) online`);
        for (const p of msg.players) this.addAvatar(p.id, p.x, p.y, p.z, p.yaw);
        for (const tool of msg.edits) this.applyRemoteEdit(tool);
        break;
      case "playerJoined":
        this.onStatusChanged(`player ${msg.id} joined`);
        this.addAvatar(msg.id, 0, 40, 0, 0);
        break;
      case "playerLeft":
        this.onStatusChanged(`player ${msg.id} left`);
        this.removeAvatar(msg.id);
        break;
      case "move": {
        const a = this.avatars.get(msg.id);
        if (a) {
          a.targetX = msg.x;
          a.targetY = msg.y;
          a.targetZ = msg.z;
          a.targetYaw = msg.yaw;
        } else {
          this.addAvatar(msg.id, msg.x, msg.y, msg.z, msg.yaw);
        }
        break;
      }
      case "edit":
        this.applyRemoteEdit(msg.tool);
        break;
    }
  }

  private applyRemoteEdit(tool: { name: string; arguments: string }) {
    executeToolCall({ id: "remote", type: "function", function: tool }, this.world);
  }

  private addAvatar(id: number, x: number, y: number, z: number, yaw: number) {
    if (this.avatars.has(id)) return;
    const mesh = buildPartsGroup([
      { shape: "box", size: [0.7, 1.2, 0.4], offset: [0, 0.9, 0], color: "#4da6ff" },
      { shape: "sphere", size: [0.5, 0.5, 0.5], offset: [0, 1.75, 0], color: "#ffd8a8" }
    ]);
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    this.avatars.set(id, { mesh, targetX: x, targetY: y, targetZ: z, targetYaw: yaw });
  }

  private removeAvatar(id: number) {
    const a = this.avatars.get(id);
    if (a) {
      this.scene.remove(a.mesh);
      this.avatars.delete(id);
    }
  }

  /** Call every frame: smooths remote avatars toward their latest reported transform and throttles outgoing position updates. */
  update(dt: number, localPos: { x: number; y: number; z: number }, localYaw: number) {
    const t = Math.min(1, dt * LERP_RATE);
    for (const a of this.avatars.values()) {
      a.mesh.position.lerp(new THREE.Vector3(a.targetX, a.targetY, a.targetZ), t);
      a.mesh.rotation.y += (a.targetYaw - a.mesh.rotation.y) * t;
    }

    if (!this.connected) return;
    this.moveAccumulator += dt;
    if (this.moveAccumulator >= MOVE_SEND_INTERVAL) {
      this.moveAccumulator = 0;
      this.send({ type: "move", x: localPos.x, y: localPos.y, z: localPos.z, yaw: localYaw });
    }
  }

  /** Call right after a local tool call (AI-triggered world edit) executes, so other players see it too. */
  sendEdit(name: string, args: string) {
    this.send({ type: "edit", tool: { name, arguments: args } });
  }

  private send(data: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data));
  }
}
