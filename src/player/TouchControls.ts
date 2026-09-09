const MAX_RADIUS = 45;

export class TouchControls {
  readonly isMobile: boolean;

  joystick = { x: 0, z: 0 };

  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private enterEdge = false;
  private fireEdge = false;
  private pickupEdge = false;
  private jumpEdge = false;

  private joystickTouchId: number | null = null;
  private lookTouchId: number | null = null;
  private joystickOrigin = { x: 0, y: 0 };
  private lookLast = { x: 0, y: 0 };

  private baseEl!: HTMLDivElement;
  private knobEl!: HTMLDivElement;
  private jumpEl!: HTMLDivElement;
  private enterEl!: HTMLDivElement;
  private fireEl!: HTMLDivElement;
  private pickupEl!: HTMLDivElement;

  constructor() {
    this.isMobile = TouchControls.detectMobile();
    if (this.isMobile) this.buildUI();
  }

  static detectMobile(): boolean {
    const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const touch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
    return coarse && touch;
  }

  consumeLookDelta(): { x: number; y: number } {
    const delta = { x: this.lookDeltaX, y: this.lookDeltaY };
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    return delta;
  }

  consumeEnterPress(): boolean {
    const v = this.enterEdge;
    this.enterEdge = false;
    return v;
  }

  consumeFirePress(): boolean {
    const v = this.fireEdge;
    this.fireEdge = false;
    return v;
  }

  consumePickupPress(): boolean {
    const v = this.pickupEdge;
    this.pickupEdge = false;
    return v;
  }

  /** Edge-triggered (one tap = one jump attempt) — jumpHeld alone would spam both jumps instantly if held down while airborne. */
  consumeJumpEdge(): boolean {
    const v = this.jumpEdge;
    this.jumpEdge = false;
    return v;
  }

  private buildUI() {
    document.getElementById("hint")?.remove();
    document.getElementById("crosshair")?.remove();

    const style = document.createElement("style");
    style.textContent = `
      .tc-base { position: fixed; width: 90px; height: 90px; margin: -45px 0 0 -45px;
        border-radius: 50%; background: rgba(255,255,255,0.15); border: 2px solid rgba(255,255,255,0.35);
        display: none; z-index: 20; touch-action: none; }
      .tc-knob { position: absolute; left: 25px; top: 25px; width: 40px; height: 40px;
        border-radius: 50%; background: rgba(255,255,255,0.5); }
      .tc-jump { position: fixed; right: 24px; bottom: 32px; width: 70px; height: 70px;
        border-radius: 50%; background: rgba(255,255,255,0.25); border: 2px solid rgba(255,255,255,0.4);
        color: #fff; font: 12px sans-serif; display: flex; align-items: center; justify-content: center;
        z-index: 20; touch-action: none; user-select: none; }
      .tc-enter { position: fixed; right: 24px; bottom: 112px; width: 60px; height: 60px;
        border-radius: 50%; background: rgba(255,255,255,0.25); border: 2px solid rgba(255,255,255,0.4);
        color: #fff; font: 11px sans-serif; display: flex; align-items: center; justify-content: center;
        z-index: 20; touch-action: none; user-select: none; }
      .tc-fire { position: fixed; right: 100px; bottom: 32px; width: 60px; height: 60px;
        border-radius: 50%; background: rgba(255,80,80,0.3); border: 2px solid rgba(255,255,255,0.4);
        color: #fff; font: 11px sans-serif; display: flex; align-items: center; justify-content: center;
        z-index: 20; touch-action: none; user-select: none; }
      .tc-pickup { position: fixed; right: 100px; bottom: 100px; width: 54px; height: 54px;
        border-radius: 50%; background: rgba(255,255,255,0.25); border: 2px solid rgba(255,255,255,0.4);
        color: #fff; font: 10px sans-serif; display: flex; align-items: center; justify-content: center;
        z-index: 20; touch-action: none; user-select: none; }
    `;
    document.head.appendChild(style);

    this.baseEl = document.createElement("div");
    this.baseEl.className = "tc-base";
    this.knobEl = document.createElement("div");
    this.knobEl.className = "tc-knob";
    this.baseEl.appendChild(this.knobEl);
    document.body.appendChild(this.baseEl);

    this.jumpEl = document.createElement("div");
    this.jumpEl.className = "tc-jump";
    this.jumpEl.textContent = "JUMP";
    document.body.appendChild(this.jumpEl);

    this.enterEl = document.createElement("div");
    this.enterEl.className = "tc-enter";
    this.enterEl.textContent = "ENTER";
    document.body.appendChild(this.enterEl);

    this.fireEl = document.createElement("div");
    this.fireEl.className = "tc-fire";
    this.fireEl.textContent = "FIRE";
    document.body.appendChild(this.fireEl);

    this.pickupEl = document.createElement("div");
    this.pickupEl.className = "tc-pickup";
    this.pickupEl.textContent = "PICKUP";
    document.body.appendChild(this.pickupEl);

    this.jumpEl.addEventListener("touchstart", (e) => { e.preventDefault(); this.jumpEdge = true; }, { passive: false });
    this.enterEl.addEventListener("touchstart", (e) => { e.preventDefault(); this.enterEdge = true; }, { passive: false });
    this.fireEl.addEventListener("touchstart", (e) => { e.preventDefault(); this.fireEdge = true; }, { passive: false });
    this.pickupEl.addEventListener("touchstart", (e) => { e.preventDefault(); this.pickupEdge = true; }, { passive: false });

    window.addEventListener("touchstart", (e) => this.onTouchStart(e), { passive: false });
    window.addEventListener("touchmove", (e) => this.onTouchMove(e), { passive: false });
    window.addEventListener("touchend", (e) => this.onTouchEnd(e), { passive: false });
    window.addEventListener("touchcancel", (e) => this.onTouchEnd(e), { passive: false });
  }

