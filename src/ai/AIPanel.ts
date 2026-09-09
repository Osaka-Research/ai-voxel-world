import { applyEndpointMode, getApiKey, setApiKey, getBaseUrl, setBaseUrl, getModel, setModel, useLocalEndpoint } from "./config";
import { AIDirector } from "./AIDirector";

export function mountAIPanel(director: AIDirector, onDevRequest: (text: string) => void) {
  const style = document.createElement("style");
  style.textContent = `
    #ai-toggle { position: fixed; top: 12px; right: 12px; z-index: 30; width: 40px; height: 40px;
      border-radius: 50%; background: rgba(20,20,30,0.75); border: 1px solid rgba(255,255,255,0.3);
      color: #fff; font: 18px sans-serif; display: flex; align-items: center; justify-content: center;
      cursor: pointer; user-select: none; }
    #ai-panel { position: fixed; top: 60px; right: 12px; z-index: 30; width: 280px;
      background: rgba(15,15,25,0.9); border: 1px solid rgba(255,255,255,0.25); border-radius: 8px;
      padding: 12px; color: #fff; font: 12px sans-serif; display: none; }
    #ai-panel label { display: block; margin: 8px 0 3px; opacity: 0.85; }
    #ai-panel input[type=password], #ai-panel input[type=text] {
      width: 100%; box-sizing: border-box; padding: 5px; border-radius: 4px; border: 1px solid #555;
      background: #1c1c28; color: #fff; }
    #ai-panel button { margin-top: 6px; padding: 5px 10px; border-radius: 4px; border: none;
      background: #4a6cf7; color: #fff; cursor: pointer; font-size: 12px; }
    #ai-panel .row { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
    #ai-log { margin-top: 8px; max-height: 140px; overflow-y: auto; background: #0d0d15;
      border-radius: 4px; padding: 6px; font: 11px monospace; line-height: 1.4; }
  `;
  document.head.appendChild(style);

  const toggle = document.createElement("div");
  toggle.id = "ai-toggle";
  toggle.textContent = "AI";
  document.body.appendChild(toggle);

  const panel = document.createElement("div");
  panel.id = "ai-panel";
  panel.innerHTML = `
    <div class="row">
      <input type="checkbox" id="ai-local" />
      <label style="margin:0">Use local AI endpoint</label>
    </div>
    <label>Base URL</label>
    <input type="text" id="ai-baseurl" placeholder="https://api.minimax.io" />
    <label>Model</label>
    <input type="text" id="ai-model" placeholder="MiniMax-M2" />
    <label id="ai-key-label">API key</label>
    <input type="password" id="ai-key" placeholder="paste your key" />
    <button id="ai-save">Save</button>
    <div class="row">
      <input type="checkbox" id="ai-auto" />
      <label style="margin:0">Auto director (every 30s)</label>
    </div>
    <label>Tell it what to do</label>
    <div class="row">
      <input type="text" id="ai-prompt" placeholder="e.g. build me a tower" />
      <button id="ai-send">Go</button>
    </div>
    <label style="margin-top:10px">Ask Claude Code to change the game itself (needs claude-server running)</label>
    <div class="row">
      <input type="text" id="dev-prompt" placeholder="e.g. add a jump boost item" />
      <button id="dev-send">Send</button>
    </div>
    <div id="ai-log"></div>
  `;
  document.body.appendChild(panel);

  toggle.addEventListener("click", () => {
    panel.style.display = panel.style.display === "block" ? "none" : "block";
  });

  const localCheckbox = panel.querySelector<HTMLInputElement>("#ai-local")!;
  const baseUrlInput = panel.querySelector<HTMLInputElement>("#ai-baseurl")!;
  const modelInput = panel.querySelector<HTMLInputElement>("#ai-model")!;
  const keyLabel = panel.querySelector<HTMLLabelElement>("#ai-key-label")!;
  const keyInput = panel.querySelector<HTMLInputElement>("#ai-key")!;

  function refreshEndpointFields() {
    const local = useLocalEndpoint();
    localCheckbox.checked = local;
    baseUrlInput.value = getBaseUrl();
    modelInput.value = getModel();
    keyLabel.textContent = local ? "API key (usually not needed for local)" : "API key";
  }
  refreshEndpointFields();
  keyInput.value = getApiKey();

  localCheckbox.addEventListener("change", () => {
    applyEndpointMode(localCheckbox.checked);
    refreshEndpointFields();
    log(localCheckbox.checked ? "switched to local AI endpoint" : "switched to cloud (MiniMax) endpoint");
  });

  panel.querySelector("#ai-save")!.addEventListener("click", () => {
    setApiKey(keyInput.value.trim());
    setBaseUrl(baseUrlInput.value.trim());
    setModel(modelInput.value.trim());
    log("settings saved (kept in this browser only)");
  });

  panel.querySelector<HTMLInputElement>("#ai-auto")!.addEventListener("change", (e) => {
    if ((e.target as HTMLInputElement).checked) {
      director.start(30000);
      log("auto director on");
    } else {
      director.stop();
      log("auto director off");
    }
  });

  const promptInput = panel.querySelector<HTMLInputElement>("#ai-prompt")!;
  const send = () => {
    const text = promptInput.value.trim();
    if (!text) return;
    log(`> ${text}`);
    director.sendPrompt(text);
    promptInput.value = "";
  };
  panel.querySelector("#ai-send")!.addEventListener("click", send);
  promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") send();
  });

  const devInput = panel.querySelector<HTMLInputElement>("#dev-prompt")!;
  const sendDev = () => {
    const text = devInput.value.trim();
    if (!text) return;
    log(`[you -> claude code] ${text}`);
    onDevRequest(text);
    devInput.value = "";
  };
  panel.querySelector("#dev-send")!.addEventListener("click", sendDev);
  devInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendDev();
  });

  const logEl = panel.querySelector<HTMLDivElement>("#ai-log")!;
  function log(msg: string) {
    const line = document.createElement("div");
    line.textContent = msg;
    logEl.appendChild(line);
    while (logEl.childElementCount > 50) logEl.removeChild(logEl.firstChild!);
    logEl.scrollTop = logEl.scrollHeight;
  }

  return { log };
}
