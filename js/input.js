// Input: multi-touch on-screen controls, Bluetooth controllers (Gamepad API), and keyboard.
export const BTN = {
  B: 0x8000, Y: 0x4000, SELECT: 0x2000, START: 0x1000,
  UP: 0x0800, DOWN: 0x0400, LEFT: 0x0200, RIGHT: 0x0100,
  A: 0x0080, X: 0x0040, L: 0x0020, R: 0x0010,
};

const KEYMAP = {
  ArrowUp: BTN.UP, ArrowDown: BTN.DOWN, ArrowLeft: BTN.LEFT, ArrowRight: BTN.RIGHT,
  KeyZ: BTN.B, KeyX: BTN.A, KeyA: BTN.Y, KeyS: BTN.X, KeyQ: BTN.L, KeyW: BTN.R,
  Enter: BTN.START, ShiftRight: BTN.SELECT, ShiftLeft: BTN.SELECT, Backspace: BTN.SELECT,
};

export class Input {
  constructor(root) {
    this.root = root;
    this.touchState = 0;
    this.keyState = 0;
    this.padState = 0;
    this.touches = new Map(); // id -> { kind: 'dpad' | 'btn', x, y }
    this.buttons = [];        // { el, mask, cx, cy, r }
    this.dpad = null;         // { el, cx, cy, r }
    this.padConnected = false;
    this.onPadChange = null;
    this.onFastForward = null;
    this.enabled = true;

    const opts = { passive: false };
    root.addEventListener('touchstart', e => this.onTouch(e, 'start'), opts);
    root.addEventListener('touchmove', e => this.onTouch(e, 'move'), opts);
    root.addEventListener('touchend', e => this.onTouch(e, 'end'), opts);
    root.addEventListener('touchcancel', e => this.onTouch(e, 'end'), opts);
    // mouse support for desktop testing
    root.addEventListener('mousedown', e => this.onMouse(e, 'start'));
    window.addEventListener('mousemove', e => { if (this.touches.has('m')) this.onMouse(e, 'move'); });
    window.addEventListener('mouseup', e => { if (this.touches.has('m')) this.onMouse(e, 'end'); });

    window.addEventListener('keydown', e => {
      const m = KEYMAP[e.code];
      if (m && !e.target.closest('input,select,textarea')) { this.keyState |= m; e.preventDefault(); }
    });
    window.addEventListener('keyup', e => { const m = KEYMAP[e.code]; if (m) this.keyState &= ~m; });
    window.addEventListener('blur', () => { this.keyState = 0; this.clearTouches(); });
    window.addEventListener('gamepadconnected', () => this.checkPads());
    window.addEventListener('gamepaddisconnected', () => this.checkPads());
  }

  clearTouches() { this.touches.clear(); this.updateTouchState(); }

