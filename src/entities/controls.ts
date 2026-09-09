// The AI picks which key does what and how to label it, but only from this fixed action
// vocabulary — keeps it safe/predictable (no raw code) while still letting a helicopter
// have real ascend/descend instead of being forced into car-only WASD driving.
export type ControlAction = "forward" | "reverse" | "turnLeft" | "turnRight" | "ascend" | "descend";

export interface ControlBinding {
  key: string; // KeyboardEvent.code, e.g. "KeyW", "Space", "ShiftLeft"
  action: ControlAction;
  label: string; // shown in the on-screen control hint, e.g. "Ascend"
}

// Only meaningful for a vehicle with ascend/descend bound. "vtol" can lift off from a
// standstill (helicopter, jetpack, spaceship). "runway" (a fixed-wing plane) can't climb
// until it's built up forward speed — otherwise every flying vehicle behaves like a helicopter.
export type LiftType = "vtol" | "runway";

export const DEFAULT_CONTROLS: ControlBinding[] = [
  { key: "KeyW", action: "forward", label: "Forward" },
  { key: "KeyS", action: "reverse", label: "Reverse" },
  { key: "KeyA", action: "turnLeft", label: "Turn left" },
  { key: "KeyD", action: "turnRight", label: "Turn right" }
];

export function resolveAxes(
  controls: ControlBinding[],
  isHeld: (binding: ControlBinding) => boolean
): { forward: number; turn: number; vertical: number } {
  let forward = 0, turn = 0, vertical = 0;
  for (const c of controls) {
    if (!isHeld(c)) continue;
    switch (c.action) {
      case "forward": forward += 1; break;
      case "reverse": forward -= 1; break;
      case "turnRight": turn += 1; break;
      case "turnLeft": turn -= 1; break;
      case "ascend": vertical += 1; break;
      case "descend": vertical -= 1; break;
    }
  }
  return {
    forward: Math.max(-1, Math.min(1, forward)),
    turn: Math.max(-1, Math.min(1, turn)),
    vertical: Math.max(-1, Math.min(1, vertical))
  };
}
