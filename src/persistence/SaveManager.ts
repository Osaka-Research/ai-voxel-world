const EDITS_KEY = "ai-voxel-world:edits";
const PLAYER_KEY = "ai-voxel-world:player";
const MAX_EDITS = 8000; // was 3000 — bigger builds mean more edits per session; at ~500 bytes/edit average that's ~4MB, still comfortably under the ~5-10MB localStorage quota

export interface SavedEdit {
  name: string;
  arguments: string;
}

export interface SavedPlayer {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

// Persists to localStorage: the world seed is fixed (1337), so replaying every past edit in
// order after a fresh page load reconstructs the same world deterministically — no need to
// serialize actual voxel data.
export function loadEdits(): SavedEdit[] {
  try {
    const raw = localStorage.getItem(EDITS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function appendEdit(edit: SavedEdit) {
  try {
    const edits = loadEdits();
    edits.push(edit);
    if (edits.length > MAX_EDITS) edits.shift();
    localStorage.setItem(EDITS_KEY, JSON.stringify(edits));
  } catch {
    // storage unavailable/full (private mode, quota) — not critical, just skip persisting
  }
}

export function loadPlayer(): SavedPlayer | null {
  try {
    const raw = localStorage.getItem(PLAYER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function savePlayer(pos: SavedPlayer) {
  try {
    localStorage.setItem(PLAYER_KEY, JSON.stringify(pos));
  } catch {
    // ignore
  }
}
