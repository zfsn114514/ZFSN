// ZF ASMR · 睡眠定时 + 锁屏 Media Session
// 负责：15/30/60 分钟与自定义睡眠定时、到点按音频时钟渐弱淡出并暂停；
//       Media Session 元数据 / 系统媒体控制；音频中断后的恢复辅助。

export const SLEEP_PRESETS = [15, 30, 60];
export const SLEEP_MIN_MINUTES = 1;
export const SLEEP_MAX_MINUTES = 720;
export const SLEEP_FADE_SEC = 5;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 解析自定义分钟数：仅接受 1–720 的有限数字（支持 0.5 步进按分钟取整），非法返回 null */
export function parseSleepMinutes(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const m = Math.round(n);
  if (m < SLEEP_MIN_MINUTES || m > SLEEP_MAX_MINUTES) return null;
  return m;
}

/** 剩余毫秒 → 倒计时文本：MM:SS / H:MM:SS（非负、向上取整） */
export function formatRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p2(m)}:${p2(s)}` : `${p2(m)}:${p2(s)}`;
}

/**
 * 睡眠定时控制器。
 * @param {object} opts
 * @param {object} opts.engine AudioEngine（需实现 scheduleOutputFade / cancelOutputFade / pauseTransport）
 * @param {(state:object)=>void} [opts.onState] 状态/倒计时变化回调
 * @param {(state:object)=>void} [opts.onFinish] 渐弱完成并暂停后的回调
 * @param {number} [opts.fadeSec] 渐弱时长（秒），默认 5
 */
export class SleepController {
  constructor(opts = {}) {
    this.engine = opts.engine || null;
    this.onState = typeof opts.onState === 'function' ? opts.onState : () => {};
    this.onFinish = typeof opts.onFinish === 'function' ? opts.onFinish : () => {};
    this.fadeSec = clamp(Number(opts.fadeSec ?? SLEEP_FADE_SEC), 0.5, 30);
    this.active = false;
    this.ending = false;
    this.minutes = 0;
    this.totalMs = 0;
    this.deadline = 0;
    this._tickTimer = null;
    this._endTimer = null;
    this._lastSecond = -1;
  }

  get remainingMs() {
    if (!this.active) return 0;
    return Math.max(0, this.deadline - Date.now());
  }

  /** 开始/重置睡眠定时（分钟）。返回是否成功 */
  start(rawMinutes) {
    const minutes = parseSleepMinutes(rawMinutes);
    if (minutes == null) return false;
    this._clearTimers();
    this.minutes = minutes;
    this.totalMs = minutes * 60000;
    this.deadline = Date.now() + this.totalMs;
    this.active = true;
    this.ending = false;
    this._lastSecond = -1;
    // 按音频时钟排程渐弱：即使后台 JS 定时器被节流，声音也会准时淡出
    try { this.engine?.scheduleOutputFade?.(this.totalMs / 1000, this.fadeSec); } catch {}
    this._tickTimer = setInterval(() => this._tick(), 500);
    this._endTimer = setTimeout(() => this._finish(), this.totalMs + Math.round(this.fadeSec * 1000));
    this._emit();
    return true;
  }

  /** 取消睡眠定时并恢复当前总音量 */
  cancel({ silent = false } = {}) {
    if (!this.active && !this.ending) return;
    this._clearTimers();
    this.active = false;
    this.ending = false;
    this.deadline = 0;
    try { this.engine?.cancelOutputFade?.(); } catch {}
    if (!silent) this._emit();
  }

  /** 总音量被用户调整时重排渐弱（保持剩余时间不变） */
  onMasterChange() {
    if (!this.active) return;
    const remainSec = Math.max(0, (this.deadline - Date.now()) / 1000);
    try { this.engine?.scheduleOutputFade?.(remainSec, this.fadeSec); } catch {}
  }

  _tick() {
    if (!this.active) return;
    const remain = this.remainingMs;
    if (remain <= 0 && !this.ending) {
      this.ending = true;
      this._emit();
    }
    const sec = Math.ceil(remain / 1000);
    if (sec !== this._lastSecond) {
      this._lastSecond = sec;
      this._emit();
    }
  }

  _finish() {
    if (!this.active) return;
    this._clearTimers();
    this.active = false;
    this.ending = false;
    try { this.engine?.pauseTransport?.({ alreadyFaded: true, fadeSec: 0.08 }); } catch {}
    const state = this._state();
    try { this.onFinish(state); } catch {}
    try { this.onState(state); } catch {}
  }

  _state() {
    return {
      active: this.active,
      ending: this.ending,
      minutes: this.minutes,
      totalMs: this.totalMs,
      remainingMs: this.active ? this.remainingMs : 0,
    };
  }

  _emit() {
    try { this.onState(this._state()); } catch {}
  }

  _clearTimers() {
    if (this._tickTimer) { clearInterval(this._tickTimer); this._tickTimer = null; }
    if (this._endTimer) { clearTimeout(this._endTimer); this._endTimer = null; }
  }
}

/* ── Media Session（锁屏 / 系统媒体控制）────────────────────────── */

/** 尽量启用 iOS 的 playback 音频会话，让锁屏/后台也能继续输出 Web Audio */
export function initAudioSessionType() {
  try {
    const s = typeof navigator !== 'undefined' ? navigator.audioSession : null;
    if (s && 'type' in s) s.type = 'playback';
    return s || null;
  } catch { return null; }
}

/**
 * 创建 Media Session 控制器。所有调用都做能力检测，不支持的环境静默降级。
 * @param {{onPlay?:Function,onPause?:Function,onStop?:Function}} handlers
 */
export function createMediaSession(handlers = {}) {
  let ms = null;
  try { ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null; } catch { ms = null; }
  const safe = (fn) => { try { fn(); } catch {} };
  if (ms) {
    safe(() => ms.setActionHandler('play', () => handlers.onPlay?.()));
    safe(() => ms.setActionHandler('pause', () => handlers.onPause?.()));
    safe(() => ms.setActionHandler('stop', () => (handlers.onStop || handlers.onPause)?.()));
    safe(() => ms.setActionHandler('seekbackward', () => handlers.onSeekBackward?.()));
    safe(() => ms.setActionHandler('seekforward', () => handlers.onSeekForward?.()));
  }
  let lastMetaKey = '';
  return {
    supported: !!ms,
    /** @param {{title?:string,artist?:string,album?:string,artwork?:Array<{src:string,sizes?:string,type?:string}>}} meta */
    setMetadata(meta = {}) {
      if (!ms || typeof ms.setMetadata !== 'function') return;
      const artwork = (Array.isArray(meta.artwork) ? meta.artwork : [])
        .filter((a) => a && a.src)
        .map((a) => ({ src: a.src, sizes: a.sizes || '', type: a.type || '' }));
      const payload = {
        title: meta.title || 'ZF ASMR · 沉浸式声音工作台',
        artist: meta.artist || 'ZFSN',
        album: meta.album || 'ZF ASMR',
        artwork,
      };
      const key = JSON.stringify(payload);
      if (key === lastMetaKey) return;
      lastMetaKey = key;
      safe(() => {
        const MM = typeof MediaMetadata === 'function' ? MediaMetadata : null;
        ms.metadata = MM ? new MM(payload) : payload;
      });
    },
    setPlaybackState(state) {
      if (!ms) return;
      if (state !== 'none' && state !== 'paused' && state !== 'playing') return;
      safe(() => { ms.playbackState = state; });
    },
    setPositionState(ps) {
      if (!ms || typeof ms.setPositionState !== 'function' || !ps) return;
      safe(() => ms.setPositionState(ps));
    },
  };
}