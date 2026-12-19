// ZF ASMR · 场景粒子特效画布（#4）
// 纯 Canvas 2D 实现，零外部依赖；由 main.js 调用 setWeather / flash。
// 天气取值：sunny | light-rain | moderate-rain | heavy-rain | thunderstorm | snow

const RAIN_PRESETS = {
  'light-rain':    { count: 55,  speed: 8,  len: 13, wind: 1.1, width: 1.0, alpha: 0.32 },
  'moderate-rain': { count: 120, speed: 14, len: 17, wind: 1.5, width: 1.1, alpha: 0.42 },
  'heavy-rain':   { count: 210, speed: 21, len: 23, wind: 2.1, width: 1.3, alpha: 0.52 },
  'thunderstorm': { count: 270, speed: 25, len: 27, wind: 2.6, width: 1.4, alpha: 0.58 },
};
const SNOW_PRESET = { count: 90 };
const MOTE_PRESET = { count: 36 };

const IS_MOBILE =
  (typeof window !== 'undefined' && typeof window.matchMedia !== 'undefined' &&
    window.matchMedia('(max-width: 768px)').matches) ||
  (typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || ''));

// 手机端自动降低粒子数
const PARTICLE_SCALE = IS_MOBILE ? 0.5 : 1;

export class SceneFX {
  /**
   * @param {HTMLCanvasElement} canvas 全屏叠加画布
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.weather = 'sunny';
    this.particles = [];
    this.flashLevel = 0;
    this.started = false;
    this.destroyed = false;
    this.rafId = null;
    this._lastTs = 0;
    this.w = 0;
    this.h = 0;
    this._dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);

    this._onResize = () => this.resize();
    this._onVisibility = () => this._handleVisibility();

    this.resize();
    this._build();
  }

  /** 按画布 CSS 尺寸与 devicePixelRatio 重置像素尺寸 */
  resize() {
    if (!this.canvas) return;
    const w = this.canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
    const h = this.canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.canvas.width = Math.floor(this.w * this._dpr);
    this.canvas.height = Math.floor(this.h * this._dpr);
    this.ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    this._build();
  }

