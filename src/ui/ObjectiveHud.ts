export function mountObjectiveHud() {
  const style = document.createElement("style");
  style.textContent = `
    #objective-hud { position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
      z-index: 15; background: rgba(15,15,25,0.7); border: 1px solid rgba(255,238,85,0.5);
      border-radius: 6px; padding: 6px 14px; color: #ffee55; font: 13px monospace;
      display: none; }
  `;
  document.head.appendChild(style);

  const el = document.createElement("div");
  el.id = "objective-hud";
  document.body.appendChild(el);

  return {
    update(distance: number | null) {
      if (distance === null) {
        el.style.display = "none";
        return;
      }
      el.style.display = "block";
      el.textContent = `Objective: ${Math.round(distance)}m`;
    }
  };
}
