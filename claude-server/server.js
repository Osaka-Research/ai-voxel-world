import { createServer } from "http";

const PORT = process.env.PORT || 8789;
const API_KEY = process.env.ANTHROPIC_API_KEY;
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_TOKENS = 4096;
const MAX_LOG = 300;

if (!API_KEY) {
  console.warn("ANTHROPIC_API_KEY is not set — /v1/chat/completions (the game's own AI director backend) will");
  console.warn("fail until you set it. The /prompt bridge below works either way:");
  console.warn("  ANTHROPIC_API_KEY=sk-ant-... npm start");
}

/**
 * Translates the game's OpenAI-shaped chat history (see src/ai/MiniMaxClient.ts) into
 * Anthropic's Messages API shape: a top-level `system` string plus a `user`/`assistant`-only
 * message list, where a tool call is a `tool_use` content block on an assistant message and its
 * result is a `tool_result` block on the NEXT user message (multiple results for one assistant
 * turn have to land in a single user message, in the same order — hence the merge pass below).
 */
function toAnthropicMessages(openaiMessages) {
  let system = "";
  const messages = [];

  for (const m of openaiMessages) {
    if (m.role === "system") {
      system += (system ? "\n\n" : "") + m.content;
      continue;
    }

    if (m.role === "user") {
      messages.push({ role: "user", content: [{ type: "text", text: m.content }] });
      continue;
    }

    if (m.role === "assistant") {
      const content = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const tc of m.tool_calls ?? []) {
        content.push({ type: "tool_use", id: tc.id, name: tc.function.name, input: JSON.parse(tc.function.arguments || "{}") });
      }
      messages.push({ role: "assistant", content });
      continue;
    }

    if (m.role === "tool") {
      const block = { type: "tool_result", tool_use_id: m.tool_call_id, content: m.content };
      const last = messages[messages.length - 1];
      // Fold consecutive tool results (multiple tool calls from one assistant turn) into the
      // same user message instead of one each — Anthropic rejects a tool_use with no matching
      // tool_result in that same next user turn.
      if (last && last.role === "user" && last.content.every((c) => c.type === "tool_result")) {
        last.content.push(block);
      } else {
        messages.push({ role: "user", content: [block] });
      }
    }
  }

  return { system, messages };
}

function toAnthropicTools(openaiTools) {
  return (openaiTools ?? []).map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters
  }));
}

/** Reverses the translation: Anthropic's content blocks back into one OpenAI-shaped choice. */
function toOpenAIResponse(anthropicBody) {
  let content = "";
  const tool_calls = [];
  for (const block of anthropicBody.content ?? []) {
    if (block.type === "text") content += block.text;
    else if (block.type === "tool_use") {
      tool_calls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input) } });
    }
  }
  return { choices: [{ message: { role: "assistant", content, tool_calls } }] };
}

async function handleChatCompletions(req, res) {
  if (!API_KEY) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "ANTHROPIC_API_KEY not set on the server" }));
    return;
  }
  const body = await readBody(req);
  try {
    const openaiReq = JSON.parse(body);
    const { system, messages } = toAnthropicMessages(openaiReq.messages ?? []);

    const anthropicRes = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": ANTHROPIC_VERSION
      },
      body: JSON.stringify({
        model: openaiReq.model,
        max_tokens: MAX_TOKENS,
        system,
        messages,
        tools: toAnthropicTools(openaiReq.tools)
      })
    });

    const data = await anthropicRes.json();
    if (!anthropicRes.ok) {
      res.writeHead(anthropicRes.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: data }));
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(toOpenAIResponse(data)));
  } catch (err) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(err) }));
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
  });
}

// --- Agent bridge -----------------------------------------------------------------------------
// Lets an external CLI agent (e.g. Claude Code running in this same terminal) drive the live
// game: POST /prompt queues a line of text, the running game's main.ts polls GET /poll every
// couple seconds and feeds anything queued straight into director.sendPrompt(...) — exactly as
// if it had been typed into the in-game AI panel. The game reports back every AIDirector log
// line via POST /log, so GET /log lets the same external agent see what actually happened
// (tool calls run, errors, etc.) instead of firing prompts blind.
const pendingPrompts = [];
const recentLog = [];

