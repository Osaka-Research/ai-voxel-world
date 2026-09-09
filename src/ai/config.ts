const KEY_STORAGE = "ai-voxel-world:minimax-key";
const BASE_URL_STORAGE = "ai-voxel-world:base-url";
const MODEL_STORAGE = "ai-voxel-world:model";
const LOCAL_FLAG_STORAGE = "ai-voxel-world:use-local";

export const CLOUD_BASE_URL = "https://api.minimax.io";
export const CLOUD_MODEL = "MiniMax-M2";

// claude-server/ is a tiny local OpenAI-compatible proxy in front of Anthropic's Claude API —
// `npm start` in that folder (with ANTHROPIC_API_KEY set) serves exactly this. Any other local
// OpenAI-compatible server (Ollama, LM Studio, llama.cpp) works too, just point the base URL
// field at it and put its model name in the model field instead.
export const LOCAL_BASE_URL = "http://localhost:8789/v1";
export const LOCAL_MODEL = "claude-sonnet-5";

export function getApiKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function setApiKey(key: string) {
  try {
    localStorage.setItem(KEY_STORAGE, key);
  } catch {
    // storage unavailable (private mode etc) — key just won't survive reload
  }
}

/** Whether the player has switched the AI panel to "local endpoint" mode — persists as their default from here on. */
export function useLocalEndpoint(): boolean {
  try {
    return localStorage.getItem(LOCAL_FLAG_STORAGE) === "1";
  } catch {
    return false;
  }
}

export function getBaseUrl(): string {
  try {
    const stored = localStorage.getItem(BASE_URL_STORAGE);
    if (stored) return stored;
  } catch {
    // fall through to the mode default
  }
  return useLocalEndpoint() ? LOCAL_BASE_URL : CLOUD_BASE_URL;
}

export function getModel(): string {
  try {
    const stored = localStorage.getItem(MODEL_STORAGE);
    if (stored) return stored;
  } catch {
    // fall through to the mode default
  }
  return useLocalEndpoint() ? LOCAL_MODEL : CLOUD_MODEL;
}

function setBaseUrl(url: string) {
  try {
    localStorage.setItem(BASE_URL_STORAGE, url);
  } catch {
    // ignore
  }
}

function setModel(model: string) {
  try {
    localStorage.setItem(MODEL_STORAGE, model);
  } catch {
    // ignore
  }
}

/**
 * Switches endpoint mode and snaps base URL + model back to that mode's defaults — called when
 * the panel's "use local endpoint" checkbox is toggled. Free-text edits after that (e.g. a
 * different port, a different pulled model) are saved separately via setBaseUrl/setModel below.
 */
export function applyEndpointMode(local: boolean) {
  try {
    localStorage.setItem(LOCAL_FLAG_STORAGE, local ? "1" : "0");
  } catch {
    // ignore
  }
  setBaseUrl(local ? LOCAL_BASE_URL : CLOUD_BASE_URL);
  setModel(local ? LOCAL_MODEL : CLOUD_MODEL);
}

export { setBaseUrl, setModel };