  private onTouchStart(e: TouchEvent) {
    for (const t of Array.from(e.changedTouches)) {
      if (
        this.jumpEl.contains(t.target as Node) ||
        this.enterEl.contains(t.target as Node) ||
        this.fireEl.contains(t.target as Node) ||
        this.pickupEl.contains(t.target as Node)
      ) continue;
      const leftHalf = t.clientX < window.innerWidth / 2;

      if (leftHalf && this.joystickTouchId === null) {
        e.preventDefault();
        this.joystickTouchId = t.identifier;
        this.joystickOrigin = { x: t.clientX, y: t.clientY };
        this.baseEl.style.left = `${t.clientX}px`;
        this.baseEl.style.top = `${t.clientY}px`;
        this.baseEl.style.display = "block";
      } else if (!leftHalf && this.lookTouchId === null) {
        this.lookTouchId = t.identifier;
        this.lookLast = { x: t.clientX, y: t.clientY };
      }
    }
  }

  private onTouchMove(e: TouchEvent) {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.joystickTouchId) {
        e.preventDefault();
        let dx = t.clientX - this.joystickOrigin.x;
        let dy = t.clientY - this.joystickOrigin.y;
        const dist = Math.hypot(dx, dy);
        if (dist > MAX_RADIUS) {
          dx = (dx / dist) * MAX_RADIUS;
          dy = (dy / dist) * MAX_RADIUS;
        }
        this.knobEl.style.transform = `translate(${dx}px, ${dy}px)`;
        this.joystick.x = dx / MAX_RADIUS;
        this.joystick.z = -dy / MAX_RADIUS;
      } else if (t.identifier === this.lookTouchId) {
        this.lookDeltaX += t.clientX - this.lookLast.x;
        this.lookDeltaY += t.clientY - this.lookLast.y;
        this.lookLast = { x: t.clientX, y: t.clientY };
      }
    }
  }

  private onTouchEnd(e: TouchEvent) {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.joystickTouchId) {
        this.joystickTouchId = null;
        this.joystick = { x: 0, z: 0 };
        this.knobEl.style.transform = "translate(0, 0)";
        this.baseEl.style.display = "none";
      } else if (t.identifier === this.lookTouchId) {
        this.lookTouchId = null;
      }
    }
  }
}
