import type { MultiplayerClient } from "../network/MultiplayerClient";

export function mountMultiplayerPanel(client: MultiplayerClient, defaultUrl: string) {
  const style = document.createElement("style");
  style.textContent = `
    #mp-toggle { position: fixed; top: 12px; right: 60px; z-index: 30; width: 40px; height: 40px;
      border-radius: 50%; background: rgba(20,20,30,0.75); border: 1px solid rgba(255,255,255,0.3);
      color: #fff; font: 16px sans-serif; display: flex; align-items: center; justify-content: center;
      cursor: pointer; user-select: none; }
    #mp-panel { position: fixed; top: 60px; right: 60px; z-index: 30; width: 260px;
      background: rgba(15,15,25,0.9); border: 1px solid rgba(255,255,255,0.25); border-radius: 8px;
      padding: 12px; color: #fff; font: 12px sans-serif; display: none; }
    #mp-panel label { display: block; margin: 8px 0 3px; opacity: 0.85; }
    #mp-panel input[type=text] { width: 100%; box-sizing: border-box; padding: 5px; border-radius: 4px;
      border: 1px solid #555; background: #1c1c28; color: #fff; }
    #mp-panel button { margin-top: 6px; padding: 5px 10px; border-radius: 4px; border: none;
      background: #4a6cf7; color: #fff; cursor: pointer; font-size: 12px; }
    #mp-log { margin-top: 8px; max-height: 120px; overflow-y: auto; background: #0d0d15;
      border-radius: 4px; padding: 6px; font: 11px monospace; line-height: 1.4; }
  `;
  document.head.appendChild(style);

  const toggle = document.createElement("div");
  toggle.id = "mp-toggle";
  toggle.textContent = "\u{1F465}"; // people emoji
  document.body.appendChild(toggle);

  const panel = document.createElement("div");
  panel.id = "mp-panel";
  panel.innerHTML = `
    <label>Relay server URL</label>
    <input type="text" id="mp-url" value="${defaultUrl}" placeholder="wss://your-relay-url" />
    <button id="mp-connect">Connect</button>
    <button id="mp-disconnect">Disconnect</button>
    <div id="mp-log"></div>
  `;
  document.body.appendChild(panel);

  toggle.addEventListener("click", () => {
    panel.style.display = panel.style.display === "block" ? "none" : "block";
  });

  const logEl = panel.querySelector<HTMLDivElement>("#mp-log")!;
  function log(msg: string) {
    const line = document.createElement("div");
    line.textContent = msg;
    logEl.appendChild(line);
    while (logEl.childElementCount > 30) logEl.removeChild(logEl.firstChild!);
    logEl.scrollTop = logEl.scrollHeight;
  }
  client.onStatusChanged = log;

  const urlInput = panel.querySelector<HTMLInputElement>("#mp-url")!;
  panel.querySelector("#mp-connect")!.addEventListener("click", () => {
    client.connect(urlInput.value.trim());
  });
  panel.querySelector("#mp-disconnect")!.addEventListener("click", () => {
    client.disconnect();
    log("disconnected");
  });
}
