/* ═══════════════════════════════════════════════════════════════════
   方块世界主题 · 程序化纹理生成器
   ───────────────────────────────────────────────────────────────────
   完全不使用任何官方材质：每张 16×16 贴图都是这里用"确定性噪声 +
   调色板量化"算出来的，生成一次后缓存成 dataURL 写进 CSS 变量。

   为什么生成 16×16 而不是更大：
     · 游戏内单方块贴图就是 16×16，放大后天然有像素颗粒；
     · 贴图很小，PNG 编码后通常 300–900 字节，不占首屏预算；
     · background-repeat 平铺，任意尺寸面板都不会拉伸失真。

   公开接口（window.ZFSNSkin）：
     initTextures()            生成并写入 --mc-tex-*（幂等）
     palette(name)             取一组代表色，用于碎屑粒子取色
     textureDataURL(name)      取单张贴图的 dataURL（批量导出/调试用）
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var SIZE = 16;
  var cache = Object.create(null);

  /* 确定性随机：同一个 seed 永远得到同一张图，
     避免每次刷新纹理都变（那会让站点看起来"在抖"）。 */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }

  function canvas2d(size) {
    var c;
    if (typeof OffscreenCanvas !== 'undefined') c = new OffscreenCanvas(size, size);
    else {
      c = document.createElement('canvas');
      c.width = c.height = size;
    }
    return c;
  }

  /* 把像素数组写成 PNG dataURL。OffscreenCanvas 用 convertToBlob 是异步的，
     这里图很小，直接走同步 canvas 兜底更简单（没有 Offscreen 时也一样）。 */
  function toDataURL(pixels) {
    var c = document.createElement('canvas');
    c.width = c.height = SIZE;
    var ctx = c.getContext('2d');
    var img = ctx.createImageData(SIZE, SIZE);
    img.data.set(pixels);
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/png');
  }

  /* ── 噪声贴图 ────────────────────────────────────────────────────
     mode = 'alpha' 时只输出黑/白半透明噪点（让底层 CSS 颜色透出来，
     昼夜切换不用重新生成贴图）；mode = 'solid' 时输出实色。 */
  function noiseTexture(opt) {
    var rnd = mulberry32(opt.seed);
    var px = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (var y = 0; y < SIZE; y++) {
      for (var x = 0; x < SIZE; x++) {
        var i = (y * SIZE + x) * 4;
        var n = rnd();
        if (opt.mode === 'alpha') {
          /* 两档：大部分像素几乎透明，少量像素加深/提亮，
             形成石头上那种不均匀的颗粒，而不是一层均匀灰雾。 */
          var dark = n < opt.darkRatio;
          var light = !dark && n > 1 - opt.lightRatio;
          var a = dark ? 26 + rnd() * 22 : light ? 14 + rnd() * 16 : 0;
          var c = dark ? 0 : 255;
          px[i] = px[i + 1] = px[i + 2] = c;
          px[i + 3] = a;
        } else {
          var base = opt.base;
          var jitter = (n - 0.5) * 2 * opt.spread;
          /* 少量深色小结节，模拟石头的坑洼 */
          if (rnd() < (opt.speck || 0)) jitter -= opt.spread * 1.4;
          px[i] = clamp(base[0] + jitter);
          px[i + 1] = clamp(base[1] + jitter);
          px[i + 2] = clamp(base[2] + jitter * 0.9);
          px[i + 3] = 255;
        }
      }
    }
    /* 木质纹理：每 4 行压暗一条横缝 */
    if (opt.plank) {
      for (var yy = 0; yy < SIZE; yy++) {
        if (yy % 4 !== 3) continue;
        for (var xx = 0; xx < SIZE; xx++) {
          var j = (yy * SIZE + xx) * 4;
          px[j] = clamp(px[j] * 0.72);
          px[j + 1] = clamp(px[j + 1] * 0.7);
          px[j + 2] = clamp(px[j + 2] * 0.66);
        }
      }
    }
    return toDataURL(px);
  }

  /* ── 贴图定义 ────────────────────────────────────────────────────
     键名与 CSS 变量一一对应：stone → --mc-tex-stone。 */
  var DEFS = {
    /* 页面底纹：极淡的深板岩颗粒，昼夜都靠 CSS 底色透出来 */
    bg: { mode: 'alpha', seed: 1001, darkRatio: 0.1, lightRatio: 0.05 },
    /* 面板：物品栏那种细颗粒 */
    panel: { mode: 'alpha', seed: 2002, darkRatio: 0.07, lightRatio: 0.04 },
    /* 按钮：颗粒更明显一点，按下去时才有"石头"的实感 */
    button: { mode: 'alpha', seed: 3003, darkRatio: 0.12, lightRatio: 0.1 },
    /* 输入槽：压得更暗，作为"凹进去的洞" */
    slot: { mode: 'alpha', seed: 4004, darkRatio: 0.16, lightRatio: 0.02 },
    /* 装饰性实色材质，留给后续批次（成就弹窗底、存档卡缩略图等） */
    dirt: { mode: 'solid', seed: 5005, base: [139, 90, 43], spread: 26, speck: 0.08 },
    grass: { mode: 'solid', seed: 6006, base: [95, 169, 58], spread: 30, speck: 0.05 },
    deepslate: { mode: 'solid', seed: 7007, base: [74, 74, 85], spread: 14, speck: 0.06 },
    planks: { mode: 'solid', seed: 8008, base: [162, 130, 78], spread: 18, plank: true }
  };

  /* 粒子取色用的代表色（不是从 PNG 反解，直接跟调色板对齐） */
  var PALETTES = {
    stone: ['#7d7d7d', '#a8a8a8', '#5a5a5a'],
    button: ['#8d8d8d', '#b5b5b5', '#6a6a6a'],
    dirt: ['#8b5a2b', '#a06a36', '#6b431e'],
    grass: ['#5fa93a', '#7fc95a', '#3f7d26'],
    deepslate: ['#4a4a55', '#5e5e6a', '#33333c'],
    planks: ['#a2824e', '#b9965f', '#7d6238'],
    gold: ['#f2c94c', '#ffe58a', '#b8912a'],
    redstone: ['#c8322b', '#ff5a4f', '#8d1f1a']
  };

  function build(name) {
    if (cache[name]) return cache[name];
    var def = DEFS[name];
    if (!def) return null;
    cache[name] = noiseTexture(def);
    return cache[name];
  }

  function setVar(root, name, url) {
    root.style.setProperty('--mc-tex-' + name, 'url("' + url + '")');
  }

  function initTextures() {
    var root = document.documentElement;
    /* 只在方块主题下生成：其它主题一个字节的纹理都不该跑 */
    if (root.dataset.blockTheme !== 'on') return false;
    Object.keys(DEFS).forEach(function (name) {
      var url = build(name);
      if (url) setVar(root, name, url);
    });
    root.dataset.texReady = 'on';
    return true;
  }

  window.ZFSNSkin = window.ZFSNSkin || {};
  window.ZFSNSkin.initTextures = initTextures;
  window.ZFSNSkin.palette = function (name) { return PALETTES[name] || PALETTES.stone; };
  window.ZFSNSkin.textureDataURL = function (name) { return build(name); };
})();