// --- Dev requests -------------------------------------------------------------------------
// A second, separate channel from /prompt above: /prompt goes to the in-game AIDirector (world
// edits — spawn_object, build_structure, etc.). /dev-request is for the CODING agent (Claude
// Code, in the terminal this server runs from) — a request to actually change the game's source
// files. The coding agent polls GET /dev-poll on its own schedule and posts progress to
// POST /dev-log, which the game reads back via GET /dev-log to show in its panel.
const pendingDevRequests = [];
const devLog = [];

async function handleDevRequest(req, res) {
  try {
    const { text } = JSON.parse(await readBody(req));
    if (typeof text !== "string" || !text.trim()) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "expected { text: string }" }));
      return;
    }
    pendingDevRequests.push({ text: text.trim(), at: Date.now() });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ queued: true }));
  } catch (err) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(err) }));
  }
}

function handleDevPoll(res) {
  const drained = pendingDevRequests.splice(0, pendingDevRequests.length);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(drained));
}

async function handleDevLogPost(req, res) {
  try {
    const { text } = JSON.parse(await readBody(req));
    if (typeof text === "string") {
      devLog.push({ text, at: Date.now() });
      if (devLog.length > MAX_LOG) devLog.shift();
    }
  } catch {
    // malformed — drop it
  }
  res.writeHead(204);
  res.end();
}

function handleDevLogGet(url, res) {
  const since = Number(url.searchParams.get("since")) || 0;
  const lines = devLog.filter((l) => l.at > since);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(lines));
}

async function handlePrompt(req, res) {
  try {
    const { text } = JSON.parse(await readBody(req));
    if (typeof text !== "string" || !text.trim()) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "expected { text: string }" }));
      return;
    }
    pendingPrompts.push(text.trim());
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ queued: true }));
  } catch (err) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(err) }));
  }
}

function handlePoll(res) {
  const drained = pendingPrompts.splice(0, pendingPrompts.length);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(drained));
}

async function handleLogPost(req, res) {
  try {
    const { text } = JSON.parse(await readBody(req));
    if (typeof text === "string") {
      recentLog.push({ text, at: Date.now() });
      if (recentLog.length > MAX_LOG) recentLog.shift();
    }
  } catch {
    // malformed — drop it, not worth failing the request over
  }
  res.writeHead(204);
  res.end();
}

function handleLogGet(url, res) {
  const since = Number(url.searchParams.get("since")) || 0;
  const lines = recentLog.filter((l) => l.at > since);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(lines));
}

const server = createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "POST" && url.pathname === "/v1/chat/completions") return void handleChatCompletions(req, res);
  if (req.method === "POST" && url.pathname === "/prompt") return void handlePrompt(req, res);
  if (req.method === "GET" && url.pathname === "/poll") return void handlePoll(res);
  if (req.method === "POST" && url.pathname === "/log") return void handleLogPost(req, res);
  if (req.method === "GET" && url.pathname === "/log") return void handleLogGet(url, res);

  if (req.method === "POST" && url.pathname === "/dev-request") return void handleDevRequest(req, res);
  if (req.method === "GET" && url.pathname === "/dev-poll") return void handleDevPoll(res);
  if (req.method === "POST" && url.pathname === "/dev-log") return void handleDevLogPost(req, res);
  if (req.method === "GET" && url.pathname === "/dev-log") return void handleDevLogGet(url, res);

  res.writeHead(404);
  res.end("not found\n");
});

server.listen(PORT, () => {
  console.log(`claude server listening on :${PORT}`);
  console.log(`AI director backend: base URL = http://localhost:${PORT}/v1, model = claude-sonnet-5`);
  console.log(`agent bridge (in-game world edits): curl -X POST localhost:${PORT}/prompt -d '{"text":"build me a castle"}' -H 'content-type: application/json'`);
  console.log(`                                     then:  curl localhost:${PORT}/log`);
  console.log(`dev requests (code changes, for the coding agent): POST /dev-request, GET /dev-poll, POST/GET /dev-log`);
});