  // Cache button geometry after layout changes
  measure() {
    this.buttons = [];
    this.dpad = null;
    for (const el of this.root.querySelectorAll('[data-btn]')) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const name = el.dataset.btn;
      const g = { el, cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height, r: Math.max(r.width, r.height) / 2 };
      if (name === 'DPAD') this.dpad = g;
      else { g.mask = BTN[name]; g.round = el.classList.contains('round'); this.buttons.push(g); }
    }
  }

  onMouse(e, phase) {
    const t = { identifier: 'm', clientX: e.clientX, clientY: e.clientY };
    this.handle([t], phase, e);
  }

  onTouch(e, phase) {
    if (!this.enabled) return;
    const list = Array.from(e.changedTouches);
    this.handle(list, phase, e);
  }

  handle(list, phase, e) {
    let used = false;
    for (const t of list) {
      const id = t.identifier;
      if (phase === 'start') {
        const kind = this.classify(t.clientX, t.clientY);
        if (!kind) continue;
        this.touches.set(id, { kind, x: t.clientX, y: t.clientY });
        used = true;
      } else if (phase === 'move') {
        const s = this.touches.get(id);
        if (!s) continue;
        s.x = t.clientX; s.y = t.clientY; used = true;
      } else {
        if (this.touches.delete(id)) used = true;
      }
    }
    if (used) {
      if (e.cancelable) e.preventDefault();
      this.updateTouchState();
    }
  }

  classify(x, y) {
    if (this.dpad) {
      const d = this.dpad, dx = x - d.cx, dy = y - d.cy;
      if (dx * dx + dy * dy <= (d.r * 1.25) ** 2) return 'dpad';
    }
    if (this.hitButtons(x, y)) return 'btn';
    return null;
  }

  hitButtons(x, y) {
    let m = 0;
    for (const b of this.buttons) {
      if (b.round) {
        const dx = x - b.cx, dy = y - b.cy, rr = b.r * 1.3;
        if (dx * dx + dy * dy <= rr * rr) m |= b.mask;
      } else {
        const pad = 10;
        if (Math.abs(x - b.cx) <= b.w / 2 + pad && Math.abs(y - b.cy) <= b.h / 2 + pad) m |= b.mask;
      }
    }
    return m;
  }

  dpadBits(x, y) {
    const d = this.dpad;
    const dx = x - d.cx, dy = y - d.cy;
    const dist = Math.hypot(dx, dy);
    if (dist < d.r * 0.18) return 0;
    const c = dx / dist, s = dy / dist;
    let m = 0;
    if (c > 0.38) m |= BTN.RIGHT;
    if (c < -0.38) m |= BTN.LEFT;
    if (s > 0.38) m |= BTN.DOWN;
    if (s < -0.38) m |= BTN.UP;
    return m;
  }

  updateTouchState() {
    let m = 0;
    for (const s of this.touches.values()) {
      if (s.kind === 'dpad' && this.dpad) m |= this.dpadBits(s.x, s.y);
      else if (s.kind === 'btn') m |= this.hitButtons(s.x, s.y);
    }
    const changed = m ^ this.touchState;
    this.touchState = m;
    if (changed) this.paintPressed();
  }

  paintPressed() {
    const st = this.touchState | this.keyState | this.padState;
    for (const b of this.buttons) b.el.classList.toggle('pressed', (st & b.mask) !== 0);
    if (this.dpad) {
      const el = this.dpad.el;
      el.classList.toggle('up', (st & BTN.UP) !== 0);
      el.classList.toggle('down', (st & BTN.DOWN) !== 0);
      el.classList.toggle('left', (st & BTN.LEFT) !== 0);
      el.classList.toggle('right', (st & BTN.RIGHT) !== 0);
    }
  }

  checkPads() {
    const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
    const was = this.padConnected;
    this.padConnected = pads.length > 0;
    if (was !== this.padConnected && this.onPadChange) this.onPadChange(this.padConnected, pads[0] ? pads[0].id : '');
  }

  pollPads() {
    if (!navigator.getGamepads) return 0;
    let m = 0;
    let ff = false;
    const pads = navigator.getGamepads();
    let any = false;
    for (const p of pads) {
      if (!p || !p.connected) continue;
      any = true;
      const b = (i) => p.buttons[i] && (p.buttons[i].pressed || p.buttons[i].value > 0.5);
      // Standard mapping, using positions like the SNES pad: bottom=B, right=A, left=Y, top=X
      if (b(0)) m |= BTN.B;
      if (b(1)) m |= BTN.A;
      if (b(2)) m |= BTN.Y;
      if (b(3)) m |= BTN.X;
      if (b(4)) m |= BTN.L;
      if (b(5)) m |= BTN.R;
      if (b(6)) m |= BTN.L;
      if (b(7)) ff = true;     // right trigger = fast forward while held
      if (b(8)) m |= BTN.SELECT;
      if (b(9)) m |= BTN.START;
      if (b(12)) m |= BTN.UP;
      if (b(13)) m |= BTN.DOWN;
      if (b(14)) m |= BTN.LEFT;
      if (b(15)) m |= BTN.RIGHT;
      const ax = p.axes[0] || 0, ay = p.axes[1] || 0;
      if (ax < -0.5) m |= BTN.LEFT;
      if (ax > 0.5) m |= BTN.RIGHT;
      if (ay < -0.5) m |= BTN.UP;
      if (ay > 0.5) m |= BTN.DOWN;
    }
    if (any !== this.padConnected) this.checkPads();
    if (this.onFastForward) this.onFastForward(ff, 'pad');
    return m;
  }

  poll() {
    const p = this.pollPads();
    if (p !== this.padState) { this.padState = p; this.paintPressed(); }
    let st = this.touchState | this.keyState | this.padState;
    // never send opposite directions together
    if ((st & BTN.UP) && (st & BTN.DOWN)) st &= ~BTN.DOWN;
    if ((st & BTN.LEFT) && (st & BTN.RIGHT)) st &= ~BTN.RIGHT;
    return st;
  }
}
