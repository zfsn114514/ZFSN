/**
 * input.js — 键盘 + 触屏输入
 * 只负责把「键位 / 摇杆」翻译成方向向量和几个动作回调，不含任何游戏规则。
 */

const KEYMAP = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  KeyW: "up", KeyS: "down", KeyA: "left", KeyD: "right",
};

export class Input {
  constructor() {
    this.keys = new Set();
    this.axis = { x: 0, y: 0 };
    this.touchVec = { x: 0, y: 0 };
    this.listeners = { pause: [], debug: [], mute: [], reload: [] };
    this._bindKeys();
    this._bindStick();
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); }
  _emit(name) { (this.listeners[name] || []).forEach((f) => f()); }

  _bindKeys() {
    window.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      const dir = KEYMAP[e.code];
      if (dir) {
        this.keys.add(dir);
        e.preventDefault();
        return;
      }
      if (e.code === "Escape" || e.code === "KeyP") { this._emit("pause"); e.preventDefault(); }
      else if (e.code === "KeyM") this._emit("mute");
      else if (e.code === "F1" || e.code === "Backquote") { this._emit("debug"); e.preventDefault(); }
      else if (e.code === "Space") { this._emit("pause"); e.preventDefault(); }
      else if (e.code === "KeyR") this._emit("reload");
    });
    window.addEventListener("keyup", (e) => {
      const dir = KEYMAP[e.code];
      if (dir) this.keys.delete(dir);
    });
    // 失焦时清空按键，避免按住方向键切走再回来一直往一个方向跑
    window.addEventListener("blur", () => { this.keys.clear(); this._resetStick(); });
  }

  /** 触屏摇杆：左半屏任意位置按下即生成虚拟摇杆，拖动产生方向 */
  _bindStick() {
    const stick = document.getElementById("stick");
    const knob = stick && stick.querySelector(".knob");
    this.stickEl = stick;
    this.knobEl = knob;
    if (!stick) return;
    let id = null, cx = 0, cy = 0, radius = 60;

    const start = (e) => {
      const p = e.changedTouches ? e.changedTouches[0] : e;
      id = p.identifier ?? "mouse";
      const r = stick.getBoundingClientRect();
      cx = r.left + r.width / 2;
      cy = r.top + r.height / 2;
      radius = r.width * 0.34;
      move(e);
    };
    const move = (e) => {
      if (id === null) return;
      const list = e.changedTouches ? Array.from(e.changedTouches) : [e];
      const p = list.find((t) => (t.identifier ?? "mouse") === id);
      if (!p) return;
      let dx = p.clientX - cx, dy = p.clientY - cy;
      const len = Math.hypot(dx, dy);
      const max = radius;
      if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
      this.touchVec.x = dx / max;
      this.touchVec.y = dy / max;
      if (this.knobEl) this.knobEl.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
      e.preventDefault();
    };
    const end = () => { this._resetStick(); };

    stick.addEventListener("touchstart", start, { passive: false });
    stick.addEventListener("touchmove", move, { passive: false });
    stick.addEventListener("touchend", end);
    stick.addEventListener("touchcancel", end);

    // 摇杆本身在 DOM 上会挡住 canvas，所以只在触屏设备显示
    if (matchMedia("(pointer: coarse)").matches) {
      document.getElementById("touch")?.classList.add("on");
    }
  }

  _resetStick() {
    this.touchVec.x = 0;
    this.touchVec.y = 0;
    if (this.knobEl) this.knobEl.style.transform = "translate(-50%,-50%)";
  }

  /** 每帧调用，返回归一化方向向量 */
  read() {
    let x = 0, y = 0;
    if (this.keys.has("left")) x -= 1;
    if (this.keys.has("right")) x += 1;
    if (this.keys.has("up")) y -= 1;
    if (this.keys.has("down")) y += 1;
    x += this.touchVec.x;
    y += this.touchVec.y;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    this.axis.x = x;
    this.axis.y = y;
    return this.axis;
  }
}
