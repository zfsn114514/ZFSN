/* 输入：键盘 + 触屏摇杆。只负责「现在按了什么」，不做任何游戏逻辑。
 *
 * 键位：方向键 / WASD 移动，Shift 或 J 冲刺，空格 / P 暂停，F1 或 ` 调试，M 静音。
 * 触屏：左下摇杆 + 右下 DASH 按钮（由 main.js 接线）。
 */

const LEFT = ["ArrowLeft", "a", "A"];
const RIGHT = ["ArrowRight", "d", "D"];
const UP = ["ArrowUp", "w", "W"];
const DOWN = ["ArrowDown", "s", "S"];

export class Input {
  constructor(handlers = {}) {
    this.h = handlers;
    this.keys = new Set();
    this.joy = { x: 0, y: 0 };
    this._dashQueued = false;
    this._bound = false;
  }

  attach() {
    if (this._bound) return;
    this._bound = true;

    window.addEventListener("keydown", (e) => {
      // 输入框里打字时不抢按键（本页理论上没有，但保留防御）
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const k = e.key;
      this.keys.add(k);

      if (k === " " || k === "Spacebar") { e.preventDefault(); this.h.onPause && this.h.onPause(); return; }
      if (k === "p" || k === "P") { this.h.onPause && this.h.onPause(); return; }
      if (k === "F1" || k === "`" || k === "~") { e.preventDefault(); this.h.onDebug && this.h.onDebug(); return; }
      if (k === "m" || k === "M") { this.h.onMute && this.h.onMute(); return; }
      if (k === "Shift" || k === "j" || k === "J") { this._dashQueued = true; return; }
      if (k === "r" || k === "R") { this.h.onReload && this.h.onReload(e); return; }
    });

    window.addEventListener("keyup", (e) => this.keys.delete(e.key));

    // 失焦时清空按键，避免「按住方向键切窗口回来还在跑」
    window.addEventListener("blur", () => {
      this.keys.clear();
      this.joy.x = 0; this.joy.y = 0;
      this.h.onBlur && this.h.onBlur();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.h.onBlur && this.h.onBlur();
    });
  }

  /** 归一化后的移动方向（长度 0–1） */
  dir() {
    let x = 0, y = 0;
    if (LEFT.some((k) => this.keys.has(k))) x -= 1;
    if (RIGHT.some((k) => this.keys.has(k))) x += 1;
    if (UP.some((k) => this.keys.has(k))) y -= 1;
    if (DOWN.some((k) => this.keys.has(k))) y += 1;
    if (x || y) {
      const l = Math.hypot(x, y);
      return { x: x / l, y: y / l };
    }
    return { x: this.joy.x, y: this.joy.y };
  }

  /** 冲刺是「按一下」事件，取走即清空，避免长按连发 */
  takeDash() {
    if (!this._dashQueued) return false;
    this._dashQueued = false;
    return true;
  }

  pressDash() { this._dashQueued = true; }

  /** 触屏摇杆：返回解绑函数 */
  attachStick(stickEl, knobEl) {
    let active = null;
    const R = 42;

    const set = (ev) => {
      const r = stickEl.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      let dx = ev.clientX - cx;
      let dy = ev.clientY - cy;
      const d = Math.hypot(dx, dy);
      if (d > R) { dx = dx / d * R; dy = dy / d * R; }
      knobEl.style.setProperty("--jx", dx + "px");
      knobEl.style.setProperty("--jy", dy + "px");
      this.joy.x = dx / R;
      this.joy.y = dy / R;
    };
    const end = () => {
      active = null;
      knobEl.style.setProperty("--jx", "0px");
      knobEl.style.setProperty("--jy", "0px");
      this.joy.x = 0; this.joy.y = 0;
    };

    const down = (ev) => { active = ev.pointerId; stickEl.setPointerCapture(ev.pointerId); set(ev); ev.preventDefault(); };
    const move = (ev) => { if (active === ev.pointerId) { set(ev); ev.preventDefault(); } };
    const up = (ev) => { if (active === ev.pointerId) end(); };

    stickEl.addEventListener("pointerdown", down);
    stickEl.addEventListener("pointermove", move);
    stickEl.addEventListener("pointerup", up);
    stickEl.addEventListener("pointercancel", up);
    stickEl.addEventListener("pointerleave", up);

    return () => {
      stickEl.removeEventListener("pointerdown", down);
      stickEl.removeEventListener("pointermove", move);
      stickEl.removeEventListener("pointerup", up);
      stickEl.removeEventListener("pointercancel", up);
      stickEl.removeEventListener("pointerleave", up);
    };
  }

  /** 是否使用触屏（决定要不要显示摇杆） */
  static isTouch() {
    return matchMedia("(hover: none) and (pointer: coarse)").matches
      || (navigator.maxTouchPoints || 0) > 1 && innerWidth < 900;
  }
}
