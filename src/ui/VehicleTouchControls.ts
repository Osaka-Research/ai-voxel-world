import { TouchControls } from "../player/TouchControls";
import type { ControlAction, ControlBinding } from "../entities/controls";

// Custom AI-defined vehicle controls (spawn_car's `controls`) only had a keyboard mapping —
// this generates matching on-screen buttons from the same list on mobile, one per action,
// labeled with whatever text the AI chose.
export function mountVehicleTouchControls() {
  const isMobile = TouchControls.detectMobile();
  const held = new Set<ControlAction>();
  let container: HTMLDivElement | null = null;

  if (isMobile) {
    const style = document.createElement("style");
    style.textContent = `
      #vehicle-touch-controls { position: fixed; inset: 0; pointer-events: none; z-index: 25; }
      .vtc-btn { position: absolute; width: 64px; height: 64px; border-radius: 50%;
        background: rgba(255,255,255,0.25); border: 2px solid rgba(255,255,255,0.4);
        color: #fff; font: 11px sans-serif; display: flex; align-items: center; justify-content: center;
        text-align: center; padding: 4px; box-sizing: border-box;
        pointer-events: auto; touch-action: none; user-select: none; }
    `;
    document.head.appendChild(style);
  }

  function show(controls: ControlBinding[]) {
    if (!isMobile) return;
    hide();

    container = document.createElement("div");
    container.id = "vehicle-touch-controls";
    document.body.appendChild(container);

    const seen = new Set<ControlAction>();
    const unique = controls.filter((c) => (seen.has(c.action) ? false : (seen.add(c.action), true)));

    unique.forEach((c, i) => {
      const btn = document.createElement("div");
      btn.className = "vtc-btn";
      btn.textContent = c.label;
      const col = i % 2;
      const row = Math.floor(i / 2);
      btn.style.right = `${110 + col * 74}px`;
      btn.style.bottom = `${190 + row * 74}px`;
      btn.addEventListener("touchstart", (e) => { e.preventDefault(); held.add(c.action); }, { passive: false });
      btn.addEventListener("touchend", (e) => { e.preventDefault(); held.delete(c.action); }, { passive: false });
      btn.addEventListener("touchcancel", (e) => { e.preventDefault(); held.delete(c.action); }, { passive: false });
      container!.appendChild(btn);
    });
  }

  function hide() {
    held.clear();
    if (container) {
      container.remove();
      container = null;
    }
  }

  function isActionHeld(action: ControlAction): boolean {
    return held.has(action);
  }

  return { isMobile, show, hide, isActionHeld };
}
