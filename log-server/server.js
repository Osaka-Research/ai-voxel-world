import { createServer } from "http";
import { appendFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

const PORT = process.env.PORT || 8788;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, "generated-objects.log");

// Tiny local sink for every tool call the AI director executes in the browser (spawn_object,
// build_road, etc.) — the game POSTs each one here so it lands in a plain-text file that can
// be read/grepped directly, instead of only being visible transiently in the browser's AI panel.
const server = createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== "POST" || req.url !== "/log") {
    res.writeHead(404);
    res.end();
    return;
  }

  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    try {
      const entry = JSON.parse(body);
      entry.receivedAt = new Date().toISOString();
      appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
    } catch {
      // malformed entry — drop it, not worth failing the request over
    }
    res.writeHead(204);
    res.end();
  });
});

server.listen(PORT, () => {
  console.log(`object log server listening on :${PORT}, writing to ${LOG_FILE}`);
});
