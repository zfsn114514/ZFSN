// ZF ASMR · Web Audio 引擎
// 音频图：工具(env.input 音量) → StereoPanner(放置位置声像) → 左右耳增益 → 总输出(master) → destination
// 小音箱（麦克风）走独立链路：麦克风 → 小音箱 chain.input → 小音箱声像 → 左右耳 → 总输出，不直接进耳机。

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const FADE = 0.03;

/** 软削波曲线：输出严格限制在 [-1, 1] 内，防止瞬态过载爆音 */
export function softClipCurve(k = 1.2) {
  const n = 1025;
  const curve = new Float32Array(n);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

export class ToolChain {
  /**
   * @param {import('./engine.js').AudioEngine} engine
   * @param {object} tool ToolDefinition
   * @param {{volume?:number, speed?:number, pan?:number, variant?:string}} opts
   */
  constructor(engine, tool, opts = {}) {
    this.engine = engine;
    this.tool = tool;
    this.uid = opts.uid || `${tool.id}-${Math.random().toString(36).slice(2, 8)}`;
    // 单工具音量上限：默认 1.5；小音箱等回环/高反馈风险工具可声明更低上限（防爆音/啸叫）
    this.maxVolume = Number.isFinite(tool?.maxVolume) ? clamp(tool.maxVolume, 0.1, 1.5) : 1.5;
    this.volume = clamp(opts.volume ?? tool.defaultVolume ?? 0.8, 0, this.maxVolume);
    this.speed = opts.speed ?? 1;
    const variants = Array.isArray(tool?.variants) ? tool.variants : [];
    const randomCapable = !!(tool?.randomVariant && tool?.kind === 'sample' && variants.length > 1);
    const explicitVariant = typeof opts.variant === 'string' && opts.variant ? opts.variant : null;
    // 显式指定变体优先；开启随机且未指定时暂不落变体，由实例在每次起播时抽取
    this.variant = explicitVariant || (randomCapable ? null : (variants[0]?.id ?? null));
    this.pan = opts.pan ?? 0;
    this.playing = false;
    this.timers = new Set();
    this.interval = null;
    this.disposed = false;

    const ctx = engine.ensure();
    this.input = ctx.createGain();
    this.input.gain.value = 0;
    // 平滑上电，避免起播爆音
    try { this.input.gain.setTargetAtTime(clamp(this.volume, 0, this.maxVolume), ctx.currentTime, 0.02); } catch { this.input.gain.value = this.volume; }

    this.panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (this.panner) {
      this.panner.pan.value = this.pan;
      this.input.connect(this.panner);
      this.panner.connect(engine.sumBus);
    } else {
      this.input.connect(engine.sumBus);
    }

    const env = {
      ctx,
      input: this.input,
      emit: (type, detail) => engine.forwardToolEvent(type, detail, this),
      loadBuffer: (url) => engine.loadBuffer(url),
      engine,
    };
    try {
      this.instance = tool.create(env) || {};
    } catch (err) {
      console.error('[asmr] tool create failed:', tool.id, err);
      this.instance = {};
    }
    if (this.variant && typeof this.instance.setVariant === 'function') {
      try { this.instance.setVariant(this.variant); } catch (e) { console.warn('[asmr] setVariant', e); }
    }
    if (typeof this.instance.setSpeed === 'function') {
      try { this.instance.setSpeed(this.speed); } catch (e) { console.warn('[asmr] setSpeed', e); }
    }
  }

  get isInstant() { return this.tool.trigger === 'instant'; }

  start() {
    if (this.disposed || this.playing) return;
    this.playing = true;
    this.engine.resume();
    // 音量包络：从 0 淡入到目标音量
    const ctx = this.engine.ctx;
    try {
      this.input.gain.cancelScheduledValues(ctx.currentTime);
      this.input.gain.setTargetAtTime(clamp(this.volume, 0, this.maxVolume), ctx.currentTime, 0.02);
    } catch { this.input.gain.value = this.volume; }
    if (this.isInstant) {
      this._triggerOnce();
      this._startInterval();
    } else {
      try { this.instance.start?.(); } catch (err) { console.warn('[asmr] start', this.tool.id, err); }
    }
  }

  stop() {
    if (this.disposed || !this.playing) return;
    this.playing = false;
    this._clearInterval();
    if (!this.isInstant) {
      try { this.instance.stop?.(); } catch (err) { console.warn('[asmr] stop', this.tool.id, err); }
    }
    const ctx = this.engine.ctx;
    try {
      this.input.gain.cancelScheduledValues(ctx.currentTime);
      this.input.gain.setTargetAtTime(0, ctx.currentTime, FADE / 3);
    } catch { this.input.gain.value = 0; }
  }

  /** 单击型工具：每次按下触发一次 */
  trigger() {
    if (this.disposed) return;
    this.engine.resume();
    this._triggerOnce();
  }

  _triggerOnce() {
    try {
      if (typeof this.instance.trigger === 'function') {
        this.instance.trigger();
      } else if (typeof this.instance.start === 'function') {
        this.instance.start();
        const ms = 260 / this.speed;
        const t = setTimeout(() => {
          this.timers.delete(t);
          try { this.instance.stop?.(); } catch {}
        }, ms);
        this.timers.add(t);
      }
    } catch (err) {
      console.warn('[asmr] trigger', this.tool.id, err);
    }
  }

  _startInterval() {
    this._clearInterval();
    const period = () => 780 / clamp(this.speed, 0.5, 1.5);
    const tick = () => {
      if (!this.playing || this.disposed) return;
      this._triggerOnce();
      this.interval = setTimeout(tick, period());
    };
    this.interval = setTimeout(tick, period());
  }

  _clearInterval() {
    if (this.interval) { clearTimeout(this.interval); this.interval = null; }
  }

  setVolume(v) {
    if (this.disposed) return;
    this.volume = clamp(v, 0, this.maxVolume);
    const ctx = this.engine.ctx;
    if (this.playing) {
      try { this.input.gain.setTargetAtTime(this.volume, ctx.currentTime, 0.015); } catch { this.input.gain.value = this.volume; }
    }
  }

  setSpeed(s) {
    this.speed = clamp(s, 0.5, 1.5);
    try { this.instance.setSpeed?.(this.speed); } catch (e) { console.warn('[asmr] setSpeed', e); }
    if (this.playing && this.isInstant) this._startInterval();
  }

  setPan(p) {
    this.pan = clamp(p, -1, 1);
    if (this.panner) {
      const ctx = this.engine.ctx;
      try { this.panner.pan.setTargetAtTime(this.pan, ctx.currentTime, 0.015); } catch { this.panner.pan.value = this.pan; }
    }
  }

  setVariant(id) {
    this.variant = id;
    try { this.instance.setVariant?.(id); } catch (e) { console.warn('[asmr] setVariant', e); }
  }

  /** 随机变体工具被重新拿起时解除手动锁定，下次起播恢复随机 */
  unlockRandomVariant() {
    if (!(this.tool?.randomVariant && this.tool?.kind === 'sample' && Array.isArray(this.tool.variants) && this.tool.variants.length > 1)) return;
    this.variant = null;
    try { this.instance.unlockRandom?.(); } catch (e) { console.warn('[asmr] unlockRandom', e); }
  }

  dispose() {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this._clearInterval();
    try { this.instance.dispose?.(); } catch (e) { console.warn('[asmr] dispose', e); }
    try { this.input.disconnect(); } catch {}
    try { this.panner?.disconnect(); } catch {}
  }
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.sumBus = null;
    this.earSplit = null;
    this.earGainL = null;
    this.earGainR = null;
    this.earMerger = null;
    this.master = null;
    this.limiter = null;       // 总输出限幅（DynamicsCompressor）
    this.outClip = null;       // 总输出软削波（WaveShaper，严格 ±1）
    this.volumeAnalyser = null;
    this.masterVolume = 0.85;
    this.earVolume = { L: 1, R: 1 };
    this.outputDeviceId = '';
    this.inputDeviceId = '';
    this.micStream = null;
    this.micSource = null;
    this.micLimiter = null;    // 麦克风回环限幅（防爆音/啸叫）
    this.micClip = null;       // 麦克风回环软削波
    this.micOwners = new Set();
    this._buffers = new Map();
    this._micAcquiring = null;
    this.transportPaused = false;
    this._transportTimer = null;
  }

  /** 创建 AudioContext 与总音频总线（幂等） */
  ensure() {
    if (this.ctx) return this.ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('当前浏览器不支持 Web Audio');
    const ctx = new Ctx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    this.sumBus = ctx.createGain();
    this.sumBus.gain.value = 1;

    // 左右耳独立增益：stereo → splitter → gainL/gainR → merger → master → destination
    this.earSplit = ctx.createChannelSplitter(2);
    this.earMerger = ctx.createChannelMerger(2);
    this.earGainL = ctx.createGain();
    this.earGainR = ctx.createGain();
    this.earGainL.gain.value = this.earVolume.L;
    this.earGainR.gain.value = this.earVolume.R;
    this.master = ctx.createGain();
    this.master.gain.value = this.masterVolume;

    this.sumBus.connect(this.earSplit);
    this.earSplit.connect(this.earGainL, 0, 0);
    this.earSplit.connect(this.earGainR, 1, 0);
    this.earGainL.connect(this.earMerger, 0, 0);
    this.earGainR.connect(this.earMerger, 0, 1);
    this.earMerger.connect(this.master);

    // 总输出保护链：限幅器 → 软削波 → 分析器 / 耳机输出
    this.limiter = ctx.createDynamicsCompressor();
    try {
      this.limiter.threshold.value = -3;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.2;
    } catch { /* 个别实现参数受限，忽略 */ }
    this.outClip = ctx.createWaveShaper();
    this.outClip.curve = softClipCurve(1.25);
    try { this.outClip.oversample = '2x'; } catch { /* 忽略 */ }
    this.master.connect(this.limiter);
    this.limiter.connect(this.outClip);

    this.volumeAnalyser = ctx.createAnalyser();
    this.volumeAnalyser.fftSize = 256;
    this.outClip.connect(this.volumeAnalyser);
    this.outClip.connect(ctx.destination);

    this.ctx.addEventListener?.('statechange', () => {
      window.dispatchEvent(new CustomEvent('asmr:ctx-state', { detail: { state: ctx.state } }));
    });
    return ctx;
  }

  async resume() {
    try {
      this.ensure();
      if (this.ctx.state === 'suspended') await this.ctx.resume();
    } catch (e) { console.warn('[asmr] resume', e); }
  }

  createChain(tool, opts = {}) {
    this.ensure();
    return new ToolChain(this, tool, opts);
  }

  /** 当前总输出电平 (0..1)，用于 UI 音量脉冲 */
  getLevel() {
    if (!this.volumeAnalyser) return 0;
    const buf = new Uint8Array(this.volumeAnalyser.fftSize);
    this.volumeAnalyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
    return Math.sqrt(sum / buf.length);
  }

  setEarVolume(side, v) {
    const s = side === 'L' ? 'L' : 'R';
    this.earVolume[s] = clamp(v, 0, 1.5);
    if (!this.ctx) return;
    const node = s === 'L' ? this.earGainL : this.earGainR;
    const t = this.ctx.currentTime;
    try { node.gain.setTargetAtTime(this.earVolume[s], t, 0.02); } catch { node.gain.value = this.earVolume[s]; }
  }

  setMasterVolume(v) {
    this.masterVolume = clamp(v, 0, 1.5);
    if (!this.ctx || this.transportPaused) return;
    try { this.master.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02); } catch { this.master.gain.value = this.masterVolume; }
  }

  /* ── 全局播放 / 暂停（睡眠定时、锁屏媒体控制、空格快捷键共用）────── */
  /** 按音频时钟预约渐弱：delaySec 秒后开始，在 fadeSec 秒内线性淡出到 0 */
  scheduleOutputFade(delaySec = 0, fadeSec = 5) {
    this.ensure();
    const ctx = this.ctx;
    const g = this.master.gain;
    const now = ctx.currentTime;
    const cur = this.transportPaused ? 0 : this.masterVolume;
    const d = Math.max(0, Number(delaySec) || 0);
    const f = Math.max(0.05, Number(fadeSec) || 5);
    try {
      g.cancelScheduledValues(now);
      g.setValueAtTime(cur, now);
      g.setValueAtTime(cur, now + d);
      g.linearRampToValueAtTime(0.0001, now + d + f);
    } catch { /* 忽略个别实现限制 */ }
  }

  /** 取消已预约的渐弱并恢复当前总音量 */
  cancelOutputFade() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    try {
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(this.transportPaused ? 0 : this.masterVolume, now, 0.03);
    } catch {}
  }

  /** 全局暂停：淡出后挂起 AudioContext（保留工具与场景状态，恢复时继续） */
  pauseTransport({ fadeSec = 0.06, alreadyFaded = false } = {}) {
    if (!this.ctx) return;
    if (this.transportPaused) return;
    this.transportPaused = true;
    if (this._transportTimer) { clearTimeout(this._transportTimer); this._transportTimer = null; }
    const ctx = this.ctx;
    if (alreadyFaded) {
      try { this.master.gain.cancelScheduledValues(ctx.currentTime); this.master.gain.setValueAtTime(0, ctx.currentTime); } catch {}
    } else {
      try {
        const g = this.master.gain;
        const now = ctx.currentTime;
        const cur = g.value;
        g.cancelScheduledValues(now);
        g.setValueAtTime(cur, now);
        g.linearRampToValueAtTime(0, now + Math.max(0.01, Number(fadeSec) || 0.06));
      } catch { try { this.master.gain.value = 0; } catch {} }
    }
    const wait = alreadyFaded ? 10 : Math.round(Math.max(0.01, Number(fadeSec) || 0.06) * 1000) + 20;
    this._transportTimer = setTimeout(() => {
      this._transportTimer = null;
      if (this.transportPaused && this.ctx && this.ctx.state === 'running') {
        try { this.ctx.suspend().catch(() => {}); } catch {}
      }
      this._emitTransport();
    }, wait);
    this._emitTransport();
  }

  /** 恢复全局播放（睡眠定时结束后、系统媒体播放键、空格快捷键） */
  resumeTransport() {
    this.ensure();
    if (this._transportTimer) { clearTimeout(this._transportTimer); this._transportTimer = null; }
    const wasPaused = this.transportPaused;
    this.transportPaused = false;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    try {
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(this.masterVolume, now, 0.02);
    } catch { try { this.master.gain.value = this.masterVolume; } catch {} }
    try { if (ctx.state !== 'running') ctx.resume().catch(() => {}); } catch {}
    if (wasPaused) this._emitTransport();
  }

  _emitTransport() {
    try {
      window.dispatchEvent(new CustomEvent('asmr:transport-state', { detail: { paused: !!this.transportPaused } }));
    } catch {}
  }

  /** 切换输出扬声器（Chrome/Edge 支持 AudioContext.setSinkId） */
  async setOutputDevice(deviceId) {
    this.ensure();
    this.outputDeviceId = deviceId || '';
    if (typeof this.ctx.setSinkId !== 'function') {
      const err = new Error('当前浏览器不支持切换输出设备（需 Chrome / Edge 110+）');
      err.code = 'UNSUPPORTED';
      throw err;
    }
    await this.ctx.setSinkId(deviceId || '');
  }

  /** 设置输入麦克风设备（下次获取麦克风时生效；如已获取会重新采集） */
  async setInputDevice(deviceId) {
    this.inputDeviceId = deviceId || '';
    if (this.micStream) {
      // 重新采集新设备
      this._releaseMic();
      if (this.micOwners.size) await this.acquireMic();
    }
  }

  _releaseMic() {
    try { this.micSource?.disconnect(); } catch {}
    try { this.micLimiter?.disconnect(); } catch {}
    try { this.micClip?.disconnect(); } catch {}
    this.micSource = null;
    this.micLimiter = null;
    this.micClip = null;
    if (this.micStream) {
      try { this.micStream.getTracks().forEach((t) => t.stop()); } catch {}
    }
    this.micStream = null;
  }

  _micLive() {
    return !!(this.micStream && this.micStream.getAudioTracks().some((t) => t.readyState === 'live'));
  }

  async acquireMic() {
    if (!navigator.mediaDevices?.getUserMedia) {
      const err = new Error('当前浏览器不支持麦克风采集');
      err.code = 'UNSUPPORTED';
      throw err;
    }
    if (this._micLive()) return this.micStream;
    if (this._micAcquiring) return this._micAcquiring;
    this.ensure();
    const constraints = {
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        ...(this.inputDeviceId ? { deviceId: { exact: this.inputDeviceId } } : {}),
      },
    };
    this._micAcquiring = (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        this.micStream = stream;
        this.micSource = this.ctx.createMediaStreamSource(stream);
        // 麦克风回环保护链：限幅器 → 软削波，再分发给各小音箱（防止耳机回授啸叫/爆音）
        this.micLimiter = this.ctx.createDynamicsCompressor();
        try {
          this.micLimiter.threshold.value = -12;
          this.micLimiter.knee.value = 0;
          this.micLimiter.ratio.value = 20;
          this.micLimiter.attack.value = 0.002;
          this.micLimiter.release.value = 0.12;
        } catch { /* 忽略 */ }
        this.micClip = this.ctx.createWaveShaper();
        this.micClip.curve = softClipCurve(1.1);
        try { this.micClip.oversample = '2x'; } catch { /* 忽略 */ }
        this.micSource.connect(this.micLimiter);
        this.micLimiter.connect(this.micClip);
        for (const node of this.micOwners) {
          try { this.micClip.connect(node); } catch {}
        }
        return stream;
      } finally {
        this._micAcquiring = null;
      }
    })();
    return this._micAcquiring;
  }

  /** 把麦克风接到某个节点（小音箱 chain.input）—— 只从这里出声，不直通耳机 */
  connectMic(node) {
    this.micOwners.add(node);
    if (this._micLive() && this.micClip) {
      try { this.micClip.connect(node); } catch {}
    }
    this.ensure();
    try { window.dispatchEvent(new CustomEvent('asmr:speaker-active')); } catch { /* 非浏览器环境忽略 */ }
    this.acquireMic().catch((err) => {
      this.micOwners.delete(node);
      const msg = micErrorMessage(err);
      window.dispatchEvent(new CustomEvent('asmr:mic-error', { detail: { message: msg, code: err?.name || err?.code || '' } }));
    });
  }

  disconnectMic(node) {
    this.micOwners.delete(node);
    try { this.micClip?.disconnect(node); } catch {}
    try { this.micSource?.disconnect(node); } catch {}
  }

  /** 当前输出设备是否为耳机/耳麦（用于首次使用小音箱时的防啸叫提示） */
  async isHeadphoneOutput() {
    if (!navigator.mediaDevices?.enumerateDevices) return false;
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch { return false; }
    const outs = devices.filter((d) => d.kind === 'audiooutput');
    if (!outs.length) return false;
    const target = (this.outputDeviceId && outs.find((d) => d.deviceId === this.outputDeviceId))
      || outs.find((d) => d.deviceId === 'default')
      || outs[0];
    return /耳机|耳麦|头戴|耳塞|耳返|headphone|headset|earphone|earbud|airpods|buds/i.test(target?.label || '');
  }

  forwardToolEvent(type, detail, chain) {
    if (type === 'variant' && chain && detail && typeof detail.variant === 'string') {
      chain.variant = detail.variant;
    }
    if (type === 'lightning') {
      window.dispatchEvent(new CustomEvent('asmr:lightning', { detail: { ...(detail || {}), uid: chain?.uid } }));
    }
    window.dispatchEvent(new CustomEvent('asmr:tool-event', { detail: { type, detail, uid: chain?.uid } }));
  }

  /** 解码并缓存音频素材（#3 sample-tools 用） */
  loadBuffer(url) {
    if (this._buffers.has(url)) return this._buffers.get(url);
    this.ensure();
    const p = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`音频加载失败 ${res.status}: ${url}`);
      const ab = await res.arrayBuffer();
      return await new Promise((resolve, reject) => {
        // 回调式兼容旧 Safari
        const ret = this.ctx.decodeAudioData(ab, resolve, reject);
        if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
      });
    })();
    this._buffers.set(url, p);
    p.catch(() => this._buffers.delete(url));
    return p;
  }

  async listDevices() {
    const out = { outputs: [], inputs: [] };
    if (!navigator.mediaDevices?.enumerateDevices) return out;
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch { return out; }
    for (const d of devices) {
      if (d.kind === 'audiooutput') out.outputs.push({ id: d.deviceId, label: d.label || `扬声器 ${out.outputs.length + 1}` });
      if (d.kind === 'audioinput') out.inputs.push({ id: d.deviceId, label: d.label || `麦克风 ${out.inputs.length + 1}` });
    }
    return out;
  }
}

export function micErrorMessage(err) {
  const name = err?.name || err?.code || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return '麦克风权限被拒绝，请在浏览器地址栏允许麦克风访问';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '未找到可用的麦克风设备';
  if (name === 'NotReadableError') return '麦克风正被其他程序占用，无法采集';
  if (name === 'UNSUPPORTED') return err?.message || '当前浏览器不支持麦克风采集';
  return `麦克风不可用：${err?.message || name || '未知错误'}`;
}