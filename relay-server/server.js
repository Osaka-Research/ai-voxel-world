import { WebSocketServer } from "ws";
import { createServer } from "http";

const PORT = process.env.PORT || 8787;
const SEED = 1337; // must match the client's hardcoded world seed in src/main.ts
const MAX_EDITS = 3000; // cap replay history so a long session can't grow memory forever

const httpServer = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("ai-voxel-world relay is up\n");
});

const wss = new WebSocketServer({ server: httpServer });

const players = new Map(); // ws -> { id, x, y, z, yaw }
const edits = []; // append-only log of {name, arguments} tool calls, replayed to new joiners
let nextId = 1;

function broadcast(data, exceptWs) {
  const msg = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client !== exceptWs && client.readyState === client.OPEN) client.send(msg);
  }
}

wss.on("connection", (ws) => {
  const id = nextId++;
  const state = { id, x: 0, y: 40, z: 0, yaw: 0 };
  players.set(ws, state);

  ws.send(JSON.stringify({
    type: "welcome",
    id,
    seed: SEED,
    players: [...players.values()].filter((p) => p.id !== id),
    edits
  }));
  broadcast({ type: "playerJoined", id }, ws);

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "move") {
      state.x = msg.x;
      state.y = msg.y;
      state.z = msg.z;
      state.yaw = msg.yaw;
      broadcast({ type: "move", id, x: msg.x, y: msg.y, z: msg.z, yaw: msg.yaw }, ws);
    } else if (msg.type === "edit" && msg.tool) {
      edits.push(msg.tool);
      if (edits.length > MAX_EDITS) edits.shift();
      broadcast({ type: "edit", tool: msg.tool }, ws);
    }
  });

  ws.on("close", () => {
    players.delete(ws);
    broadcast({ type: "playerLeft", id });
  });
});

httpServer.listen(PORT, () => {
  console.log(`relay listening on :${PORT}`);
});