  /** 开始粒子动画（幂等） */
  start() {
    if (this.started || this.destroyed) return;
    this.started = true;
    if (typeof window !== 'undefined') window.addEventListener('resize', this._onResize);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this._onVisibility);
    this._lastTs = 0;
    this._loop(0);
  }

  /** 停止动画并清空画布 */
  stop() {
    this.started = false;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.ctx) this.ctx.clearRect(0, 0, this.w, this.h);
  }

  /** 销毁：解绑事件、释放引用 */
  destroy() {
    this.destroyed = true;
    this.stop();
    if (typeof window !== 'undefined') window.removeEventListener('resize', this._onResize);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this._onVisibility);
    this.canvas = null;
    this.ctx = null;
    this.particles = [];
  }

  /**
   * 切换天气，重建对应粒子系统
   * @param {string} weather sunny | light-rain | moderate-rain | heavy-rain | thunderstorm | snow
   */
  setWeather(weather) {
    this.weather = weather || 'sunny';
    this._build();
    if (!this.started) this._draw();
  }

  /**
   * 闪电白闪（由引擎在 lightning 事件时调用）
   * @param {number} strength 0..1
   */
  flash(strength = 1) {
    const s = Math.max(0, Math.min(1, strength));
    this.flashLevel = Math.max(this.flashLevel, s);
  }

  // ── 内部 ──────────────────────────────────────────────────────────

  _build() {
    this.particles = [];
    if (RAIN_PRESETS[this.weather]) {
      const p = RAIN_PRESETS[this.weather];
      const n = Math.round(p.count * PARTICLE_SCALE);
      for (let i = 0; i < n; i++) this.particles.push(this._rainDrop(p, true));
    } else if (this.weather === 'snow') {
      const n = Math.round(SNOW_PRESET.count * PARTICLE_SCALE);
      for (let i = 0; i < n; i++) this.particles.push(this._flake(true));
    } else {
      const n = Math.round(MOTE_PRESET.count * PARTICLE_SCALE);
      for (let i = 0; i < n; i++) this.particles.push(this._mote(true));
    }
  }

  _rainDrop(p, randomY) {
    return {
      type: 'rain',
      x: Math.random() * this.w,
      y: randomY ? Math.random() * this.h : -20,
      len: p.len * (0.7 + Math.random() * 0.6),
      vy: p.speed * 11,
      vx: p.wind * 11,
      width: p.width,
      alpha: p.alpha,
    };
  }

  _flake(randomY) {
    return {
      type: 'snow',
      x: Math.random() * this.w,
      y: randomY ? Math.random() * this.h : -10,
      r: 1.2 + Math.random() * 2.4,
      vy: 20 + Math.random() * 25,
      sway: Math.random() * Math.PI * 2,
      swaySpeed: 0.5 + Math.random() * 0.8,
      alpha: 0.5 + Math.random() * 0.5,
    };
  }

  _mote(randomY) {
    return {
      type: 'mote',
      x: Math.random() * this.w,
      y: randomY ? Math.random() * this.h : this.h + 10,
      r: 1 + Math.random() * 2.2,
      vy: -(4 + Math.random() * 8),
      vx: (Math.random() - 0.5) * 6,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.15 + Math.random() * 0.25,
    };
  }

  _handleVisibility() {
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (hidden) {
      if (this.rafId !== null) cancelAnimationFrame(this.rafId);
      this.rafId = null;
    } else if (this.started) {
      this._lastTs = 0;
      this._loop(typeof performance !== 'undefined' ? performance.now() : 0);
    }
  }

  _loop(ts) {
    if (!this.started || this.destroyed) return;
    const dt = this._lastTs ? Math.min((ts - this._lastTs) / 1000, 0.05) : 0.016;
    this._lastTs = ts;
    this._update(dt);
    this._draw();
    this.rafId = requestAnimationFrame((t) => this._loop(t));
  }

  _update(dt) {
    const w = this.w;
    const h = this.h;
    for (const p of this.particles) {
      if (p.type === 'rain') {
        p.y += p.vy * dt;
        p.x += p.vx * dt;
        if (p.y > h + 20 || p.x > w + 20) Object.assign(p, this._rainDrop(RAIN_PRESETS[this.weather], false));
      } else if (p.type === 'snow') {
        p.sway += p.swaySpeed * dt;
        p.y += p.vy * dt;
        p.x += Math.sin(p.sway) * 12 * dt;
        if (p.y > h + 10) Object.assign(p, this._flake(false));
      } else {
        p.phase += dt;
        p.y += p.vy * dt;
        p.x += p.vx * dt + Math.sin(p.phase) * 4 * dt;
        if (p.y < -10 || p.x < -10 || p.x > w + 10) Object.assign(p, this._mote(false));
      }
    }
    if (this.flashLevel > 0) this.flashLevel = Math.max(0, this.flashLevel - dt * 2.2);
  }

  _draw() {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.w, this.h);

    for (const p of this.particles) {
      if (p.type === 'rain') {
        ctx.strokeStyle = `rgba(174,194,224,${p.alpha})`;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.06, p.y - p.vy * 0.06);
        ctx.stroke();
      } else if (p.type === 'snow') {
        ctx.fillStyle = `rgba(255,255,255,${p.alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const a = p.alpha * (0.6 + 0.4 * Math.sin(p.phase * 2));
        ctx.fillStyle = `rgba(255,236,190,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (this.flashLevel > 0) {
      ctx.fillStyle = `rgba(255,255,255,${(this.flashLevel * 0.85).toFixed(3)})`;
      ctx.fillRect(0, 0, this.w, this.h);
    }
  }
}
