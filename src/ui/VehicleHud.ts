import type { ControlBinding } from "../entities/controls";

// KeyboardEvent.code isn't what a human wants to read — trims the common prefixes.
function keyLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code === "ShiftLeft" || code === "ShiftRight") return "Shift";
  if (code === "ControlLeft" || code === "ControlRight") return "Ctrl";
  return code;
}

export function mountVehicleHud() {
  const style = document.createElement("style");
  style.textContent = `
    #vehicle-hud { position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
      z-index: 20; background: rgba(15,15,25,0.75); border: 1px solid rgba(255,255,255,0.25);
      border-radius: 6px; padding: 8px 14px; color: #fff; font: 12px monospace;
      display: none; text-align: center; }
    #vehicle-hud div { margin: 2px 0; }
  `;
  document.head.appendChild(style);

  const el = document.createElement("div");
  el.id = "vehicle-hud";
  document.body.appendChild(el);

  return {
    show(controls: ControlBinding[]) {
      el.innerHTML = controls.map((c) => `<div><b>${keyLabel(c.key)}</b>: ${c.label}</div>`).join("");
      el.style.display = "block";
    },
    hide() {
      el.style.display = "none";
    }
  };
}
