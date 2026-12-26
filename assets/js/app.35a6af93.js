/* ═══ 站点主逻辑（index.html 内联脚本拆出）═══
 * 原本内联在 index.html 里，约 79 KB，每次改一处都要重新下载整页 HTML。
 * 拆成独立文件后：HTML 可单独缓存、JS 命中浏览器缓存，改 JS 不再让 HTML 失效。
 *
 * 依赖顺序：本文件放在 danmaku.js 之前，且两者都用 defer ——
 * defer 脚本严格按文档顺序执行，保证 danmaku.js 读到 window.ZFSN.api 时已就绪。
 */
(function(){
  "use strict";
  var $  = function(s){ return document.querySelector(s); };
  var $$ = function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); };

  /* 数据 JSON 的缓存策略：
   * 旧写法 `?_=Date.now()` + cache:"no-store" 每次访问都换个新 URL 全量重下，
   * CDN 和浏览器缓存全部作废（steam_family.json 有 230 KB）。
   * 改成 cache:"no-cache"：**每次使用前先向服务器校验**（带 ETag/Last-Modified
   * 的条件请求），数据没变就回 304（几百字节），变了才拉新内容 ——
   * 新鲜度和原来完全一样，但 URL 稳定、可命中 CDN，重复访问几乎零流量。
   * （_headers 里这几个 JSON 本来就配了 must-revalidate，语义一致。） */
  function needFeed(){ return true; }

  function fetchSiteData(file){
    return fetch(file.charAt(0) === "/" ? file : "/" + file, { cache: "no-cache" });
  }

  /* ═══ 公开数据本地缓存（作品 / 留言）═══
   * 作品与留言接口返回 no-store，每次进页面都要全量重拉。这里沿用相册那套
   * stale-while-revalidate：把公开数据存 localStorage 30 天，先秒开缓存，
   * 再后台回源更新；私密作品、管理后台接口一律不缓存。
   * 缓存只存数据本身，交互（点赞/评论/新留言）会同步写回，避免数字回退。 */
  var DATA_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
  var DATA_CACHE_VER = 1;
  function dataCacheKey(name){ return "zfsn_" + name + "_cache_v" + DATA_CACHE_VER; }
  function dataCacheGet(name){
    try {
      var obj = JSON.parse(localStorage.getItem(dataCacheKey(name)) || "null");
      if (!obj || obj.v !== DATA_CACHE_VER || !obj.ts || !obj.data) return null;
      if (Date.now() - Number(obj.ts) > DATA_CACHE_TTL) return null;
      return obj.data;
    } catch (e) { return null; }
  }
  function dataCacheSet(name, data){
    try {
      localStorage.setItem(dataCacheKey(name), JSON.stringify({
        v: DATA_CACHE_VER, ts: Date.now(), data: data
      }));
    } catch (e) { /* 配额满 / 隐私模式：静默跳过，不影响功能 */ }
  }
  function dataCachePatch(name, fn){
    var d = dataCacheGet(name);
    if (!d) return;
    fn(d);
    dataCacheSet(name, d);
  }

  /* 把「首屏不急着要」的重活推迟到浏览器空闲时再做。
   * Steam/B站/Xbox 三份 JSON 加起来约 370 KB，旧版在脚本一执行就同步
   * fetch + 解析 + 渲染上千张卡片，正好和首屏绘制、入场动画抢主线程，
   * 表现为「打开首页头一两秒明显卡」。requestIdleCallback 让浏览器先画完
   * 首屏、跑完入场动画，再在空闲帧里处理数据；timeout 兜底保证最迟也会执行
   * （不支持 requestIdleCallback 的老浏览器退化为短延时）。 */
  function whenIdle(fn, timeout){
    if ("requestIdleCallback" in window){
      window.requestIdleCallback(fn, { timeout: timeout || 2000 });
    } else {
      setTimeout(fn, 200);
    }
  }

  /* ═══ 统一动画调度器 ═══
   * 旧版有三个各自独立的 requestAnimationFrame 循环（粒子 / 拖尾 / 光晕），
   * 永久运行：切到后台标签页、关闭动效、甚至弹窗盖住整屏时都还在空转。
   * 现在合并成**一个**主循环，并在以下情况真正停帧（cancelAnimationFrame）：
   *   · document.hidden（标签页不可见）
   *   · 用户 / 系统关闭了动效（data-motion=off 或 prefers-reduced-motion）
   * 事件（可见性变化、外观设置变化、鼠标移动）负责按需唤醒，避免空转烧 CPU/GPU。 */
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function motionEnabled(){
    return !reduce && document.documentElement.dataset.motion !== "off";
  }
  function effectEnabled(name){
    var appearance = window.ZFSNAppearance;
    var settings = appearance && appearance.siteSettings();
    return !settings || !settings.effects || settings.effects[name] !== false;
  }

  /* ═══ 粒子网络 ═══ */
  var cv = $("#bg"), ctx = cv.getContext("2d");
  /* ★ 性能：粒子是小圆点和细线，1 倍像素比肉眼几乎看不出差别，
   * 但 dpr=2 时每帧 clearRect/描边要处理 4 倍像素，是高分屏卡顿的主因。
   * 拖尾画布早已固定用 1 倍，这里统一。 */
  var W = 0, H = 0, dpr = 1;
  var pts = [], mouse = { x: -9999, y: -9999 };
  var resizeTimer = 0;

  function resize(){
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    /* 粒子对数按 n² 增长：旧的 110 个上限在 1080p 上约 72 个、
     * 每帧 2500+ 次距离计算。默认上限降到 40；小屏再按视口面积缩放，
     * O(n²) 的连线/距离计算明显减少，首屏和拖动更稳。 */
    var areaScale = Math.min(1, Math.max(0.6, W * H / (1280 * 720)));
    var n = Math.round(Math.min(40, (W * H) / 26000) * areaScale);
    pts = [];
    for (var i = 0; i < n; i++){
      pts.push({
        x: Math.random() * W, y: Math.random() * H,
        vx: (Math.random() - .5) * .32, vy: (Math.random() - .5) * .32,
        r: Math.random() * 1.5 + .6, near: 0
      });
    }
  }

  var LINK = 132;
  /* 连线按距离分 3 档批量描边。
   * 旧写法对**每一档**都完整遍历一遍所有粒子对（O(n²)×3），满屏上千次
   * 距离计算 + 绘制调用，是 PageSpeed「减少主线程工作 / 强制自动重排」的主因。
   * 现在**只遍历一遍**粒子对，按距离把线段丢进对应的 Path2D，最后每档 stroke
   * 一次 —— 距离计算量降到原来的 1/3，绘制调用恒为 3 次。 */
  var TIER = [
    { hi: 46,     a: .26 },
    { hi: 88,     a: .16 },
    { hi: LINK,   a: .08 }
  ];
  var HI2 = TIER.map(function(t){ return t.hi * t.hi; });
  function drawParticles(){
    ctx.clearRect(0, 0, W, H);

    // ① 只更新位置（顺带做鼠标斥力），不画任何东西
    for (var i = 0; i < pts.length; i++){
      var p = pts[i];
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > W) p.vx *= -1;
      if (p.y < 0 || p.y > H) p.vy *= -1;

      var dxm = p.x - mouse.x, dym = p.y - mouse.y;
      var dm2 = dxm * dxm + dym * dym;
      p.near = dm2 < 36100 ? (1 - Math.sqrt(dm2) / 190) : 0;   // 190² = 36100
      if (dm2 < 16900 && dm2 > 0.01){                          // 130² = 16900
        var dm = Math.sqrt(dm2);
        p.x += dxm / dm * .55;
        p.y += dym / dm * .55;
      }
    }

    // ② 连线：单遍粒子对，按距离分桶进 3 个 Path2D
    var paths = [new Path2D(), new Path2D(), new Path2D()];
    var used = [false, false, false];
    for (var a = 0; a < pts.length; a++){
      var pa = pts[a];
      for (var b = a + 1; b < pts.length; b++){
        var pb = pts[b];
        var dx = pa.x - pb.x, dy = pa.y - pb.y;
        var d2 = dx * dx + dy * dy;
        if (d2 >= HI2[2]) continue;
        var tier = d2 < HI2[0] ? 0 : (d2 < HI2[1] ? 1 : 2);
        paths[tier].moveTo(pa.x, pa.y);
        paths[tier].lineTo(pb.x, pb.y);
        used[tier] = true;
      }
    }
    ctx.lineWidth = .6;
    for (var t = 0; t < 3; t++){
      if (!used[t]) continue;
      ctx.strokeStyle = "rgba(150,158,178," + TIER[t].a + ")";
      ctx.stroke(paths[t]);
    }

    // ③ 粒子：普通 / 被鼠标点亮 两批，各 fill 一次
    for (var pass = 0; pass < 2; pass++){
      ctx.beginPath();
      var got = false;
      for (var k = 0; k < pts.length; k++){
        var pk = pts[k], nr = pk.near || 0;
        if ((pass === 1) !== (nr > 0)) continue;
        var r = pk.r + nr * 1.6;
        ctx.moveTo(pk.x + r, pk.y);            // 不 moveTo 会连出直线
        ctx.arc(pk.x, pk.y, r, 0, 6.2832);
        got = true;
      }
      if (!got) continue;
      ctx.fillStyle = pass === 1
        ? "rgba(255,90,115,.9)"
        : "rgba(160,166,186,.5)";
      ctx.fill();
    }
  }

  window.addEventListener("resize", function(){
    if (resizeTimer) return;
    resizeTimer = setTimeout(function(){
      resizeTimer = 0;
      resize(); sizeTrail();
    }, 120);
  });
  resize();

  /* ═══ 鼠标拖尾 ═══ */
  var tc = $("#trail"), tctx = tc.getContext("2d");
  var tails = [], TMAX = 26;
  /* 拖尾是柔和的径向渐变光斑，1 倍像素比看不出差别，但每帧要清整屏 ——
   * dpr=2 时每帧要抹掉 4 倍像素，这里直接按 1 倍开，省掉 3/4 的填充开销。 */
  var tdpr = 1;
  function sizeTrail(){
    tc.width = window.innerWidth * tdpr; tc.height = window.innerHeight * tdpr;
    tctx.setTransform(tdpr, 0, 0, tdpr, 0, 0);
  }
  sizeTrail();

  /* ★ 性能：原写法每帧为每个拖尾点 createRadialGradient + arc + fill，
   * 最多 26 个点 × 60fps = 每秒 1560 次渐变构造，是第二大头开销。
   * 渐变形状是固定的，预渲染成一张离屏贴图，逐帧只做 drawImage +
   * globalAlpha（把 life 乘进透明度），观感完全一致、成本降到 1/10。 */
  var tailSprite = document.createElement("canvas");
  tailSprite.width = tailSprite.height = 128;
  var tsctx = tailSprite.getContext("2d");
  var tsg = tsctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  tsg.addColorStop(0, "rgba(103,232,249,.5)");
  tsg.addColorStop(.45, "rgba(34,211,238,.16)");
  tsg.addColorStop(1, "rgba(34,211,238,0)");
  tsctx.fillStyle = tsg;
  tsctx.fillRect(0, 0, 128, 128);

  var lastX = null, lastY = null;
  function drawTrail(){
    /* 没有拖尾时什么都不画：上一帧已经把画布清干净了，
     * 空转的 clearRect(全屏) 也是实打实的带宽浪费。 */
    if (!tails.length) return;
    tctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (var i = tails.length - 1; i >= 0; i--){
      var t = tails[i];
      t.life -= .028;
      if (t.life <= 0){ tails.splice(i, 1); continue; }
      t.x += t.vx; t.y += t.vy;
      t.vx *= .95; t.vy *= .95;
      var d = t.r * t.life * 6.8;   // 半径 rr*3.4 → 直径
      tctx.globalAlpha = t.life;
      tctx.drawImage(tailSprite, t.x - d / 2, t.y - d / 2, d, d);
    }
    tctx.globalAlpha = 1;
  }

  /* ═══ 光标光晕 ═══ */
  var glow = $("#glow");
  var gx = window.innerWidth / 2, gy = window.innerHeight / 2, tX = gx, tY = gy;
  /* 位置用 transform 而不是 left/top：后者每帧改动都会触发布局 + 重绘，
   * 鼠标一动就是一次强制重排（PageSpeed 明确点了这条）。transform 走合成器。
   * 居中由 CSS 的 margin:-230px 0 0 -230px 负责（460px 直径的一半），
   * 这里只管鼠标坐标的位移，不要在这里再减半径，否则会偏移两次。 */
  glow.style.transform = "translate3d(" + gx + "px," + gy + "px,0)";
  function followGlow(){
    var nx = gx + (tX - gx) * .12, ny = gy + (tY - gy) * .12;
    if (Math.abs(nx - gx) > .05 || Math.abs(ny - gy) > .05){   // 静止时不再写样式
      gx = nx; gy = ny;
      glow.style.transform = "translate3d(" + gx.toFixed(1) + "px," + gy.toFixed(1) + "px,0)";
      glowActive = true;
    } else {
      glowActive = false;
    }
  }

  /* ── 主循环：按需起停 ── */
  var rafId = 0, looping = false, trailActive = false, glowActive = false;
  /* ★ 性能：粒子网络不需要 60fps —— 粒子每帧只移动 0.3px 左右，
   * 降到 30fps 肉眼几乎看不出差别，却省掉一半的 O(n²) 距离计算和
   * 全屏清屏。拖尾与光晕只在鼠标移动期间更新，静止后停止空转。 */
  var lastParticleTick = 0, PARTICLE_STEP = 32, TRAIL_IDLE_MS = 260, GLOW_IDLE_MS = 180;
  var lastTrailTick = 0, lastGlowTick = 0;
  function overlayOpen(){
    /* 弹窗 / 大图预览盖住整屏时停帧：它们自带 backdrop-filter 模糊，
     * 若背后的画布还在动，浏览器就得每帧重新模糊整屏，是弹窗卡顿的主因。
     * 停帧后画布静止，模糊结果可以被缓存，弹窗立刻顺滑。 */
    return document.body.classList.contains("locked");
  }
  function frame(now){
    rafId = 0;
    if (!motionEnabled() || document.hidden || overlayOpen()){ looping = false; return; }
    now = now || performance.now();
    var particlesOn = effectEnabled("particles");
    var keepRunning = false;
    if (particlesOn && (!lastParticleTick || now - lastParticleTick >= PARTICLE_STEP)){
      lastParticleTick = now;
      drawParticles();
      keepRunning = true;
    }
    if (effectEnabled("trail") && (trailActive || now - lastTrailTick < TRAIL_IDLE_MS)){
      drawTrail();
      trailActive = tails.length > 0;
      keepRunning = keepRunning || trailActive;
      if (!trailActive) lastTrailTick = now;
    }
    if (effectEnabled("glow") && (glowActive || now - lastGlowTick < GLOW_IDLE_MS)){
      followGlow();
      keepRunning = keepRunning || glowActive;
      if (!glowActive) lastGlowTick = now;
    }
    looping = keepRunning;
    if (keepRunning) rafId = requestAnimationFrame(frame);
  }
  function startLoop(){
    if (looping || !motionEnabled() || document.hidden || overlayOpen()) return;
    looping = true;
    lastParticleTick = 0;   // 唤醒后立即画一帧，不留空白
    rafId = requestAnimationFrame(frame);
  }
  function wakeTrail(){ trailActive = true; lastTrailTick = performance.now(); startLoop(); }
  function wakeGlow(){ glowActive = true; lastGlowTick = performance.now(); startLoop(); }
  function stopLoop(){
    looping = false;
    if (rafId){ cancelAnimationFrame(rafId); rafId = 0; }
  }
  document.addEventListener("visibilitychange", function(){
    if (document.hidden) stopLoop(); else startLoop();
  });
  /* 弹窗开/关通过 body.locked 类标记 —— 用 MutationObserver 监听它来起停循环 */
  new MutationObserver(function(){
    if (overlayOpen()) stopLoop(); else startLoop();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  /* 外观设置（含动效开关）变化时同步起停；关闭时顺手清掉画布残留帧。 */
  document.addEventListener("zfsn:appearance", function(){
    if (motionEnabled()) startLoop();
    else {
      stopLoop();
      ctx.clearRect(0, 0, W, H);
      tctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      tails.length = 0;
    }
    if (!effectEnabled("particles")) ctx.clearRect(0, 0, W, H);
    if (!effectEnabled("trail")) { tctx.clearRect(0, 0, window.innerWidth, window.innerHeight); tails.length = 0; lastX = lastY = null; trailActive = false; }
    if (!effectEnabled("glow")) { glow.style.removeProperty("transform"); glowActive = false; }
  });

  if (motionEnabled()){
    startLoop();
  } else {
    /* 关闭动效：画布只画一帧静态粒子（CSS 随后会把画布隐藏），不再起循环。 */
    ctx.fillStyle = "rgba(160,166,186,.35)";
    pts.forEach(function(p){ ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.2832); ctx.fill(); });
  }

  /* ═══ 指针事件 ═══ */
  function pointerMove(x, y){
    mouse.x = x; mouse.y = y;
    tX = x; tY = y;
    if (!motionEnabled()) return;
    if (overlayOpen()) return;   // 弹层开着不记录拖尾，鼠标划过也零开销
    startLoop();   // 鼠标动了就唤醒主循环（可能因后台/关动效停着）
    if (!effectEnabled("trail")) { lastX = x; lastY = y; return; }
    wakeTrail();
    if (lastX === null){ lastX = x; lastY = y; }
    var dx = x - lastX, dy = y - lastY;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var steps = Math.min(Math.ceil(dist / 7), 4);
    for (var s = 0; s < steps; s++){
      var f = steps > 1 ? (s + 1) / steps : 1;
      tails.push({
        x: lastX + dx * f, y: lastY + dy * f,
        vx: dx * .055 + (Math.random() - .5) * .9,
        vy: dy * .055 + (Math.random() - .5) * .9,
        r: 2.6 + Math.random() * 1.9,
        life: 1
      });
    }
    if (tails.length > TMAX) tails.splice(0, tails.length - TMAX);
    lastX = x; lastY = y;
  }

  window.addEventListener("mousemove", function(e){ wakeGlow(); pointerMove(e.clientX, e.clientY); });
  window.addEventListener("mouseleave", function(){ mouse.x = -9999; mouse.y = -9999; lastX = null; lastY = null; trailActive = false; glowActive = false; });
  window.addEventListener("touchmove", function(e){
    if (e.touches[0]){ wakeGlow(); pointerMove(e.touches[0].clientX, e.touches[0].clientY); }
  }, { passive: true });

  /* ═══ 卡片聚光 + 3D 倾斜 ═══
   * getBoundingClientRect() 是强制布局的经典触发点：在 mousemove 里读它，
   * 等于每挪一下鼠标就强制浏览器重算一次布局。卡片位置在悬停期间是固定的，
   * 所以进卡片时量一次存起来复用即可。
   *
   * 聚光和倾斜共用同一个矩形缓存和同一个 mousemove 监听 ——
   * 两者都需要"鼠标相对卡片的位置"，各写一份监听会让 mousemove 里
   * 的逻辑跑两遍，白白多一次 getBoundingClientRect 命中的机会。
   */
  /* 倾斜的最大角度。给到 7deg 时卡片边缘会明显"翘起来"，
     再大就开始有廉价 PPT 动画的味道；7 是既有立体感又不轻浮的甜点值。 */
  var TILT_MAX = 7;
  var canTilt = window.matchMedia("(hover: hover) and (pointer: fine)").matches && !reduce;

  /* 抽成函数：首页「接入节点」由后台配置后可能动态增删卡片，
     新卡片需要重新挂一遍聚光/倾斜，所以这里对外暴露 __zfsnCardFX。 */
  function bindCardFX(c){
    var r = null;
    var inner = c.querySelector(".c3d");
    c.addEventListener("mouseenter", function(){
      r = c.getBoundingClientRect();
      if (canTilt && inner) c.classList.add("tilting");
    });
    c.addEventListener("mouseleave", function(){
      r = null;
      if (!inner) return;
      c.classList.remove("tilting");
      // 移出时把角度归零，靠 CSS 的 .5s 过渡平滑回正
      inner.style.setProperty("--rx", "0deg");
      inner.style.setProperty("--ry", "0deg");
      inner.style.setProperty("--hx", "0px");
    });
    c.addEventListener("mousemove", function(e){
      if (!r) r = c.getBoundingClientRect();

      // 归一化到 [-.5, .5]，中心为 0
      var px = (e.clientX - r.left) / r.width  - .5;
      var py = (e.clientY - r.top)  / r.height - .5;

      // 聚光圆点（原有行为）
      c.style.setProperty("--mx", (e.clientX - r.left) + "px");
      c.style.setProperty("--my", (e.clientY - r.top) + "px");

      if (!canTilt || !inner) return;

      /* 方向推导：鼠标往右走，卡片应当"右边翘起来" —— 也就是绕 Y 轴正转？
         不，视觉上要的是**左边后仰、右边前倾**，对应 rotateY 取正值。
         写成 +px 会让卡片顺着鼠标方向转，像被推着跑；
         取负号则是卡片"迎向"指针，更像一块被手指按住的玻璃。
         这里用负号（迎向指针），立体感和交互感都更强。
         rotateX 同理：鼠标在下半部 → 卡片上部后仰，py 为正 → 取正号。 */
      var ry = -px * TILT_MAX * 2;
      var rx =  py * TILT_MAX * 2;

      inner.style.setProperty("--rx", rx.toFixed(2) + "deg");
      inner.style.setProperty("--ry", ry.toFixed(2) + "deg");
      // 高光横向偏移，跟着鼠标在卡片表面扫动
      inner.style.setProperty("--hx", (px * 120).toFixed(0) + "px");
    });
  }
  $$(".card").forEach(bindCardFX);
  window.__zfsnCardFX = bindCardFX;

  /* ═══ 打字机 ═══ */
  var DEFAULT_LINES = [
    "Silver hair. Red oni. Zero limits.",
    "\u4e8c\u6b21\u5143 / \u6e38\u620f / \u521b\u4f5c",
    "Welcome to my corner of the internet."
  ];
  function typedLines(){
    var cfg = window.__zfsnAppearance;
    var list = cfg && cfg.hero && cfg.hero.taglines;
    return (list && list.length) ? list.slice() : DEFAULT_LINES.slice();
  }
  var lines = typedLines();
  var el = $("#typed");
  if (reduce){
    el.textContent = lines[0];
    document.addEventListener("zfsn:appearance", function(){
      lines = typedLines();
      el.textContent = lines[0];
    });
  }
  else {
    var li = 0, ci = 0, del = false;
    /* 站点设置可能比脚本晚到：拿到新文案就从头轮播 */
    document.addEventListener("zfsn:appearance", function(){
      var next = typedLines();
      if (next.join("\n") === lines.join("\n")) return;
      lines = next; li = 0; ci = 0; del = false;
      el.textContent = "";
    });
    (function tick(){
      if (document.documentElement.dataset.motion === "off"){ el.textContent = lines[0]; return setTimeout(tick, 500); }
      var s = lines[li];
      if (!del){
        ci++;
        el.textContent = s.slice(0, ci);
        if (ci === s.length){ del = true; return setTimeout(tick, 1900); }
        setTimeout(tick, 62);
      } else {
        ci--;
        el.textContent = s.slice(0, ci);
        if (ci === 0){ del = false; li = (li + 1) % lines.length; return setTimeout(tick, 320); }
        setTimeout(tick, 28);
      }
    })();
  }

  /* ═══ 3D 头像翻转 ═══ */
  var stage = $("#stage");
  var flipLock = false;
  function flip(){
    if (flipLock) return;
    flipLock = true;
    stage.classList.toggle("flipped");
    setTimeout(function(){ flipLock = false; }, 1050);
  }
  stage.addEventListener("click", flip);
  stage.addEventListener("mouseenter", function(){ if (!flipLock) stage.classList.add("flipped"); });
  stage.addEventListener("mouseleave", function(){ stage.classList.remove("flipped"); });

  /* ═══ 页面切换 ═══ */
  var wipe = $("#wipe");
  var pages = {
    home: $("#page-home"), works: $("#page-works"), work: $("#page-work"),
    gallery: $("#page-gallery"), apps: $("#page-apps"), bili: $("#page-bili"), steam: $("#page-steam"), guest: $("#page-guest")
  };
  var navBtns = $$(".nav button");
  var current = "home";
  var switching = false;
  var pendingPage = null;

  function setActive(key){
    $$(".page").forEach(function(p){ p.classList.remove("active"); });
    if (pages[key]) pages[key].classList.add("active");
    // 作品详情页属于"作品"这一栏，导航高亮要跟着走
    var navKey = (key === "work") ? "works" : key;
    navBtns.forEach(function(b){ b.classList.toggle("active", b.dataset.go === navKey); });
    current = key;
    // 告诉 CSS（和 assets/js/danmaku.js）现在在哪一页：
    // 弹幕只在首页显示，靠这个属性收敛。
    document.body.setAttribute("data-page", key);
    window.scrollTo(0, 0);
    // 切到作品页时刷新一次 —— 保证后台新加的作品马上可见，
    // 也顺带同步最新的点赞/评论数。
    if (key === "works" && window.__zfsnLoadGallery) window.__zfsnLoadGallery();
    if (key === "steam"){ loadSteamData(); loadXboxData(); }
    if (key === "bili") loadBiliData();
    /* 切页广播：独立模块（如相册）靠它知道自己什么时候真的可见了，
       好重新拉一次数据 —— 不然在作品页输过 PIN，进相册还得再输一遍。 */
    try { document.dispatchEvent(new CustomEvent("zfsn:page", { detail: { page: key } })); } catch (_) {}
    // 切到留言页时补判折叠 ——
    // ⚠ 留言数据在页面启动时就加载好了，但那一刻 #guest 还是 display:none，
    //   markClamped 里的测量值全是 0（scrollHeight/clientHeight 都为 0），
    //   `0 > 0+4` 为假 → **该折叠的长留言反而没折叠**。
    //   页面一旦可见，测量才有意义，所以切页时再判一次。
    //   markClamped 幂等（__clampChecked），重复调用无害。
    if (key === "guest" && window.__zfsnRemarkClamped) window.__zfsnRemarkClamped();
    // 留言数据平时推迟到空闲帧加载；若用户提前进了留言页，立刻补拉一次，
    // 不让骨架屏干等。msgRequested 防止与空闲加载重复请求。
    if (key === "guest" && !msgRequested) loadMessages();
    countView(key);
  }

  /* ═══ 访问上报（第一方统计）═══
   * 关键约束：**绝不能影响页面切换的观感**。
   * 所以：
   *   · 不 await，不阻塞任何流程
   *   · 失败静默（统计失败不该弹错误给用户）
   *   · 同一路径在同一会话里只报一次 —— 用户来回切页面不该刷高 PV
   *   · 用 sessionStorage 记住已报路径；隐私模式下不可用时退化为每次上报
   *
   * 为什么前端上报而不是服务端统计：
   *   本站是单页应用，所有页面共用一个 URL（`/`），
   *   服务端只能看到「有人访问了 /」，区分不出他看的是首页还是作品页。
   *   只有前端知道用户实际停在哪一屏，所以上报必须由前端发起。
   */
  var PV_KEY = "zfsn_pv_reported";

  function countView(key){
    if (!key || key === "work" && !window.__zfsnWorkId) return;

    var view = key;
    // work 页要带作品 ID，否则统计不出「哪件作品被看得多」
    var workId = (key === "work") ? window.__zfsnWorkId : "";

    // 会话内去重。把 workId 拼进去，这样同一会话看多个不同作品都会各计一次
    var tag = view + (workId ? ":" + workId : "");
    try {
      var done = JSON.parse(sessionStorage.getItem(PV_KEY) || "[]");
      if (done.indexOf(tag) >= 0) return;
      done.push(tag);
      sessionStorage.setItem(PV_KEY, JSON.stringify(done));
    } catch (e) { /* 隐私模式：不记，照常上报 */ }

    // 必须把上报放到「后端地址已探测完成」之后 ——
    // 直接 fetch("/api/pv") 在 CF 静态站上会打到静态资源层（404），
    // api() 内部会先 ensure 探测结果，这里复用它。
    api("/api/pv", {
      method: "POST",
      body: JSON.stringify({ view: view, workId: workId })
    }).catch(function(){ /* 静默 */ });
  }

  /* 给动画等待加超时兜底：标签页隐藏时 WAAPI 动画会被暂停，.finished 永远
   * 不 resolve —— 旧版 go() 会因此永久卡在 switching=true，之后所有导航全部
   * 失效（用户点了链接马上切后台就可能踩中）。这里用「动画完成 OR 超时」竞速，
   * 超时略长于动画时长，正常情况下动画先完成，观感不变；异常时也能继续切页。 */
  function animDone(anim, ms){
    return Promise.race([
      anim.finished.catch(function(){}),
      new Promise(function(res){ setTimeout(res, ms); })
    ]);
  }

  async function go(key){
    if (!pages[key]) return;
    if (switching){ pendingPage = key; return; }
    if (key === current) return;
    switching = true;
    var previous = pages[current];
    var animated = !reduce && document.documentElement.dataset.motion !== "off" && previous && previous.animate;
    try {
      document.body.dataset.switching = "true";
      if (animated) {
        wipe.classList.add("on");
        await animDone(previous.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translate3d(0,-7px,0)'}],
          {duration:110,easing:'cubic-bezier(.4,0,1,1)'}), 400);
      }
      setActive(key);
      if (animated && document.documentElement.dataset.motion !== "off") {
        await animDone(pages[key].animate([{opacity:0,transform:'translate3d(0,14px,0)'},{opacity:1,transform:'none'}],
          {duration:280,easing:'cubic-bezier(.16,1,.3,1)'}), 600);
      }
    } finally {
      wipe.classList.remove("on");
      delete document.body.dataset.switching;
      document.body.classList.remove("locked");
      switching = false;
      var next = pendingPage; pendingPage = null;
      if (next && next !== current) go(next);
    }
  }

  function navigate(key){ if (!pages[key]) return; syncHash(key); go(key); }

  /* ═══ 地址栏同步 ═══
   * 以前只有「作品详情」会写 hash，普通页面切换完全不动地址栏。
   * 于是只要点过一次作品页（hash 变成 #works）再回首页，hash 还留着，
   * 一刷新就又被路由回作品页 —— 首页成了"刷不过去的坑"。
   * 现在每次点导航都把 hash 对齐到页面 key：首页就是 #home。
   * 用 replaceState 而不是 location.hash：不产生历史记录、不触发 hashchange，
   * 连点十次导航也不会污染浏览器的后退按钮。
   * 首次直接打开站点（hash 为空）不动地址栏，保持链接干净。
   */
  function syncHash(key){
    if (key === "work") return;   // 作品详情是 #work/<id>，由 __zfsnOpenWork 单独写
    var want = "#" + key;
    if (location.hash === want) return;
    try {
      history.replaceState(null, "", location.pathname + location.search + want);
    } catch (e) {
      location.hash = key;        // file:// 之类限制了 replaceState 时退化
    }
  }

  navBtns.forEach(function(b){ b.addEventListener("click", function(){ navigate(b.dataset.go); }); });
  $(".topbar .mark").addEventListener("click", function(){ navigate("home"); });

  $$(".profile-actions a[data-go], .game-main-menu a[data-go]").forEach(function(link){
    link.addEventListener("click", function(e){ e.preventDefault(); navigate(link.dataset.go); });
  });

  $(".game-main-menu").addEventListener("keydown", function(event){
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    var links = $$(".game-main-menu a");
    var index = links.indexOf(document.activeElement);
    links[(index + (event.key === "ArrowDown" ? 1 : -1) + links.length) % links.length].focus();
  });
  // 首页三平台概览卡 → 点击跳转到对应页面
  $$(".hs-card").forEach(function(c){
    c.addEventListener("click", function(){ navigate(c.dataset.go); });
  });

  /* ═══ 地址栏路由（作品详情可分享）═══
   * #work/<id>    → 打开该作品详情页
   * 其它 / 空     → 普通页面切换
   *
   * 用 hash 而不是 history.pushState：静态站部署在任意子目录下都不用改
   * 服务器配置，刷新也不会 404。
   */
  function openWorkById(id){
    if (!id) return;
    if (current === "work" && window.__zfsnWorkId === id) return;
    go("work");
    if (window.__zfsnLoadWork) window.__zfsnLoadWork(id);
  }

  function routeFromHash(){
    var h = (location.hash || "").replace(/^#/, "");
    var m = h.match(/^work\/([a-f0-9]+)$/i);
    if (m) { openWorkById(m[1]); return; }
    if (pages[h]) { go(h); return; }
    syncHash("home");
    go("home");
  }

  window.__zfsnOpenWork = function(id){
    // 写进地址栏，这样复制出去的链接别人打开就是同一件作品
    if (("#work/" + id) !== location.hash){
      try { location.hash = "work/" + id; return; }   // hashchange 会接手
      catch (e) {}
    }
    openWorkById(id);
  };

  window.addEventListener("hashchange", routeFromHash);

  /* ═══ 顶栏滚动状态 ═══
   * 滚过一定距离后给 .topbar 加 .scrolled：背景变实、内边距收缩、加下边框。
   *
   * 为什么不用 `window.addEventListener("scroll")`：
   *   scroll 事件在主线程上触发，滚动过程中每帧都可能回调一次，
   *   里面再读 scrollTop 就会引起强制同步布局（layout thrashing）——
   *   在低端机上这个开销肉眼可见。
   *   IntersectionObserver 把判断交给浏览器合成线程，JS 只在
   *   「哨兵元素跨过阈值」时被叫醒一次，滚动过程中零开销。
   *
   * 哨兵是一个插在页面最顶部的空 div（高度 1px），它滚出视口
   * 就说明用户已经滚了一段距离。
   */
  (function initTopbarScroll(){
    var bar = $(".topbar");
    if (!bar) return;
    // 哨兵：绝对定位在文档最顶，不占布局高度
    var sentinel = document.createElement("div");
    sentinel.setAttribute("aria-hidden", "true");
    sentinel.style.cssText =
      "position:absolute;top:0;left:0;width:1px;height:90px;pointer-events:none;visibility:hidden";
    document.body.appendChild(sentinel);
    new IntersectionObserver(function(entries){
      // isIntersecting=false → 哨兵滚出视口 → 已滚过 90px
      bar.classList.toggle("scrolled", !entries[0].isIntersecting);
    }, { threshold: 0 }).observe(sentinel);
  })();

  window.__zfsnApplyRoute = function(){
    var h = (location.hash || "").replace(/^#/, "");
    var m = h.match(/^work\/([a-f0-9]+)$/i);
    if (m){
      setActive("work");
      if (window.__zfsnLoadWork) window.__zfsnLoadWork(m[1]);
      return;
    }
    if (pages[h]) setActive(h);
  };

  /* ═══ 作品展示墙 ═══
   * 数据来源：后端 /api/works（后台「作品管理」里添加的）。
   * 没有作品时显示空状态，**不再**用演示数据冒充真实作品。
   */
  var gallery = $("#gallery");

  /* ── 轻量提示条（点赞失败等场景用） ── */
  var _toastTimer = null;
  function toast(msg, isErr){
    var el = $("#ztoast");
    if (!el){
      el = document.createElement("div");
      el.id = "ztoast";
      el.className = "ztoast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = "ztoast on" + (isErr ? " err" : "");
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(function(){ el.className = "ztoast"; }, 2600);
  }

  // 没有图片时用本地生成的 SVG 渐变图占位
  var WPAL = [
    ["#22d3ee", "#04222c"], ["#39d5ff", "#04141d"], ["#67e8f9", "#062432"],
    ["#c9cdd9", "#0d0d14"], ["#a855f7", "#120424"], ["#0ea5e9", "#03121f"],
    ["#3fd63f", "#04160a"], ["#ffb547", "#1f1103"]
  ];
  function grad(c1, c2){
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/>' +
      '</linearGradient>' +
      '<radialGradient id="r" cx=".72" cy=".24" r=".75">' +
      '<stop offset="0" stop-color="' + c1 + '" stop-opacity=".85"/>' +
      '<stop offset="1" stop-color="' + c1 + '" stop-opacity="0"/></radialGradient></defs>' +
      '<rect width="480" height="600" fill="' + c2 + '"/>' +
      '<rect width="480" height="600" fill="url(#g)" opacity=".55"/>' +
      '<rect width="480" height="600" fill="url(#r)"/>' +
      '<g fill="none" stroke="rgba(255,255,255,.18)" stroke-width="1">' +
      '<circle cx="340" cy="180" r="86"/><circle cx="340" cy="180" r="132" stroke-dasharray="3 7"/>' +
      '<path d="M0 470 Q120 400 240 455 T480 420"/><path d="M0 520 Q140 455 250 505 T480 470"/>' +
      '</g></svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }
  function placeholder(i){ var c = WPAL[i % WPAL.length]; return grad(c[0], c[1]); }

  /* ═══ 图片渐进加载（blur-up）═══
   *
   * 要解决的问题：作品图是**用户上传的原图**，单张可能一两百 KB。
   * 在弱网或首次访问时，卡片位置会先空着，图片到达后「啪」地跳出来 ——
   * 观感上很生硬，且如果图还没下载完就撑开了高度，还会引起布局跳动。
   *
   * 做法（不依赖任何后端能力，纯前端）：
   *   ① 先用一张**几 KB 的 SVG 渐变**当 src —— 网络代价接近 0，
   *      但足以让容器立刻有色块，不出现空白
   *   ② 图片元素带 .pimg 类 → CSS 给它 blur(14px) + 轻微放大
   *   ③ 真实图片用 new Image() 在后台预载（**不**占用可见 <img> 的 src，
   *      所以不会打断占位图的显示，也不会有半截图的撕裂感）
   *   ④ 真图 onload → 换 src、加 .pimg-on → CSS 过渡到清晰状态
   *   ⑤ 预载失败（比如图片被删了）→ 保留占位图，不显示破图
   *
   * 为什么不用后端生成 LQIP / 缩略图：
   *   本站图片走 Cloudflare 静态资源层直出，没有图片处理 Worker。
   *   引入图片处理管线（Cloudflare Images 等）要额外计费，
   *   而这个「渐变占位 + 淡入」的方案零成本，80% 的观感收益已经拿到。
   *
   * 与 loading="lazy" 的关系：保留 lazy。浏览器会先渲染 data: URI 占位
   * （不算网络请求），把真图请求推迟到接近视口时才发 —— 两者不冲突。
   */
  function blurUp(imgEl, realSrc, paletteIdx){
    if (!imgEl) return;
    // 记录调色板位次，供 CSS 里的降级兜底（无 JS 时仍是可看的渐变色块）
    imgEl.setAttribute("data-pi", String(paletteIdx | 0));
    imgEl.classList.add("pimg");
    imgEl.src = placeholder(paletteIdx);

    var real = new Image();
    var started = false;
    function startReal(){
      if (started) return;
      started = true;
      real.src = realSrc;
    }
    // 解码在后台线程做，避免图片一到达就在主线程解码造成掉帧
    if ("decode" in real) {
      real.decoding = "async";
    }
    real.onload = function(){
      imgEl.src = realSrc;
      // 写回真实宽高 —— 防 CLS，与 fillNaturalSize 同一套思路
      if (real.naturalWidth && real.naturalHeight){
        imgEl.setAttribute("width", real.naturalWidth);
        imgEl.setAttribute("height", real.naturalHeight);
      }
      // 下一帧再加 class，保证 transition 真的被触发（同一帧内改 src 又改
      // class 的话，浏览器可能合并成一次样式计算，过渡会丢失）
      requestAnimationFrame(function(){
        requestAnimationFrame(function(){ imgEl.classList.add("pimg-on"); });
      });
    };
    real.onerror = function(){
      // 真图挂了：留在占位图上，并标记出来便于排查
      imgEl.setAttribute("data-perr", "1");
    };
    /* 只在图片接近视口时才发真图请求。
     * 2026-12-06：以前这里直接 real.src = realSrc，虽然 <img> 有
     * loading="lazy"，但 new Image() 不受它约束 —— 首页会把作品页、
     * 游戏页里所有不可见的图也一起下完（实测约 2MB）。改成
     * IntersectionObserver 后，隐藏页面里的图不会在首屏发请求；
     * 页面切过去、卡片进入视口时再加载。 */
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function(entries){
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          io.disconnect();
          startReal();
          return;
        }
      }, { rootMargin: "400px 0px" });
      io.observe(imgEl);
    } else {
      startReal();
    }
  }


  /**
   * 把图片的真实像素宽高写回 width/height 属性（用于防 CLS）。
   *
   * 为什么需要：CSS 里的 aspect-ratio 只能处理「宽高比固定」的容器。
   * 作品大图、灯箱大图是用户上传的，宽高比什么都有，没法在 CSS 里写死。
   * 而一旦 <img> 带了 width/height 属性，浏览器在图片字节到达前就能
   * 按 width:100% + height:auto 推出占位高度 —— 图片解码后不产生跳动。
   *
   * 两类情况都要处理：
   *   · 已缓存/已解码 → naturalWidth 立即有值，直接写
   *   · 首次加载 → 立刻写不了，挂 load 事件，加载完再写
   */
  function fillNaturalSize(img){
    if (!img) return;
    function apply(){
      var w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return;
      // 只在缺失时写，避免覆盖 HTML 里已给出的正确值
      if (!img.getAttribute("width")) img.setAttribute("width", w);
      if (!img.getAttribute("height")) img.setAttribute("height", h);
    }
    if (img.complete && img.naturalWidth) apply();
    else img.addEventListener("load", apply, { once: true });
  }

  /** 单张图片路径归一化（兼容后台可能填的绝对路径） */
  function imgPath(p, i){
    var src = String(p || "").trim().replace(/\\/g, "/");
    // 把 D:\ZFSNwebsite\assets\xx.jpg → assets/xx.jpg
    var m = src.match(/[\\/]ZFSNwebsite[\\/](.+)$/i);
    if (m) src = m[1].replace(/\\/g, "/");
    if (!src) return placeholder(i || 0);
    // KV images belong to the API host, not the local IIS static directory.
    if (/^\/?(?:media\/|api\/media\/)/i.test(src)) return mediaUrl(src);
    return src;
  }

  // 作品图片路径兼容：后台可能填绝对路径（D:\...），浏览器无法直接加载，
  // 这里自动转换成站点内的相对路径。
  function workImg(w, i){
    return imgPath(w.cover, i);
  }

  /* AVIF 择优加载（<picture> 降级链）。
     ────────────────────────────────────────────────────────────
     背景：图片主文件保留了原扩展名（.jpg/.png），内容其实已是 WebP。
     对**首屏与详情页大图**额外产出了同名 .avif 副本（省约 40% 体积）。
     浏览器支持 AVIF 就下更小的那份，不支持（如 Safari < 16.4）自动回落主文件。

     为什么用 <picture> 而不是直接改 img.src：
       <picture><source> 是浏览器**原生**的择优机制 —— 它在解析 HTML 时
       就决定下载哪个候选，不需要 JS 先探测再换 URL（那样会多一次请求）。
       而且与现有 blurUp() 零冲突：实测 img.src 被 blurUp 换成占位图后，
       浏览器依旧按 <source> 选 currentSrc（详见 docs/avif-evaluation.md）。

     用法：把 `<img …>` 换成 pictureHtml(url, imgAttrsHtml)。
       原图路径经 imgPath 归一化后可能仍是 data: URI（占位）或绝对 URL，
       这两种情况**不产 AVIF**，直接原样返回 <img>，避免拼出无效 srcset。

     ⚠⚠ 只对**确实存在 .avif 副本**的目录开候选（见 avifCandidate 的白名单）。
       不能对没有副本的目录也包 <picture> —— 因为 <picture> 的降级语义是
       「**类型/条件不匹配**时跳过 <source>」，**不是**「加载失败后回主文件」。
       实测：把 .avif 请求全改成网络失败（BlockedByClient）后，浏览器
       停在 currentSrc=.avif 且 naturalWidth=0，直接破图，**不会回落**。
       所以「文件不存在 / MIME 不对」= 用户看到破图，必须在源头杜绝。
       （真正不支持 AVIF 的老浏览器是另一回事：它会在解析阶段就跳过
         <source>，压根不发请求，那条链路是安全的。） */
  function avifCandidate(url){
    // ⚠ 只对**仓库内**的静态图片（assets/ 开头）生成候选。
    //   后端媒体路径（media/... 走 API_BASE 拼前缀）没有 .avif 副本，
    //   若也拼一个出来，浏览器会发一次注定 404 的请求再回落 ——
    //   实测第一件作品的封面就是 media/works/image/xxx.jpg，
    //   曾被错拼成 .avif 造成无用请求（transferSize 仅 309B 的 404）。
    if (!url || /^(data:|blob:)/i.test(url)) return null;
    // 只认「已生成 .avif 副本」的目录。目前只有 assets/works/ 有，
    // 其他目录（bili / xbox / steam / 头像）没有 —— 若也拼出候选，
    // 就是一次注定 404 的请求。将来扩展目录时，这里加白名单即可。
    if (url.indexOf("assets/works/") !== 0) return null;
    var m = /^(.*)\.(jpe?g|png|webp)$/i.exec(url);
    if (!m) return null;
    return m[1] + ".avif";
  }

  /** 把 <img> 包进 <picture>（带 AVIF 候选）。
   *  attrs 是拼好的 <img> 属性串（不含 src），src 单独传。
   *  不满足条件时退回普通 <img>，行为与改造前完全一致。
   *
   *  ── 为什么要挂 onerror 兜底 ──────────────────────────────
   *  <picture> 只在「类型不匹配」时跳过 <source>；若浏览器**支持** AVIF
   *  但文件缺失 / MIME 不对 / 网络失败，它**不会**回主文件，而是直接破图。
   *  实测已复现（见 docs/avif-evaluation.md 的降级链实测）。
   *
   *  兜底做法：img 解出来的图若失败（naturalWidth 仍为 0），就摘掉同级的
   *  <source> 并把 src 重新指回主文件 —— 此时浏览器只能选主文件，成功加载。
   *  只在真的出错时才多一次请求，正常路径零开销。 */
  function pictureHtml(src, attrs){
    var avif = avifCandidate(src);
    if (!avif) return '<img src="' + esc(src) + '" ' + attrs + '>';
    return '<picture>' +
             '<source type="image/avif" srcset="' + esc(avif) + '">' +
             '<img src="' + esc(src) + '" ' + attrs +
               ' onerror="__zfsnAvifFallback(this)"' +
             '>' +
           '</picture>';
  }

  /** AVIF 候选加载失败时的兜底：摘掉 <source>，强制回落主文件。
   *  全局暴露（HTML 属性里调用），幂等 —— 第二次失败不再处理，避免死循环。 */
  window.__zfsnAvifFallback = function(img){
    if (!img || img.__avifFb) return;
    img.__avifFb = 1;
    var pic = img.parentElement;
    if (pic && pic.tagName === "PICTURE") {
      var srcs = pic.querySelectorAll("source");
      for (var i = 0; i < srcs.length; i++) {
        if ((srcs[i].getAttribute("type") || "").indexOf("avif") >= 0) srcs[i].remove();
      }
    }
    var real = img.getAttribute("src");     // 主文件（.jpg/.png）
    if (real) {
      img.removeAttribute("src");
      img.setAttribute("src", real);        // 重新触发一次选择，这次只剩主文件
    }
  };

  /** 封面 / 海报 / 缩略图加载失败时的兜底（全局暴露，HTML onerror 属性调用）。
   *  做法：给 img 的父容器加 `.cover-fb`，隐藏破图图标；容器比例沿用各卡片
   *  自身的 aspect-ratio，不塌陷；占位文字取自 img 的 data-fb-label
   *  （Steam/Xbox 取游戏名前两字，B站取「B站视频」）。幂等：第二次失败不再处理。 */
  window.__zfsnCoverFallback = function(img){
    if (!img || img.__coverFb) return;
    img.__coverFb = 1;
    var box = img.parentElement;
    if (!box) return;
    box.classList.add("cover-fb");
    img.style.display = "none";
    var label = box.querySelector(".cover-fb-label");
    if (!label) {
      label = document.createElement("span");
      label.className = "cover-fb-label";
      box.appendChild(label);
    }
    label.textContent = img.getAttribute("data-fb-label") || "";
  };

  /** Resolve Worker/KV media paths against the selected API origin.
   * API responses may contain root-relative, relative or already absolute URLs.
   */
  function mediaUrl(rel){
    var s = String(rel || "").trim().replace(/\\/g, "/");
    if (!s) return "";
    if (/^(https?:|data:|blob:|\/\/)/i.test(s)) return s;
    var base = MEDIA_BASE || (typeof API_BASE === "string" ? API_BASE : "");
    return base + "/" + s.replace(/^\/+/, "");
  }

  /** 下载地址：走 /api/download/:workId/:idx，能保留原始文件名 */
  function dlUrl(workId, idx){
    var b = (typeof API_BASE === "string" && API_BASE) ? API_BASE : "";
    return b + "/api/download/" + workId + "/" + idx;
  }

  /** 字节数 → 人类可读 */
  function fmtSize(n){
    var b = Number(n) || 0;
    if (b < 1024) return b + " B";
    if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
    if (b < 1073741824) return (b / 1048576).toFixed(1) + " MB";
    return (b / 1073741824).toFixed(2) + " GB";
  }

  /** 从文件名里取一个用于图标的小标签（ZIP / PDF / PSD …） */
  function fileTag(name){
    var m = String(name || "").match(/\.([a-z0-9]{1,6})$/i);
    return m ? m[1].toUpperCase().slice(0, 4) : "FILE";
  }

  var ICON_HEART = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 1 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
  var ICON_CHAT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
  var ICON_VIDEO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<rect x="2" y="5" width="14" height="14" rx="2"/><path d="M22 8l-6 4 6 4V8z"/></svg>';
  var ICON_PICS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/>' +
    '<path d="M21 15l-5-5L5 21"/></svg>';
  var ICON_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>';
  var ICON_SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>' +
    '<path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>';

  /** 拉取作品列表并渲染（本地缓存秒开，后台静默刷新） */
  function loadGallery(){
    // 缓存先出图：30 天内再次进入作品页不必等接口往返。
    var cached = dataCacheGet("works");
    if (cached && Array.isArray(cached.items)){
      GALLERY_CACHE = cached.items;
      buildTagBar(GALLERY_CACHE);
      gApplyFilter();
    }
    // 统一走 api()：它内部会先确保后端地址已探测出来，
    // 不会出现"探测还没完成就发请求"的竞态。
    api("/api/works").then(function(d){
      if (d && Array.isArray(d.items)) dataCacheSet("works", d);
      GALLERY_CACHE = (d && d.items) || [];
      buildTagBar(GALLERY_CACHE);
      gApplyFilter();
    }).catch(function(e){
      // 有缓存时后台刷新失败就保留旧数据，不把已渲染的作品墙覆盖成错误页。
      if (cached && Array.isArray(cached.items)) return;
      // 作品墙是多列布局，占满宽度要用 column-span（不能用 grid-column）
      gallery.innerHTML = '<div class="wcmt-empty" style="column-span:all">' +
        '<div>作品加载失败：' + esc(e.message || "未知错误") + '</div>' +
        '<button type="button" class="data-refresh" id="works-retry">↻ 重试</button></div>';
      var retry = gallery.querySelector("#works-retry");
      if (retry) retry.addEventListener("click", loadGallery);
    });
  }

  /* ═══ 私密作品文件夹 ═══
   *
   * 安全模型（改代码前务必读一遍）：
   *   · 私密作品**不在** GET /api/works 的返回里，服务端 SQL 就带 private = 0。
   *     前端这里只是「显示或不显示」，不承担任何防护职责。
   *   · PIN 由服务端校验（/api/private/unlock），成功后发一张 2 小时的 HMAC 票。
   *   · 所有请求都通过 api() 自动带票，所以详情页/点赞/评论不用各自改。
   *   · 票存 sessionStorage，关标签页即失效。
   */
  function vaultEl(id){ return document.getElementById(id); }

  /** 把 VAULT 状态同步到界面上（唯一一处改 DOM 的地方，避免状态与视图打架） */
  function vaultSyncUI(){
    var box = vaultEl("vault");
    if (!box) return;
    var unlocked = !!VAULT.token;
    // 没有私密作品、也没解锁过 → 整个入口都不出现，不留空文件夹
    box.hidden = !VAULT.has && !unlocked;
    box.classList.toggle("locked", !unlocked);
    box.classList.toggle("open", unlocked && VAULT.open);

    var tip = vaultEl("vault-tip");
    if (tip){
      tip.textContent = unlocked
        ? (VAULT.open ? "点击收起" : "已解锁 · 点击展开")
        : "需要 " + PIN_LEN + " 位 PIN 才能查看";
    }
    var card = vaultEl("vault-card");
    if (card) card.setAttribute("aria-expanded", (unlocked && VAULT.open) ? "true" : "false");

    var body = vaultEl("vault-body");
    if (body) body.hidden = !(unlocked && VAULT.open);
  }

  function pinHint(text, cls){
    var p = vaultEl("pin-hint");
    if (!p) return;
    p.textContent = text || ("输入 " + PIN_LEN + " 位 PIN 进入");
    p.className = cls || "";
  }

  /** 按服务端返回的 PIN 位数重建圆点；默认 4 位，兼容旧配置 */
  function pinRenderDots(){
    var dots = vaultEl("pin-dots");
    if (!dots) return;
    var html = "";
    for (var i = 0; i < PIN_LEN; i++) html += "<i></i>";
    dots.innerHTML = html;
    dots.setAttribute("data-len", String(PIN_LEN));
    dots.setAttribute("aria-label", "已输入 0 位，共 " + PIN_LEN + " 位");
  }

  function pinPaint(){
    var dots = vaultEl("pin-dots");
    if (!dots) return;
    var items = dots.querySelectorAll("i");
    for (var i = 0; i < items.length; i++){
      items[i].classList.toggle("on", i < pinBuf.length);
    }
    dots.setAttribute("aria-label", "已输入 " + pinBuf.length + " 位，共 " + PIN_LEN + " 位");
  }

  var pinLastFocus = null;
  var pinAddedLock = false;
  /* 解锁成功后的回调：相册等模块拿它来「输完 PIN 就直接进私密文件夹」，
     没有就保持原来的行为（只解锁私密作品）。 */
  var pinDoneCb = null;

  function pinOpen(msg, onDone){
    var m = vaultEl("pinmodal");
    if (!m) return;
    pinDoneCb = typeof onDone === "function" ? onDone : null;
    pinLastFocus = document.activeElement;
    pinBuf = "";
    pinBusy = false;
    m.hidden = false;
    m.classList.remove("busy");
    var pbox = m.querySelector(".pinbox");
    if (pbox) pbox.classList.remove("shake");
    var dots = vaultEl("pin-dots");
    if (dots) dots.classList.remove("bad", "ok");
    pinPaint();
    pinHint(msg || ("输入 " + PIN_LEN + " 位 PIN 进入"), "");
    /* ★ 性能：PIN 弹层有整屏 backdrop-filter:blur，桌面端背后粒子画布
       若继续按 mousemove 重绘，浏览器每帧都要重新模糊整个屏幕，点按键就卡。
       加 body.locked 让粒子/拖尾主循环停帧，模糊结果可缓存，弹层立刻顺滑
       （手机上本来就没有 mousemove，所以不卡）。 */
    if (!document.body.classList.contains("locked")) {
      document.body.classList.add("locked");
      pinAddedLock = true;
    }
    document.body.style.overflow = "hidden";
    setTimeout(function(){
      var k = m.querySelector('.pinkey[data-key="1"]');
      if (k) k.focus();
    }, 60);
  }

  function pinClose(){
    var m = vaultEl("pinmodal");
    if (!m) return;
    m.hidden = true;
    m.classList.remove("busy");
    pinBuf = "";
    pinBusy = false;
    pinDoneCb = null;
    document.body.style.overflow = "";
    if (pinAddedLock) {
      document.body.classList.remove("locked");
      pinAddedLock = false;
    }
    if (pinLastFocus && pinLastFocus.focus){
      try { pinLastFocus.focus(); } catch (_) { /* 元素可能已被移除 */ }
    }
  }

  function pinDel(){
    if (pinBusy || !pinBuf) return;
    pinBuf = pinBuf.slice(0, -1);
    pinPaint();
  }

  function pinPress(d){
    if (pinBusy || pinBuf.length >= PIN_LEN) return;
    pinBuf += String(d);
    pinPaint();
    // 第 4 位点亮之后再提交，否则用户看不到最后一位就跳走了
    if (pinBuf.length === PIN_LEN) setTimeout(pinSubmit, 130);
  }

  function pinSubmit(){
    if (pinBusy || pinBuf.length !== PIN_LEN) return;
    pinBusy = true;
    var m = vaultEl("pinmodal");
    if (m) m.classList.add("busy");
    pinHint("正在验证…", "");
    var pin = pinBuf;   // 先存下来：后面重试要用同一个值，而 pinBuf 可能被清空

    /* 网络抖动时自动重试一次。
     * 只重试「网络类」错误 —— PIN 错误 / 限流不能重试，
     * 那只会把 15 分钟 6 次的额度更快耗光。 */
    function attempt(left){
      return api("/api/private/unlock", {
        method: "POST",
        body: JSON.stringify({ pin: pin })
      }).catch(function(e){
        var msg = (e && e.message) || "";
        if (left > 0 && /网络|再试一次|超时/.test(msg)){
          pinHint("网络有点慢，正在重试…", "");
          return new Promise(function(r){ setTimeout(r, 900); }).then(function(){
            return attempt(left - 1);
          });
        }
        throw e;
      });
    }

    attempt(1).then(function(d){
      vaultSaveTicket(d.token, d.exp);
      var dots = vaultEl("pin-dots");
      if (dots){ dots.classList.remove("bad"); dots.classList.add("ok"); }
      pinHint("解锁成功", "");
      var done = pinDoneCb;
      setTimeout(function(){
        pinClose();
        VAULT.has = true;
        VAULT.open = true;
        vaultSyncUI();
        vaultLoad();
        var box = vaultEl("vault");
        if (box) box.scrollIntoView({ behavior: "smooth", block: "start" });
        /* 回调放在后面：相册要等这张票写进 sessionStorage 之后的请求才算解锁 */
        if (done) { try { done(); } catch (_) { /* 回调出错不影响解锁结果 */ } }
      }, 360);
    }).catch(function(e){
      var msg = e.message || "验证失败";
      pinBusy = false;
      if (m) m.classList.remove("busy");
      var pbox = m ? m.querySelector(".pinbox") : null;
      if (pbox){
        pbox.classList.remove("shake");
        void pbox.offsetWidth;   // 强制重排，同一个动画才能连续触发
        pbox.classList.add("shake");
      }
      pinBuf = "";
      pinPaint();
      var dots = vaultEl("pin-dots");
      if (dots){ dots.classList.remove("ok"); dots.classList.add("bad"); }
      pinHint(msg, /过多|稍后/.test(msg) ? "wait" : "bad");
      setTimeout(function(){ if (dots) dots.classList.remove("bad"); }, 720);
    });
  }

  /** 拉私密作品并渲染到文件夹里 */
  function vaultLoad(){
    if (!VAULT.token) return;
    var box = vaultEl("vault-gallery");
    if (box) box.innerHTML = '<div class="wcmt-empty" style="column-span:all">正在打开私密文件夹…</div>';

    api("/api/private/works").then(function(d){
      VAULT.items = (d && d.items) || [];
      vaultRender(VAULT.items);
    }).catch(function(e){
      var msg = e.message || "加载失败";
      // 票过期（改过 PIN 或超 2 小时）→ 重新上锁并让用户再输一次
      if (/PIN|解锁/.test(msg)){
        vaultSaveTicket("", 0);
        VAULT.open = false;
        VAULT.items = [];
        if (box) box.innerHTML = "";
        vaultSyncUI();
        pinOpen("解锁已过期，请重新输入 PIN");
        return;
      }
      if (box){
        box.innerHTML = '<div class="wcmt-empty" style="column-span:all">' +
          '私密作品加载失败：' + esc(msg) + '</div>';
      }
    });
  }

  function vaultRender(list){
    var box = vaultEl("vault-gallery");
    if (!box) return;
    if (!list.length){
      box.innerHTML = '<div class="wcmt-empty" style="column-span:all">私密文件夹里还没有作品</div>';
      return;
    }
    box.innerHTML = "";
    list.forEach(function(w, i){
      var el = document.createElement("div");
      el.className = "gitem reveal" + (w.cover ? "" : " gitem-txt");
      el.style.animationDelay = (i * 0.06) + "s";
      var img = workImg(w, i);
      el.innerHTML =
        '<span class="pill">' + (w.tag ? esc(w.tag) : "私密") + '</span>' +
        (w.cover
          ? pictureHtml(img, 'alt="' + esc(w.title) + '" loading="lazy" decoding="async"')
          : '') +
        '<div class="gmeta">' +
          badgeHtml(w) +
          '<div class="gt">' + esc(w.title) + '</div>' +
          (w.desc ? '<div class="gs">' + esc(WorkMarkdown.summary(w.desc)) + '</div>' : '') +
        '</div>';

      var _imgEl = el.querySelector("img");
      if (_imgEl) blurUp(_imgEl, img, i);

      el.addEventListener("click", function(){
        if (window.__zfsnOpenWork) window.__zfsnOpenWork(w.id);
      });
      box.appendChild(el);
    });
  }

  /** 问服务端：这个站有没有私密作品、我这张票还有效吗 */
  function vaultInit(){
    vaultLoadTicket();
    api("/api/private/meta").then(function(d){
      var n = Number(d && d.length);
      PIN_LEN = [4, 6, 8].indexOf(n) >= 0 ? n : 4;
      pinRenderDots();
      VAULT.has = !!(d && d.has);
      // 以服务端为准：票被改 PIN 作废时，本地不能还显示「已解锁」
      if (VAULT.token && d && d.unlocked === false) vaultSaveTicket("", 0);
      vaultSyncUI();
      if (VAULT.token && VAULT.open) vaultLoad();
    }).catch(function(){
      // 拿不到状态就不显示入口 —— 别给一个点了只会报错的按钮
      vaultSyncUI();
    });
  }

  (function initVault(){
    var card = vaultEl("vault-card");
    if (card){
      card.addEventListener("click", function(){
        if (!VAULT.token){ pinOpen(); return; }
        VAULT.open = !VAULT.open;
        vaultSyncUI();
        if (VAULT.open && !VAULT.items.length) vaultLoad();
      });
    }

    var modal = vaultEl("pinmodal");
    if (modal){
      modal.addEventListener("click", function(e){
        if (e.target.closest("[data-key]")){
          pinPress(e.target.closest("[data-key]").getAttribute("data-key"));
          return;
        }
        if (e.target.closest("#pin-del")){ pinDel(); return; }
        if (e.target.id === "pin-mask" || e.target.closest("#pin-close")) pinClose();
      });

      // 物理键盘也要能用：数字键直接输入，退格删除，Esc 关闭
      document.addEventListener("keydown", function(e){
        if (modal.hidden) return;
        if (e.key === "Escape"){ pinClose(); return; }
        if (e.key === "Backspace"){ e.preventDefault(); pinDel(); return; }
        if (/^[0-9]$/.test(e.key)){ e.preventDefault(); pinPress(e.key); }
      });
    }

    // 延迟探测：首屏会同时打 6~8 个接口，这条链路对并发很敏感
    // （详见 fetchRetry 上方的注释），没必要在最挤的时候再挤一个进去。
    setTimeout(vaultInit, 1000);
  })();

  /* ═══ 作品筛选（搜索 + 标签）═══
   *
   * 全部在前端做。作品列表本来就是一次性拉全量的（/api/works 返回完整数组），
   * 所以筛选只是对内存里的数组做 filter —— 不发请求、不闪加载态，
   * 输入时逐字符过滤也不会卡。
   *
   * 两个条件是**与**关系：选了标签「绘画」再搜「猫」，
   * 得到的是「既属于绘画、又匹配猫」的作品。
   *
   * ⚠ 命名必须带 g 前缀：本文件所有代码同处一个 IIFE 作用域，
   *   而函数声明会提升、**同名者后者覆盖前者**。Steam 页那套游戏筛选
   *   也叫 applyFilter()（见下方 steam 区块），若两者同名，
   *   整个作品墙筛选会被静默替换成游戏筛选 —— 表现为「搜索/标签全无反应」，
   *   且不报任何错。改名前踩过这个坑。
   */
  var GALLERY_CACHE = [];   // 全量作品（声明提前到 loadGallery 之前用）
  var gFilterTag = "";      // 当前选中的标签，空串 = 全部
  var gFilterText = "";     // 当前搜索词（已转小写）

  /** 某作品是否命中当前筛选条件 */
  function gMatchWork(w){
    if (gFilterTag && String(w.tag || "") !== gFilterTag) return false;
    if (!gFilterText) return true;
    // 标题 / 标签 / 描述 三个字段一起匹配 —— 用户搜「pvz」时
    // 可能作品标题里没有，但描述里提到了
    var hay = [w.title, w.tag, w.desc]
      .map(function(s){ return String(s || "").toLowerCase(); })
      .join("\n");
    return hay.indexOf(gFilterText) >= 0;
  }

  /** 应用筛选并渲染（注意：不要命名成 applyFilter，会撞车游戏筛选） */
  function gApplyFilter(){
    var list = GALLERY_CACHE.filter(gMatchWork);
    // 两个视图共用同一份筛选结果 —— 切换视图不该丢筛选条件，
    // 也不该重新请求后端。哪个显示由 gView 决定。
    if (gView === "timeline"){
      renderTimeline(list);
    } else {
      renderGallery(list);
    }
    gUpdateCount(list.length, GALLERY_CACHE.length);
  }

  /* ═══ 视图切换（作品墙 / 时间线）═══ */
  var gView = "wall";     // "wall" | "timeline"

  /** 切换视图：只切显隐，不重拉数据 */
  function gSetView(v){
    if (v !== "wall" && v !== "timeline") v = "wall";
    if (v === gView) return;
    gView = v;

    var wall = $("#gallery"), tl = $("#gtimeline");
    if (wall) wall.hidden = (v !== "wall");
    if (tl) tl.hidden = (v !== "timeline");

    $$(".gviewbtn").forEach(function(b){
      var on = b.getAttribute("data-view") === v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });

    gApplyFilter();
  }

  /** 虚拟滚动占位：作品少于这个数就一次性渲染完 */
  var TL_BATCH = 80;

  /**
   * 时间线渲染：按 年 → 月 分组，组内按时间倒序。
   *
   * 时间字段用哪个？作品有两个：
   *   ts   —— 毫秒时间戳，可靠但不可读
   *   time —— 后端给的格式化字符串（如 "2026-10-02 03:33"）
   * 分组的依据必须是可解析的时间。优先 ts（数值最稳），
   * ts 缺失时退回解析 time 字符串。两者都没有的作品归到"更早"一组，
   * 而不是丢掉 —— 宁可归错组也不能让作品凭空消失。
   */
  function renderTimeline(list){
    var box = $("#gtimeline");
    if (!box) return;

    if (!list.length){
      box.innerHTML = '<div class="gempty">' +
        '<div class="big">🔍</div>' +
        (gFilterTag || gFilterText
          ? '没有匹配的作品<br>试试换个关键词，或点上面的「全部」清除筛选'
          : '还没有作品') +
        '</div>';
      return;
    }

    // 解析出时间戳
    var rows = list.map(function(w){
      var t = Number(w.ts) || 0;
      if (!t && w.time){
        // "2026-10-02 03:33" → iOS Safari 对带空格的格式解析不稳，
        // 换成 ISO 风格的 T 分隔，并补上时区（按本地时区理解）
        var d = new Date(String(w.time).replace(" ", "T"));
        if (!isNaN(d.getTime())) t = d.getTime();
      }
      return { w: w, t: t };
    });

    // 时间倒序（新的在上）。ts 为 0 的（没时间）沉到最后。
    rows.sort(function(a, b){ return b.t - a.t; });

    var html = "";
    var lastYear = null, lastMon = null;
    var shown = 0;

    rows.forEach(function(r){
      var w = r.w;
      var d = r.t ? new Date(r.t) : null;
      var y = d ? d.getFullYear() : "更早";
      var m = d ? (d.getMonth() + 1) : null;

      if (shown >= TL_BATCH){
        return;   // 超过批量的先不渲染（下方统一给"加载更多"）
      }

      if (y !== lastYear){
        html += '<div class="gtl-year">' + esc(String(y)) + '</div>';
        lastYear = y; lastMon = null;
      }
      if (m !== null && m !== lastMon){
        html += '<div class="gtl-mon">' + m + ' 月</div>';
        lastMon = m;
      }

      var dateTxt = d
        ? (m + "月" + d.getDate() + "日 " +
           String(d.getHours()).padStart(2, "0") + ":" +
           String(d.getMinutes()).padStart(2, "0"))
        : "时间未知";

      html +=
        '<div class="gtl-item' + (w.cover ? '' : ' gtl-notxt') + '" data-id="' + esc(w.id) + '" role="link" tabindex="0">' +
          // 无图作品：不放占位缩略图（同作品墙的处理，见上面 .gitem-txt 的注释）
          (w.cover
            ? '<div class="gtl-thumb"><img src="' + esc(workImg(w, 0)) +
              '" alt="' + esc(w.title) + '" loading="lazy"></div>'
            : '') +
          '<div class="gtl-body">' +
            '<div class="gtl-t">' + esc(w.title) + '</div>' +
            '<div class="gtl-d">' +
              (w.tag ? '<span class="tag">' + esc(w.tag) + '</span>' : '') +
              (w.likes ? '<span>♥ ' + w.likes + '</span>' : '') +
              (w.comments ? '<span>💬 ' + w.comments + '</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="gtl-date">' + esc(dateTxt) + '</div>' +
        '</div>';
      shown++;
    });

    box.innerHTML = html;

    // 点击 → 进详情页
    box.querySelectorAll(".gtl-item").forEach(function(el){
      function openIt(){ if (window.__zfsnOpenWork) window.__zfsnOpenWork(el.getAttribute("data-id")); }
      el.addEventListener("click", openIt);
      // 键盘可达：时间线条目是 role=link + tabindex，Enter/Space 要能用
      el.addEventListener("keydown", function(e){
        if (e.key === "Enter" || e.key === " "){ e.preventDefault(); openIt(); }
      });
    });
  }

  /** 结果计数：只在「有筛选条件」时显示，否则纯属噪音 */
  function gUpdateCount(shown, total){
    var box = $("#gcount");
    if (!box) return;
    var filtering = gFilterTag || gFilterText;
    if (!filtering){
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = '找到 <b>' + shown + '</b> 件作品' +
      (gFilterText ? '，关键词「' + esc(gFilterText) + '」' : '') +
      (gFilterTag ? '，标签「' + esc(gFilterTag) + '」' : '') +
      '　共 ' + total + ' 件';
  }

  /** 从作品数据里统计标签，渲染成可点的筛选条 */
  function buildTagBar(list){
    var bar = $("#gtags");
    if (!bar) return;
    // 统计每个标签有多少件作品
    var counts = {};
    list.forEach(function(w){
      var t = String(w.tag || "").trim();
      if (t) counts[t] = (counts[t] || 0) + 1;
    });
    var tags = Object.keys(counts).sort(function(a, b){
      // 按作品数从多到少，同数量按名称 —— 常用的标签排在前面更容易点
      return counts[b] - counts[a] || a.localeCompare(b, "zh");
    });
    if (!tags.length){
      // 一条标签都没有时，整条筛选栏没有意义，直接藏掉（只留搜索框）
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.innerHTML =
      '<button type="button" class="gtag on" data-tag="">全部<span class="n">' +
        list.length + '</span></button>' +
      tags.map(function(t){
        return '<button type="button" class="gtag" data-tag="' + esc(t) + '">' +
          esc(t) + '<span class="n">' + counts[t] + '</span></button>';
      }).join("");
  }

  /** 绑定搜索框 / 标签栏 / 视图切换的事件（只需绑一次） */
  (function initGalleryFilter(){
    // 视图切换（作品墙 ↔ 时间线）
    $$(".gviewbtn").forEach(function(b){
      b.addEventListener("click", function(){ gSetView(b.getAttribute("data-view")); });
    });

    var bar = $("#gtags");
    if (bar){
      bar.addEventListener("click", function(e){
        var b = e.target.closest(".gtag");
        if (!b) return;
        gFilterTag = b.getAttribute("data-tag") || "";
        bar.querySelectorAll(".gtag").forEach(function(x){
          x.classList.toggle("on", x === b);
        });
        gApplyFilter();
      });
    }
    var input = $("#gsearch");
    var clear = $("#gclear");
    if (input){
      input.addEventListener("input", function(){
        gFilterText = input.value.trim().toLowerCase();
        if (clear) clear.hidden = !input.value;
        gApplyFilter();
      });
      // Esc 清空 —— 搜索框的通用习惯
      input.addEventListener("keydown", function(e){
        if (e.key === "Escape" && input.value){ input.value = ""; input.dispatchEvent(new Event("input")); }
      });
    }
    if (clear){
      clear.addEventListener("click", function(){
        input.value = ""; gFilterText = ""; clear.hidden = true;
        gApplyFilter(); input.focus();
      });
    }
  })();

  /** 卡片上的媒体角标：几张图 / 有视频 / 几个附件 */
  function badgeHtml(w){
    var parts = [];
    var n = (w.images || []).length;
    if (n > 1) parts.push('<span>' + ICON_PICS + n + ' 张</span>');
    if (w.video) parts.push('<span>' + ICON_VIDEO + '视频</span>');
    var nf = (w.files || []).length;
    if (nf) parts.push('<span>' + ICON_DL + nf + ' 个附件</span>');
    return parts.length ? '<div class="gbadge">' + parts.join("") + '</div>' : "";
  }

  function renderGallery(list){
    if (!list.length){
      // 两种情况要分开说 —— 「一件都没有」和「筛没筛出来」
      // 对用户是完全不同的信息，文案混用会让人以为站点没内容
      if (gFilterTag || gFilterText){
        gallery.innerHTML = '<div class="gempty">' +
          '<div class="big">🔍</div>' +
          '没有匹配的作品<br>' +
          '试试换个关键词，或点上面的「全部」清除筛选' +
          '</div>';
      } else {
        gallery.innerHTML = '<div class="wcmt-empty" style="column-span:all">' +
          '还没有作品 — 在后台「作品管理」里添加后会显示在这里</div>';
      }
      return;
    }
    gallery.innerHTML = "";
    list.forEach(function(w, i){
      var el = document.createElement("div");
      // 无图作品：加 .gitem-txt 变体，卡片按文字自然撑高，不塞占位图
      el.className = "gitem reveal" + (w.cover ? "" : " gitem-txt");
      el.style.animationDelay = (i * .06) + "s";
      var img = workImg(w, i);
      el.innerHTML =
        (w.tag ? '<span class="pill">' + esc(w.tag) + '</span>' : '') +
        '<div class="gacts">' +
          '<button class="gact" data-like="' + w.id + '" title="点赞">' +
            ICON_HEART + '<span class="n">' + (w.likes || 0) + '</span></button>' +
          '<button class="gact" data-cmt="' + w.id + '" title="评论">' +
            ICON_CHAT + '<span class="n">' + (w.comments || 0) + '</span></button>' +
        '</div>' +
        // ★ 无图时不渲染 <img>：以前 imgPath() 会兜底成一张 480×600 的
        //   SVG 渐变（红色那块），既难看又白占一大块版面。
        //   现在改成纯文字卡片，高度完全由标题 + 简介的行数决定。
        (w.cover
          ? pictureHtml(img, 'alt="' + esc(w.title) + '" loading="lazy" decoding="async"')
          : '') +
        '<div class="gmeta">' +
          badgeHtml(w) +
          '<div class="gt">' + esc(w.title) + '</div>' +
          (w.desc ? '<div class="gs">' + esc(WorkMarkdown.summary(w.desc)) + '</div>' : '') +
        '</div>';

      // 渐进加载：先上 SVG 渐变占位，真图在后台预载完再淡入
      // （无图作品没有 <img>，跳过）
      var _imgEl = el.querySelector("img");
      if (_imgEl) blurUp(_imgEl, img, i);

      // 点卡片主体 → 进入作品详情页
      // （详情页里能看到完整大图、简介、点赞数，以及**所有人的评论**；
      //   原来只是弹个灯箱放大图，别人评了什么完全看不到。）
      el.addEventListener("click", function(e){
        if (e.target.closest(".gact")) return;    // 点赞/评论按钮不触发跳转
        if (window.__zfsnOpenWork) window.__zfsnOpenWork(w.id);
      });

      gallery.appendChild(el);
    });

    // 绑定点赞
    gallery.querySelectorAll("button[data-like]").forEach(function(b){
      b.addEventListener("click", function(e){
        e.stopPropagation();
        doLike(b.getAttribute("data-like"), b);
      });
    });
    // 绑定评论：直接跳到详情页的评论区。
    // 详情页里有完整的"谁评论了、评论了什么"，还能看大图和点赞，
    // 比在卡片上弹一个小窗更符合"每个人都想看别人说了什么"的诉求。
    gallery.querySelectorAll("button[data-cmt]").forEach(function(b){
      b.addEventListener("click", function(e){
        e.stopPropagation();
        if (window.__zfsnOpenWork) window.__zfsnOpenWork(b.getAttribute("data-cmt"));
      });
    });
  }

  /** 点赞 / 取消点赞 */
  function doLike(workId, btn){    btn.disabled = true;
    api("/api/works/" + workId + "/like", { method: "POST" })
      .then(function(d){
        btn.disabled = false;
        btn.classList.toggle("on", !!d.liked);
        // 作品墙的按钮数字在 .n 里，详情页的在 #wd-like-n / #wd-s-like 里。
        // 用 closest 判断自己在哪个页面，别让两处的 DOM 结构互相绑定。
        var n = btn.querySelector(".n") || btn.querySelector("span");
        if (n) n.textContent = d.likes;
        var sLike = $("#wd-s-like");
        if (sLike) sLike.textContent = d.likes;
        btn.classList.remove("like-bump", "bump");
        void btn.offsetWidth;                  // 强制重排以重启动画
        btn.classList.add(btn.classList.contains("wd-like") ? "bump" : "like-bump");
        // 更新内存里的数据，切换页面回来时数字不会回退
        GALLERY_CACHE.forEach(function(x){ if (x.id === workId) x.likes = d.likes; });
        // 同步写回本地缓存，避免 30 天内从缓存秒开时点赞数回退
        dataCachePatch("works", function(data){
          (data.items || []).forEach(function(x){ if (x.id === workId) x.likes = d.likes; });
        });
      })
      .catch(function(e){
        btn.disabled = false;
        toast(e.message || "点赞失败", true);
      });
  }

  /* ═══ 分享作品 ═══
   * 三级降级，覆盖所有浏览器：
   *   ① navigator.share —— 手机/部分桌面上唤起系统分享面板（微信、QQ、AirDrop…）
   *   ② navigator.clipboard.writeText —— 桌面浏览器主流方案，复制链接
   *   ③ document.execCommand("copy") —— 老浏览器 / 非安全上下文（http 下
   *      clipboard API 不可用）的兜底，虽然已废弃但仍是唯一能用的办法
   *
   * 为什么要用 navigator.share 优先：在手机上复制链接再切 App 粘贴的体验很差，
   * 系统分享面板一步到位。但**桌面 Chrome 也实现了 share()**（会弹系统对话框），
   * 有些人觉得那个对话框很烦 —— 不过它只有用户主动点"分享"才会出现，
   * 属于预期行为，所以仍然优先用。
   *
   * ⚠ navigator.share 在用户取消时会抛 AbortError，这不是失败，不能弹错误提示。
   */
  function shareWork(w, btn){
    var url = location.origin + location.pathname + "#work/" + w.id;
    var text = (w.title || "作品") + " — ZFSN";

    function done(msg){
      if (btn){
        btn.classList.add("shared");
        setTimeout(function(){ btn.classList.remove("shared"); }, 1400);
      }
      toast(msg);
    }

    function fallbackCopy(){
      // ③ execCommand 兜底。需要一个真实可聚焦的临时 textarea，
      //    且必须留在文档里（display:none 的节点选不中）。
      var ta = document.createElement("textarea");
      ta.value = url;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, url.length);   // iOS 上 select() 有时选不全
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      done(ok ? "链接已复制，粘贴给朋友即可" : "复制失败，请手动复制地址栏链接");
    }

    // ① 系统分享面板
    if (navigator.share){
      navigator.share({ title: w.title || "ZFSN 作品", text: text, url: url })
        .then(function(){ done("已分享"); })
        .catch(function(err){
          // 用户主动取消 → 静默，别弹"分享失败"打扰他
          if (err && err.name === "AbortError") return;
          // 其它错误（比如浏览器不支持这个字段组合）→ 退到复制
          fallbackCopy();
        });
      return;
    }

    // ② 剪贴板 API（需要 https 或 localhost，否则 navigator.clipboard 为 undefined）
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(url)
        .then(function(){ done("链接已复制，粘贴给朋友即可"); })
        .catch(fallbackCopy);
      return;
    }

    fallbackCopy();
  }

  /* ── 归属地图标 ──
   * 作品评论已迁到详情页（见下方 #page-work 的渲染逻辑），
   * 这里只留公共的小工具函数。
   */
  function geoIcon(){
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
      '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
  }

  /** 重新拉一次列表刷新点赞/评论数（发表评论后用） */
  function refreshCounts(){
    api("/api/works").then(function(d){
      var list = (d && d.items) || [];
      GALLERY_CACHE = list;
      list.forEach(function(w){
        var lb = gallery.querySelector('button[data-like="' + w.id + '"] .n');
        var cb = gallery.querySelector('button[data-cmt="' + w.id + '"] .n');
        if (lb) lb.textContent = w.likes || 0;
        if (cb) cb.textContent = w.comments || 0;
      });
    }).catch(function(){});
  }

  // GALLERY_CACHE 的声明已提到前面（筛选逻辑要用到），这里不再重复声明
  // 由 detectAPI() 完成后统一触发加载（见下方 __zfsnOnAPIReady 注册）
  // 这里只登记一个"待加载"标记，避免 API_BASE 尚未探测就发请求。
  window.__zfsnLoadGallery = loadGallery;

  /* ═══════════ 作品详情页 ═══════════
   * 需求：任何人都能点进作品，看到大图、简介，以及**谁评论了、评论了什么**。
   * 之前点卡片只是弹灯箱放大图 —— 评论藏在另一个入口里，别人根本看不到。
   */
  var wdRoot = $("#wd-root");
  window.__zfsnWorkId = null;
  /* 当前详情页的评论列表。发表评论成功后直接追加并局部重绘，
     不再重新请求 /api/works/:id，避免整块详情页闪一下 skeleton。 */
  var WORK_COMMENTS = [];

  function loadWork(id){
    window.__zfsnWorkId = id;
    wdRoot.innerHTML =
      '<div class="wd-layout">' +
        '<div class="wd-media"><div class="skeleton" style="aspect-ratio:4/5"></div></div>' +
        '<div class="wd-side"><div class="skeleton" style="height:200px"></div></div>' +
      '</div>';
    api("/api/works/" + id)
      .then(function(d){ renderWork(d); })
      .catch(function(e){
        wdRoot.innerHTML = '<div class="wdc-empty">' +
          '作品加载失败：' + esc(e.message || "未知错误") +
          '<br><br>它可能已经被删除了。</div>';
      });
  }
  window.__zfsnLoadWork = loadWork;

  /* ── 作品详情页的结构化数据 ──────────────────────────────────
   * 首页那份 JSON-LD 是写死在 HTML 里的（爬虫不执行 JS，必须静态存在）。
   * 但作品是后台随时增删的，没法写死 —— 只能在打开详情页时由 JS 注入。
   *
   * 现实预期：hash 路由（`/#work/<id>`）本身不可被单独收录，所以这段
   * 标记**大概率不会被搜索引擎读到**。它的价值有二：
   *   ① 若将来改成真实路径路由（/work/<id>），这段直接可用；
   *   ② 对会执行 JS 的抓取方（部分 AI 爬虫、社交平台预览）有效，
   *      能拿到标题/简介/封面，而不是一个空白页。
   * 也就是说：这是「顺手做对」，不是「SEO 翻盘手」。
   *
   * 用 <script> 插在 <head> 而不是 body：符合规范位置，
   * 且用 dataset 打标便于重复打开不同作品时替换而不是堆积。
   */
  function injectWorkJsonLd(w){
    var old = document.getElementById("wd-jsonld");
    if (old) old.parentNode.removeChild(old);
    if (!w || !w.id) return;

    var origin = location.origin;
    var url = origin + "/#work/" + w.id;

    var cover = "";
    if (w.images && w.images.length) cover = imgPath(w.images[0], 0);
    else if (w.cover) cover = imgPath(w.cover, 0);
    if (cover && cover.indexOf("http") !== 0) cover = origin + (cover[0] === "/" ? "" : "/") + cover;

    var node = {
      "@context": "https://schema.org",
      "@type": "CreativeWork",
      "@id": url,
      "name": String(w.title || "作品"),
      "url": url,
      "inLanguage": "zh-CN",
      "author": { "@id": origin + "/#person" },
      "isPartOf": { "@id": origin + "/#website" }
    };
    if (w.desc) node.description = String(w.desc).slice(0, 500);
    if (cover) node.image = cover;
    if (w.tag) node.genre = String(w.tag);
    // 作品自带时间（"2026-10-02 03:33"）；ISO 8601 要求 T 分隔，
    // 且缺时区时会被当本地时间 —— 这里就是本地时间，符合实际。
    if (w.time) {
      var iso = String(w.time).replace(" ", "T");
      if (!isNaN(new Date(iso).getTime())) node.dateCreated = iso;
    }
    if (w.likes) {
      node.interactionStatistic = {
        "@type": "InteractionCounter",
        "interactionType": "https://schema.org/LikeAction",
        "userInteractionCount": Number(w.likes) || 0
      };
    }

    var s = document.createElement("script");
    s.type = "application/ld+json";
    s.id = "wd-jsonld";
    s.textContent = JSON.stringify(node);
    document.head.appendChild(s);
  }

  function renderWork(d){
    var w = d.item || {};
    var cmts = d.commentList || [];
    WORK_COMMENTS = cmts.slice();
    var prev = d.prev, next = d.next;

    injectWorkJsonLd(w);

    /* 相册：优先用 images[]，老数据只有 cover 时当成单张 */
    var imgs = [];
    if (w.images && w.images.length) imgs = w.images.slice();
    else if (w.cover) imgs = [w.cover];
    imgs = imgs.map(function(p, i){ return imgPath(p, i); });

    var files = w.files || [];
    var hasVideo = !!w.video;

    var navHtml = '<div class="wd-nav">';
    navHtml += prev
      ? '<a href="#work/' + prev.id + '">' + (prev.cover ? '<img src="' + esc(workImg(prev, 0)) + '" alt="上一件作品：' + esc(prev.title) + '">' : '<span class="ph">无图</span>') +
        '<span class="txt"><span class="d">上一件</span><span class="t">' + esc(prev.title) + '</span></span></a>'
      : '<span></span>';
    navHtml += next
      ? '<a class="nx" href="#work/' + next.id + '"><span class="txt"><span class="d">下一件</span><span class="t">' + esc(next.title) + '</span></span>' +
        (next.cover ? '<img src="' + esc(workImg(next, 0)) + '" alt="下一件作品：' + esc(next.title) + '">' : '<span class="ph">无图</span>') + '</a>'
      : '<span></span>';
    navHtml += '</div>';

    /* ── 主媒体区：有视频先给视频，否则给（第一张）大图 ── */
    var zoomSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
      '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/><path d="M11 8v6M8 11h6"/></svg>';
    var mediaInner;
    if (hasVideo){
      var vsrc = esc(mediaUrl(w.video));
      mediaInner =
        // preload="none"：详情页打开时不要为了拿时长去拉整个视频分片。
        // 封面 poster 先显示，用户点播放才真正开始下载，移动端尤其明显。
        '<video class="wd-video" id="wd-video" controls preload="none" playsinline' +
          (imgs.length ? ' poster="' + esc(imgs[0]) + '"' : '') + '>' +
          '<source src="' + vsrc + '">' +
          '你的浏览器不支持内嵌播放，<a href="' + vsrc + '" target="_blank" rel="noopener">点这里打开视频</a>' +
        '</video>';
    } else if (imgs.length){
      // 渐进加载：详情页主图通常最大，最值得先给占位再淡入。
      // 注意**不加** loading="lazy" —— 这是首屏主角图，越早开始下载越好。
      // 包 <picture> 让它优先下 AVIF（详情页大图是 LCP 主角，最受益）。
      mediaInner =
        pictureHtml(imgs[0], 'alt="' + esc(w.title) + '" id="wd-img" decoding="async"') +
        '<span class="zoombadge">' + zoomSvg + '原图</span>';
    } else {
      // 纯文字作品（无视频、无图）：不塞渐变占位图 —— 那块图既难看又占地。
      // 改成把正文提到媒体区，让版面由文字撑开，视觉上也更像「文章」。
      mediaInner =
        '<div class="wd-textonly">' +
          '<div class="wt-k">' + (w.tag ? esc(w.tag) : '文字作品') + '</div>' +
          '<h2 class="wt-t">' + esc(w.title) + '</h2>' +
          (w.desc ? '<div class="wt-b markdown-body">' + WorkMarkdown.render(w.desc) + '</div>' : '') +
        '</div>';
    }

    /* ── 相册缩略图条（多于一张才显示）── */
    var thumbsHtml = imgs.length > 1
      ? '<div class="wd-thumbs" id="wd-thumbs">' + imgs.map(function(p, i){
          return '<button type="button" data-i="' + i + '"' + (i === 0 ? ' class="on"' : '') +
            '><img src="' + esc(p) + '" alt="' + esc(w.title) + ' — 第 ' + (i + 1) + ' 张" loading="lazy"></button>';
        }).join("") + '</div>'
      : '';

    /* ── 附件下载 ── */
    var dlHtml = files.length
      ? '<div class="wd-dl"><h4>' + ICON_DL + ' 附件下载（' + files.length + '）</h4>' +
        files.map(function(f, i){
          var nm = f.name || String(f.path || "").split("/").pop();
          return '<a href="' + esc(dlUrl(w.id, i)) + '" download rel="noopener">' +
            '<span class="ic">' + esc(fileTag(nm)) + '</span>' +
            '<span class="nm" title="' + esc(nm) + '">' + esc(nm) + '</span>' +
            '<span class="sz">' + esc(f.sizeText || fmtSize(f.size)) + '</span>' +
            '<span class="ar">↓</span></a>';
        }).join("") + '</div>'
      : '';

    // 纯文字作品：标题与正文已经提到左侧媒体区展示了，
    // 右侧不再重复一遍（否则同一段文字页面上出现两次，很怪）。
    var textOnly = !hasVideo && !imgs.length;

    wdRoot.innerHTML =
      '<div class="wd-layout">' +
        '<div class="wd-media' + (hasVideo ? ' has-video' : '') + '" id="wd-media">' + mediaInner + '</div>' +
        '<div class="wd-side">' +
          (textOnly ? '' :
            '<div class="wd-kicker">' + (w.tag ? esc(w.tag) : "Work") + '</div>' +
            '<h2 class="wd-title">' + esc(w.title) + '</h2>') +
          '<div class="wd-meta">' +
            (w.time ? '<span class="gitem-x"><span class="loc">' + geoIcon() + esc(w.time) + '</span></span>' : '') +
          '</div>' +
          (textOnly ? '' : (w.desc ? '<div class="wd-desc markdown-body">' + WorkMarkdown.render(w.desc) + '</div>' : '')) +
          '<div class="wd-act">' +
            '<button class="wd-like" id="wd-like" data-like="' + w.id + '">' +
              ICON_HEART + '<span id="wd-like-n">' + (w.likes || 0) + '</span> 点赞</button>' +
            '<button class="wd-share" id="wd-share" data-share="' + w.id + '" title="分享这件作品">' +
              ICON_SHARE + '<span>分享</span></button>' +
            (w.link ? '<a class="btn ghost" href="' + esc(w.link) + '" target="_blank" rel="noopener">查看原链接 ↗</a>' : '') +
          '</div>' +
          '<div class="wd-stats">' +
            '<div class="wd-stat"><span class="v" id="wd-s-like">' + (w.likes || 0) + '</span><span class="k">点赞</span></div>' +
            '<div class="wd-stat"><span class="v" id="wd-s-cmt">' + cmts.length + '</span><span class="k">评论</span></div>' +
            (imgs.length ? '<div class="wd-stat"><span class="v">' + imgs.length + '</span><span class="k">图片</span></div>' : '') +
            (files.length ? '<div class="wd-stat"><span class="v">' + files.length + '</span><span class="k">附件</span></div>' : '') +
          '</div>' +
          thumbsHtml +
          dlHtml +
          navHtml +
        '</div>' +
      '</div>' +

      /* ── 评论区：公开可见，谁都能看 ── */
      '<div class="wdc">' +
        '<div class="wdc-hd">' +
          '<h3>评论区</h3>' +
          '<span class="c" id="wdc-count">' + (cmts.length ? cmts.length + " 条评论" : "还没有人评论") + '</span>' +
        '</div>' +
        '<div class="wdc-form">' +
          '<div class="idbar" id="wdc-id" hidden></div>' +
          '<div class="row" id="wdc-name-row"><input id="wdc-name" type="text" maxlength="24" placeholder="你的名字"></div>' +
          '<textarea id="wdc-text" rows="3" maxlength="800" placeholder="说点什么…（会显示你的大致归属地）"></textarea>' +
          '<div class="ft">' +
            '<button class="btn primary sm" id="wdc-send">发表评论</button>' +
            '<span class="msg" id="wdc-msg"></span>' +
          '</div>' +
        '</div>' +
        '<div class="wdc-list" id="wdc-list"></div>' +
      '</div>';

    // 名字记在本地，下次不用重填
    try {
      var saved = localStorage.getItem("zfsn_cmt_name");
      if (saved) $("#wdc-name").value = saved;
    } catch (e) {}

    // 大图 → 灯箱看原图
    var imgEl = $("#wd-img");
    if (imgEl) {
      // 回填真实宽高：浏览器据此在图片解码前就预留正确高度的空间，
      // 避免「图片加载完 → 下方内容被顶下去」（CLS 布局偏移）。
      // 作品大图宽高比不固定（用户上传），所以只能读出来再写回属性，
      // CSS 侧配 height:auto 生效。
      fillNaturalSize(imgEl);
      // 渐进加载。⚠ 用 imgs[0] 而不是 imgEl.src —— 此刻 src 还是
      // data: 占位图，真图是异步换上去的。灯箱必须拿真实路径，
      // 否则用户在图片加载完成前点开，看到的会是那张渐变占位图。
      blurUp(imgEl, imgs.length ? imgs[0] : placeholder(0), 0);
      imgEl.addEventListener("click", function(){
        var cur = Number(imgEl.getAttribute("data-cur") || 0);
        openLB(imgs.length ? (imgs[cur] || imgs[0]) : placeholder(0), w.title);
      });
    }

    // 相册缩略图：切主图；若作品带视频，则切换视频封面
    var tbox = $("#wd-thumbs");
    if (tbox){
      tbox.addEventListener("click", function(e){
        var b = e.target.closest("button[data-i]");
        if (!b) return;
        var i = Number(b.getAttribute("data-i"));
        tbox.querySelectorAll("button").forEach(function(x){ x.classList.remove("on"); });
        b.classList.add("on");
        var v = $("#wd-video");
        if (v && imgs[i]) v.setAttribute("poster", imgs[i]);
        var im = $("#wd-img");
        if (im && imgs[i]) {
          // 换图后宽高比可能变，先清掉旧尺寸再重新回填，
          // 否则占位高度会沿用上一张的，切换瞬间仍会跳一下
          im.removeAttribute("width");
          im.removeAttribute("height");
          // 记录当前是第几张 —— 灯箱点击时要拿它取正确的原图路径
          im.setAttribute("data-cur", String(i));
          // 换图也走渐进加载：相册里其他图可能还没下过
          blurUp(im, imgs[i], i);
          fillNaturalSize(im);
        }
      });
    }

    // 点赞
    var lk = $("#wd-like");
    if (lk) {
      lk.classList.toggle("on", !!d.liked);
      lk.addEventListener("click", function(){ doLike(w.id, lk); });
    }

    // 分享
    var sh = $("#wd-share");
    if (sh) sh.addEventListener("click", function(){ shareWork(w, sh); });

    // 发表评论
    $("#wdc-send").addEventListener("click", function(){ sendWorkComment(w.id); });
    var ta = $("#wdc-text");
    if (ta) ta.addEventListener("keydown", function(e){
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") sendWorkComment(w.id);
    });

    renderWorkComments(WORK_COMMENTS);
    ensureMe();
    applyIdentity();
  }

  function renderWorkComments(list){
    var box = $("#wdc-list");
    /* 评论数和详情页统计跟着列表一起更新，不再靠重新拉详情。 */
    var cnt = $("#wdc-count"), stat = $("#wd-s-cmt");
    if (cnt) cnt.textContent = list.length ? list.length + " 条评论" : "还没有人评论";
    if (stat) stat.textContent = list.length;
    if (!box) return;
    if (!list.length){
      box.innerHTML = '<div class="wdc-empty">还没有评论 — 来抢第一个沙发</div>';
      return;
    }
    box.innerHTML = list.slice().sort(function(a, b){ return b.ts - a.ts; })
      .map(function(c, i){
        var initial = (c.name || "?").slice(0, 1).toUpperCase();
        var rg = (c.geo && c.geo.region) || "";
        /* AI 人格评论带头像：只认可信来源（站内路径 / https），其余仍走首字母 */
        var av = String(c.avatar || "").trim();
        var avOk = av && (/^\/[\w\-./%]+$/.test(av) || /^https:\/\//i.test(av));
        var avHtml = avOk
          ? '<span class="av av-img"><img src="' + esc(av) + '" alt="" loading="lazy" referrerpolicy="no-referrer"></span>'
          : '<span class="av">' + esc(initial) + '</span>';
        return '<div class="wdc-item">' +
          '<header>' +
            avHtml +
            '<span class="nm">' + esc(c.name) + '</span>' +
            (rg ? '<span class="rg">' + geoIcon() + esc(rg) + '</span>' : '') +
            '<span class="no">#' + (list.length - i) + '</span>' +
            '<span class="tm">' + esc(c.time || "") + '</span>' +
          '</header>' +
          '<div class="bd">' + esc(c.text) + '</div>' +
        '</div>';
      }).join("");
  }

  /* ── 登录身份：已登录 ZF语音 的访客，留言/评论名字与头像锁成账号身份 ──
     Cookie 是 HttpOnly 的同源会话，前端只读 /api/me 拿公开字段；
     服务端写入时还会再覆盖一次，防止绕过前端填别人的名字。 */
  var ME = null, meReady = false;
  function ensureMe(){
    if (meReady || ensureMe.busy) return;
    ensureMe.busy = true;
    api("/api/me").then(function(d){ ME = (d && d.user) || null; })
      .catch(function(){ ME = null; })
      .then(function(){ meReady = true; ensureMe.busy = false; applyIdentity(); });
  }
  function identityCard(){
    if (!ME) return "";
    var av = String(ME.avatar || "");
    var okAv = av && (/^\/[\w\-./%]+$/.test(av) || /^https:\/\//i.test(av));
    var initial = (ME.name || "?").slice(0, 1).toUpperCase();
    return '<span class="idav' + (okAv ? ' idav-img' : '') + '"' +
        (okAv ? '' : ' style="background:' + esc(ME.avatarColor || "#ff2d4a") + '"') + '>' +
        (okAv ? '<img src="' + esc(av) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : esc(initial)) +
      '</span>' +
      '<span class="idnm">' + esc(ME.name) + '</span>' +
      '<span class="idtag">已登录 ZF语音</span>';
  }
  function applyIdentity(){
    var box = $("#wdc-id"), row = $("#wdc-name-row"), nameEl = $("#wdc-name");
    if (box){ box.innerHTML = identityCard(); box.hidden = !ME; }
    if (row) row.hidden = !!ME;
    if (nameEl && ME) nameEl.value = ME.name;
    var gbox = $("#gmme"), grow = $("#gmname-row"), gnameEl = $("#gmname");
    var gfield = $("#gmme-field");
    if (gbox){ gbox.innerHTML = identityCard(); }
    if (gfield) gfield.hidden = !ME;
    if (grow) grow.hidden = !!ME;
    if (gnameEl && ME) gnameEl.value = ME.name;
  }

  function sendWorkComment(workId){
    var nameEl = $("#wdc-name"), textEl = $("#wdc-text"), msg = $("#wdc-msg");
    ensureMe();
    var name = ME ? ME.name : (nameEl.value || "").trim();
    var text = (textEl.value || "").trim();
    if (!name){ msg.textContent = "请填写名字"; msg.className = "msg err"; return; }
    if (!text){ msg.textContent = "请填写评论内容"; msg.className = "msg err"; return; }

    $("#wdc-send").disabled = true;
    msg.textContent = "发表中…"; msg.className = "msg";

    api("/api/works/" + workId + "/comments", {
      method: "POST", body: JSON.stringify({ name: name, text: text })
    }).then(function(d){
      $("#wdc-send").disabled = false;
      try { localStorage.setItem("zfsn_cmt_name", name); } catch (e) {}
      msg.textContent = "已发表 ✓"; msg.className = "msg ok";
      textEl.value = "";
      /* 接口已经把新评论回传了：直接追加到当前列表并局部重绘。
         绝不能再 loadWork(workId) —— 那会把 #wd-root 整块换成 skeleton，
         用户就会看到「发完评论页面重载一遍」的闪烁。 */
      var item = d && d.item;
      if (window.__zfsnWorkId === workId) {
        if (!item) {
          item = {
            id: "local-" + Date.now(), workId: workId, name: name, text: text,
            avatar: "", geo: {}, ts: Date.now(), time: ""
          };
        }
        WORK_COMMENTS.push(item);
        renderWorkComments(WORK_COMMENTS);
        /* 作品墙卡片上的评论数也同步改掉，不用再拉一次 /api/works。 */
        var cb = gallery.querySelector('button[data-cmt="' + workId + '"] .n');
        if (cb) cb.textContent = WORK_COMMENTS.length;
        GALLERY_CACHE.forEach(function(x){
          if (x.id === workId) x.comments = WORK_COMMENTS.length;
        });
      }
      setTimeout(function(){ if (msg.className.indexOf("ok") >= 0) msg.textContent = ""; }, 2400);
    }).catch(function(e){
      $("#wdc-send").disabled = false;
      msg.textContent = e.message || "发表失败";
      msg.className = "msg err";
    });
  }

  $("#wd-back").addEventListener("click", function(){
    try { location.hash = "works"; } catch (e) { go("works"); }
  });

  /* Lightbox */
  var lb = $("#lb"), lbImg = lb.querySelector("img"), lbCap = lb.querySelector(".cap");
  var lbClose = lb.querySelector(".close"), lbLastFocus = null;

  /* .close 是 span：补齐可聚焦/可触发语义，键盘 Enter/Space 可关闭 */
  lbClose.setAttribute("tabindex", "0");
  lbClose.setAttribute("role", "button");
  lb.setAttribute("aria-hidden", "true");

  function lbFocusables(){
    return Array.prototype.slice.call(lb.querySelectorAll(
      'button:not([hidden]):not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    ));
  }

  function openLB(src, cap){
    lbLastFocus = document.activeElement;
    lbImg.src = src; lbImg.alt = cap ? (cap + " 大图") : "作品大图预览";
    lbCap.textContent = cap || "";
    lb.classList.add("on");
    lb.setAttribute("aria-hidden", "false");
    document.body.classList.add("locked");
    lbClose.focus();
  }

  function closeLB(){
    lb.classList.remove("on");
    lb.setAttribute("aria-hidden", "true");
    document.body.classList.remove("locked");
    if (lbLastFocus && lbLastFocus.focus && document.contains(lbLastFocus)){
      try { lbLastFocus.focus({ preventScroll: true }); } catch (err) { lbLastFocus.focus(); }
    }
    lbLastFocus = null;
  }

  lb.addEventListener("click", function(e){ if (e.target !== lbImg) closeLB(); });
  lbClose.addEventListener("click", closeLB);
  lbClose.addEventListener("keydown", function(e){
    if (e.key === "Enter" || e.key === " "){ e.preventDefault(); closeLB(); }
  });
  /* 焦点陷阱：Tab / Shift+Tab 在灯箱内循环；ESC 仅在实际打开时触发关闭 */
  lb.addEventListener("keydown", function(e){
    if (!lb.classList.contains("on")) return;
    if (e.key === "Escape"){ e.preventDefault(); closeLB(); return; }
    if (e.key !== "Tab") return;
    var f = lbFocusables();
    if (!f.length){ e.preventDefault(); return; }
    var idx = f.indexOf(document.activeElement);
    idx = e.shiftKey ? (idx <= 0 ? f.length - 1 : idx - 1)
                     : (idx === f.length - 1 || idx < 0 ? 0 : idx + 1);
    f[idx].focus();
    e.preventDefault();
  });
  document.addEventListener("keydown", function(e){
    if (lb.classList.contains("on") && e.key === "Escape") closeLB();
  });

  /* ═══ Steam 数据 ═══ */
  var sgrid = $("#sgrid"), scount = $("#steam-count");
  var statsBox = $("#stats"), rblock = $("#recent-block"), rgrid = $("#rgrid");
  var sbar = $("#sbar"), ssearch = $("#ssearch"), ssort = $("#ssort");
  var sfilterCount = $("#sfilter-count");
  var morewrap = $("#morewrap"), morebtn = $("#morebtn"), moretxt = $("#moretxt");

  var FALLBACK = {
    count: 2, total_hours: 0,
    player: { name: "ZFSN114514" },
    games: [
      { appid: 438100, name: "VRChat", playtime: "\u2014", hours: 0, cover: coverUrl(438100) },
      { appid: 730, name: "Counter-Strike 2", playtime: "\u2014", hours: 0, cover: coverUrl(730) }
    ],
    recent: []
  };

  function coverUrl(appid){
    return "https://cdn.cloudflare.steamstatic.com/steam/apps/" + appid + "/header.jpg";
  }

  function esc(s){
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* ── 全量游戏状态 ── */
  var ALL_GAMES = [];      // 按时长降序的原始完整列表
  var VIEW_GAMES = [];     // 当前筛选/排序后的列表
  var SHOWN = 0;           // 已渲染条数
  var BATCH = 36;          // 每批渲染条数（懒加载，避免 165 张图一次性加载）
  var sortMode = "hours";
  var maxHours = 1;
  var searchTerm = "";

  /* 时长（分钟）排序用；未玩过排最后 */
  function byHours(a, b){
    var d = (b.hours || 0) - (a.hours || 0);
    if (d !== 0) return d;
    return String(a.name).localeCompare(String(b.name));
  }
  function byName(a, b){
    return String(a.name).localeCompare(String(b.name), "zh-Hans-CN");
  }

  /* 构建一张游戏卡片的 DOM */
  function makeCard(g){
    var idx = ALL_GAMES.indexOf(g);
    var a = document.createElement("a");
    a.className = "sgame" + (g.family ? " famcard" : "");
    a.href = g.store || ("https://store.steampowered.com/app/" + g.appid + "/");
    a.target = "_blank"; a.rel = "noopener";

    var pct = Math.max(3, Math.round(((g.hours || 0) / maxHours) * 100));
    var pt = (g.hours > 0)
      ? '<div class="pt"><span>' + esc(g.playtime) + '</span>' +
        '<span class="bar"><i style="width:' + pct + '%"></i></span></div>'
      : '<div class="pt"><span>' + esc(g.playtime || "未玩过") + '</span>' +
        '<span class="bar"><i style="width:3%;opacity:.35"></i></span></div>';

    // 家庭共享的游戏跟自己拥有的一起排在同一个网格里，
    // 只多一个右上角角标标明来源（不单独成区）。
    a.innerHTML =
      '<div class="cover">' +
        '<img src="' + esc(g.cover || coverUrl(g.appid)) + '" alt="' + esc(g.name) + ' 的游戏封面" loading="lazy" ' +
        'data-fb-label="' + esc((g.name || "S").slice(0, 2)) + '" ' +
        'onerror="__zfsnCoverFallback(this)">' +
        '<span class="rank">#' + (idx >= 0 ? idx + 1 : "—") + '</span>' +
        (g.family ? '<span class="fam" title="来自 Steam 家庭共享（不是自己购买的）">家庭</span>' : '') +
      '</div>' +
      '<div class="meta"><div class="nt" title="' + esc(g.name) + '">' + esc(g.name) + '</div>' +
      pt + '</div>';
    return a;
  }

  /* 分批追加渲染 */
  function appendBatch(){
    var end = Math.min(SHOWN + BATCH, VIEW_GAMES.length);
    if (SHOWN >= VIEW_GAMES.length) return;
    var frag = document.createDocumentFragment();
    for (var i = SHOWN; i < end; i++) frag.appendChild(makeCard(VIEW_GAMES[i]));
    sgrid.appendChild(frag);
    SHOWN = end;
    updateMore();
  }

  function updateMore(){
    var left = VIEW_GAMES.length - SHOWN;
    if (VIEW_GAMES.length === 0){
      morewrap.style.display = "none";
      return;
    }
    if (left > 0){
      morewrap.style.display = "block";
      morebtn.textContent = "加载更多（还有 " + left + " 款）";
      moretxt.textContent = "已显示 " + SHOWN + " / " + VIEW_GAMES.length + " 款";
    } else {
      morewrap.style.display = "block";
      morebtn.style.display = "none";
      moretxt.textContent = "已显示全部 " + VIEW_GAMES.length + " 款游戏";
    }
  }

  /* 应用搜索 + 排序，重置渲染 */
  function applyFilter(){
    var t = searchTerm.trim().toLowerCase();
    var list = !t ? ALL_GAMES.slice()
      : ALL_GAMES.filter(function(g){
          return String(g.name).toLowerCase().indexOf(t) >= 0 ||
                 String(g.appid).indexOf(t) >= 0;
        });
    list.sort(sortMode === "name" ? byName : byHours);
    VIEW_GAMES = list;

    sgrid.innerHTML = "";
    SHOWN = 0;
    if (!list.length){
      sgrid.innerHTML = '<div class="sempty">没有匹配「' + esc(searchTerm) + '」的游戏</div>';
      morewrap.style.display = "none";
      sfilterCount.textContent = "0 款";
      return;
    }
    sfilterCount.textContent = list.length + " 款" +
      (list.length !== ALL_GAMES.length ? " / 共 " + ALL_GAMES.length : "");
    appendBatch();
  }

  /* 首次渲染整体 */
  function renderGames(list){
    ALL_GAMES = list.slice().sort(byHours);
    maxHours = 1;
    ALL_GAMES.forEach(function(g){ if (g.hours > maxHours) maxHours = g.hours; });
    sbar.style.display = "flex";
    morebtn.style.display = "";
    applyFilter();
  }

  /* 交互绑定（只绑一次） */
  (function bindSteamUI(){
    var timer = null;
    ssearch.addEventListener("input", function(){
      clearTimeout(timer);
      timer = setTimeout(function(){
        searchTerm = ssearch.value;
        applyFilter();
      }, 180);
    });
    ssort.addEventListener("click", function(e){
      var b = e.target.closest ? e.target.closest("button[data-sort]") : null;
      if (!b) return;
      var m = b.getAttribute("data-sort");
      if (m === sortMode) return;
      sortMode = m;
      Array.prototype.forEach.call(ssort.children, function(x){ x.classList.toggle("on", x === b); });
      applyFilter();
    });
    morebtn.addEventListener("click", appendBatch);
  })();

  /* 渲染最近两周 */
  function renderRecent(list){
    if (!list || !list.length) return;
    rblock.style.display = "block";
    rgrid.innerHTML = "";
    list.forEach(function(g, i){
      var a = document.createElement("a");
      a.className = "rcard reveal";
      a.style.animationDelay = (i * .06) + "s";
      a.href = "https://store.steampowered.com/app/" + g.appid + "/";
      a.target = "_blank"; a.rel = "noopener";
      a.innerHTML =
        '<img src="' + esc(g.cover || coverUrl(g.appid)) + '" alt="' + esc(g.name) + ' 的游戏封面" loading="lazy" ' +
        'data-fb-label="' + esc((g.name || "S").slice(0, 2)) + '" ' +
        'onerror="__zfsnCoverFallback(this)">' +
        '<div class="rm"><div class="rn" title="' + esc(g.name) + '">' + esc(g.name) + '</div>' +
        '<div class="rt">' + esc(g.playtime2w || "") + '</div></div>';
      rgrid.appendChild(a);
    });
  }

  /* 渲染统计条 */
  function renderStats(d){
    var games = d.games || [];
    if (!games.length) return;
    statsBox.style.display = "grid";
    var sorted = games.slice().sort(byHours);
    $("#st-games").textContent = (d.count || games.length);
    $("#st-hours").textContent = d.total_hours ? (d.total_hours.toLocaleString() + " h") : "—";
    $("#st-top").textContent = sorted[0] ? sorted[0].name : "—";
    $("#st-top").style.fontSize = "";
    var created = d.player && d.player.created ? String(d.player.created).slice(0, 4) : "";
    $("#st-since").textContent = created || "—";
    if (d.player && d.player.name){
      $("#steam-persona").textContent = d.player.name;
    }
  }

  /* ═══ Steam 家庭共享游戏（合并进主列表）═══
     数据来自 tools/build_steam_family.py → steam_family.json：
       ① 本机 <Steam>/userdata/<id>/config/localconfig.vdf 的 FamilyGroup → 成员名单
       ② 逐个成员查 GetOwnedGames 取并集
       ③ 减去 steam_games.json 里「自己拥有」的 → 家庭共享游戏

     为什么单独一个文件而不是直接写进 steam_games.json：
       两个抓取脚本就能互不依赖。API Key 失效时 build_steam_owned.py 会失败，
       但家庭共享那份仍能刷新（反过来也一样），不会互相拖累。

     ⚠ 展示上**不单独成区** —— 直接并进"全部游戏"，
       只挂一个右上角「家庭」角标标明来源。
     ─────────────────────────────────────────────── */
  function loadFamily(){
    return fetchSiteData("steam_family.json")
      .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function(d){ return (d && d.games && d.games.length) ? d : null; })
      .catch(function(){ return null; });   // 没有这个文件就当作没有家庭共享
  }

  /* 把家庭共享游戏并进自己拥有的列表 */
  function mergeFamily(owned, famDoc){
    var list = (owned || []).slice();
    var seen = {};
    list.forEach(function(g){ seen[g.appid] = 1; });
    var added = 0;
    ((famDoc && famDoc.games) || []).forEach(function(g){
      if (seen[g.appid]) return;      // 两边都有就保留自己那条（时长更准）
      seen[g.appid] = 1;
      g.family = true;
      list.push(g);
      added++;
    });
    return { games: list, familyCount: added };
  }

  function sumHours(list){
    var h = 0;
    list.forEach(function(g){ h += (g.hours || 0); });
    return Math.round(h * 10) / 10;
  }

  /* 一次性渲染合并后的完整游戏库 */
  function applySteam(owned, famDoc){
    var m = mergeFamily(owned.games, famDoc);
    var games = m.games;
    var totalHours = sumHours(games);

    renderGames(games);
    renderStats({
      count: games.length,
      total_hours: totalHours,
      games: games,
      player: owned.player
    });
    renderRecent(owned.recent);

    scount.textContent = "共 " + games.length + " 款游戏" +
      (totalHours ? " · " + totalHours.toLocaleString() + " 小时总时长" : "") +
      (m.familyCount ? " · 其中 " + m.familyCount + " 款来自家庭共享" : "");

    // ── 首页 Steam 概览卡 ──
    var hvs = $("#hs-steam-v"), hss = $("#hs-steam-s");
    if (hvs) hvs.textContent = games.length + " 款游戏";
    if (hss) hss.textContent = totalHours
      ? totalHours.toLocaleString() + " 小时总时长"
      : "暂无时长数据";
  }

  var loadSteamDataPending;
  function loadSteamData(){
    if (loadSteamDataPending) return loadSteamDataPending;
    loadSteamDataPending = fetchSiteData("steam_games.json")
    .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function(d){
      var data = (d && d.games && d.games.length) ? d : FALLBACK;
      // 家庭共享是可选增量：拿不到就只显示自己拥有的
      return loadFamily().then(function(famDoc){ applySteam(data, famDoc); });
    })
    .catch(function(){
      // 只有连"自己拥有"都读不到才会走到这里
      renderGames(FALLBACK.games);
      renderStats(FALLBACK);
      scount.textContent = "\u964d\u7ea7\u6570\u636e";
    }).finally(function(){ loadSteamDataPending = null; });
    return loadSteamDataPending;
  }

  /* 首屏只先画首页；三份游戏/视频数据推迟到空闲帧再拉取与渲染，
   * 避免和首屏绘制抢主线程。首页概览卡会在数据就绪后自动填上。 */
  if (needFeed("steam")) whenIdle(loadSteamData, 2500);

  /* ═══ B站数据 ═══
     数据结构（由 tools/build_bili.py 生成）：
       profile: { name, face_local, face, sign, level, followers, following,
                  likes, total_views, total_likes, total_coins, ... }
       videos:  [ { bvid, title, cover, pub, length, tname, desc,
                    views, danmaku, reply, like, coin, favorite, share } ]
     ─────────────────────────────────────────────── */
  var vgrid = $("#vgrid"), bcount = $("#bili-count");
  var bprofile = $("#bprofile"), bstats = $("#b-stats");
  var btools = $("#btools"), bsortBox = $("#bsort"), bsearch = $("#bsearch"), bcnt = $("#bcnt");

  var VID_ALL = [];        // 全量
  var VID_VIEW = [];       // 过滤+排序后
  var vShown = 0, V_BATCH = 24, vidSort = "new", vidQuery = "";

  var VFALLBACK = [
    { bvid: "", title: "前往 B站 主页查看最新投稿", cover: "", pub: "", views: 0 }
  ];

  function fmtN(n){
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(2).replace(/\.?0+$/, "") + "亿";
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.?0+$/, "") + "万";
    return String(n);
  }

  function renderProfile(p, list){
    if (!p || (!p.name && !p.followers)) return;
    bprofile.style.display = "";

    // 头像：优先用本地已下载的（B站 CDN 有防盗链，外链可能加载不出来）
    var av = $("#b-avatar");
    var name = p.name || "ZFSN";
    av.alt = name + " 的哔哩哔哩头像";
    var src = p.face_local || p.face || "";
    if (src){
      av.src = src;
      av.style.display = "";
      av.classList.remove("ph");
    } else {
      // 没有头像时用昵称首字做圆形占位：
      // img 无法显示文字，所以把它变成纯色圆底 + 伪元素首字
      av.removeAttribute("src");
      av.classList.add("ph");
      av.style.display = "";
      av.setAttribute("data-initial", name.slice(0, 1).toUpperCase());
    }
    $("#b-name").textContent = name;
    $("#b-level").textContent = "Lv" + (p.level || 0);
    $("#b-sign").textContent = p.sign || "";

    // ── 首页 B站 概览卡 ──
    var hvb = $("#hs-bili-v"), hsb = $("#hs-bili-s");
    if (hvb) hvb.textContent = fmtN(p.followers) + " 粉丝";
    if (hsb) hsb.textContent = fmtN(p.total_views != null ? p.total_views
      : list.reduce(function(a, x){ return a + (Number(x.views) || 0); }, 0)) + " 总播放" +
      (list.length ? " · " + list.length + " 个投稿" : "");

    var cells = [
      { v: fmtN(p.followers), k: "粉丝" },
      { v: fmtN(p.following), k: "关注" },
      { v: fmtN(p.total_views != null ? p.total_views : list.reduce(function(a, x){ return a + (Number(x.views) || 0); }, 0)), k: "总播放" },
      { v: fmtN(p.likes), k: "获赞" },
      { v: fmtN(list.reduce(function(a, x){ return a + (Number(x.coin) || 0); }, 0)), k: "投币" },
      { v: fmtN(list.reduce(function(a, x){ return a + (Number(x.favorite) || 0); }, 0)), k: "收藏" }
    ];
    bstats.innerHTML = cells.map(function(c){
      return '<div class="bstat"><div class="bv">' + esc(c.v) + '</div>' +
             '<div class="bk">' + esc(c.k) + '</div></div>';
    }).join("");
  }

  function makeVCard(v, i){
    var a = document.createElement("a");
    a.className = "vcard reveal";
    a.style.animationDelay = (Math.min(i % V_BATCH, 5) * .03) + "s";
    a.href = v.bvid ? ("https://www.bilibili.com/video/" + v.bvid)
                    : "https://space.bilibili.com/1220210222";
    a.target = "_blank"; a.rel = "noopener";

    var thumb = v.cover
      ? '<img src="' + esc(v.cover) + '" alt="' + esc(v.title || "B站视频") + ' 的视频封面" loading="lazy" data-fb-label="B站视频" onerror="__zfsnCoverFallback(this)">'
      : '<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,rgba(0,174,236,.18),rgba(4,4,8,1));font-size:11px;letter-spacing:.2em;color:#5a6a78;text-transform:uppercase">bilibili</div>';

    // 时长角标
    var dur = v.length ? '<span class="vdur">' + esc(v.length) + '</span>' : '';

    // 分区标签
    var tagsHtml = "";
    if (v.tname){
      tagsHtml = '<div class="vtags"><span class="vtag">' + esc(v.tname) + '</span></div>';
    }

    // 互动数据（只在有值时显示）
    var st = [];
    if (Number(v.views)) st.push('<span>播放 <b>' + fmtN(v.views) + '</b></span>');
    if (Number(v.like)) st.push('<span>赞 <b>' + fmtN(v.like) + '</b></span>');
    if (Number(v.coin)) st.push('<span>币 <b>' + fmtN(v.coin) + '</b></span>');
    if (Number(v.favorite)) st.push('<span>藏 <b>' + fmtN(v.favorite) + '</b></span>');
    if (Number(v.danmaku)) st.push('<span>弹幕 <b>' + fmtN(v.danmaku) + '</b></span>');
    if (Number(v.reply)) st.push('<span>评论 <b>' + fmtN(v.reply) + '</b></span>');
    var statsHtml = st.length ? '<div class="vstats">' + st.join("") + '</div>' : '';

    var meta = [];
    if (v.pub) meta.push('<span>' + esc(v.pub) + '</span>');
    if (v.pages && Number(v.pages) > 1) meta.push('<span>' + Number(v.pages) + 'P</span>');

    a.innerHTML =
      '<div class="thumb">' + thumb + dur + '<div class="play"><span>▶</span></div></div>' +
      '<div class="meta">' +
        '<div class="vt">' + esc(v.title) + '</div>' +
        (meta.length ? '<div class="vs">' + meta.join("") + '</div>' : '') +
        tagsHtml + statsHtml +
      '</div>';
    return a;
  }

  function appendVideos(){
    if (vShown >= VID_VIEW.length) return;
    var end = Math.min(vShown + V_BATCH, VID_VIEW.length);
    var frag = document.createDocumentFragment();
    for (var i = vShown; i < end; i++) frag.appendChild(makeVCard(VID_VIEW[i], i));
    vgrid.appendChild(frag);
    vShown = end;
  }

  function applyVFilter(){
    var q = vidQuery.trim().toLowerCase();
    var arr = VID_ALL.filter(function(v){
      if (!q) return true;
      return (v.title || "").toLowerCase().indexOf(q) >= 0 ||
             (v.tname || "").toLowerCase().indexOf(q) >= 0 ||
             (v.desc || "").toLowerCase().indexOf(q) >= 0;
    });

    arr.sort(function(a, b){
      switch (vidSort){
        case "views": return (Number(b.views) || 0) - (Number(a.views) || 0);
        case "like":  return (Number(b.like) || 0) - (Number(a.like) || 0);
        case "dur":   return (Number(b.duration) || 0) - (Number(a.duration) || 0);
        default:      return (Number(b.ts) || 0) - (Number(a.ts) || 0);
      }
    });

    VID_VIEW = arr;
    vgrid.innerHTML = "";
    vShown = 0;

    if (!arr.length){
      vgrid.innerHTML = '<div class="sempty" style="grid-column:1/-1"><span class="ic">◌</span>' +
        '<div class="t">没有匹配的视频</div></div>';
      if (bcnt) bcnt.textContent = "0 / " + VID_ALL.length;
      return;
    }
    appendVideos();
    if (bcnt) bcnt.textContent = arr.length + (q || vidSort !== "new" ? (" / " + VID_ALL.length) : "") + " 条";
  }

  function renderVideos(list){
    VID_ALL = list;
    if (btools) btools.style.display = "";
    applyVFilter();
  }

  // 触底加载更多
  if (vgrid){
    var vSentinel = document.createElement("div");
    vSentinel.style.cssText = "grid-column:1/-1;height:1px;overflow-anchor:none";
    vgrid.parentNode.appendChild(vSentinel);
    if ("IntersectionObserver" in window){
      new IntersectionObserver(function(es){
        es.forEach(function(e){
          if (current === "bili" && e.isIntersecting && vShown < VID_VIEW.length){
            // Append below the viewport without moving the reader to the sentinel.
            appendVideos();
          }
        });
      }, { rootMargin: "400px" }).observe(vSentinel);
    }
  }

  // 排序 / 搜索绑定
  if (bsortBox){
    bsortBox.addEventListener("click", function(e){
      var btn = e.target.closest("button[data-sort]");
      if (!btn) return;
      Array.prototype.forEach.call(bsortBox.children, function(b){ b.classList.remove("on"); });
      btn.classList.add("on");
      vidSort = btn.getAttribute("data-sort");
      applyVFilter();
    });
  }
  if (bsearch){
    var bTimer = null;
    bsearch.addEventListener("input", function(){
      clearTimeout(bTimer);
      bTimer = setTimeout(function(){
        vidQuery = bsearch.value || "";
        applyVFilter();
      }, 180);
    });
  }

  var loadBiliDataPending;
  function loadBiliData(){
    if (loadBiliDataPending) return loadBiliDataPending;
    loadBiliDataPending = fetchSiteData("bili_videos.json")
    .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function(d){
      var list = (d && d.videos && d.videos.length) ? d.videos : VFALLBACK;
      renderProfile(d && d.profile, list);
      renderVideos(list);
      if (bcount){
        var s = "UID " + (d.mid || 1220210222) + " · " + list.length + " 条投稿";
        if (d.updated) s += " · 更新于 " + d.updated;
        bcount.textContent = s;
      }
    })
    .catch(function(e){
      if (bcount) bcount.textContent = "数据加载失败，请稍后重试";
      renderVideos(VFALLBACK);
    }).finally(function(){ loadBiliDataPending = null; });
    return loadBiliDataPending;
  }

  if (needFeed("bili")) whenIdle(loadBiliData, 2500);

  /* ═══ Xbox 数据 ═══ */
  var xgrid = $("#xgrid"), xcount = $("#xbox-count");
  var xstats = $("#xstats");
  var XFALLBACK = { count: 0, total_hours: 0, games: [] };

  function renderXbox(d){
    if (!xgrid) return;
    var games = (d && d.games) || [];

    if (!games.length){
      xgrid.innerHTML = '<div class="sempty">' +
        (d && d.note ? d.note : "Xbox 数据待补充") + '</div>';
      if (xcount) xcount.textContent = "Xbox Profile";
      return;
    }

    /* 头部统计：总时长 / 成就总数 / 最常玩 */
    var tot = 0, ach = 0, hasHour = [];
    games.forEach(function(g){
      var h = Number(g.hours);
      if (!isNaN(h) && h > 0){ tot += h; hasHour.push(g); }
      ach += (Number(g.achievements_done) || 0);
    });
    var best = hasHour.slice().sort(function(a, b){ return b.hours - a.hours; })[0];

    if (xcount){
      xcount.textContent = "共 " + (d.count || games.length) + " 款游戏" +
        (tot > 0 ? " · " + Math.round(tot).toLocaleString() + " 小时" : "");
    }
    // ── 首页 Xbox 概览卡 ──
    var hvx = $("#hs-xbox-v"), hsx = $("#hs-xbox-s");
    var xTotalAch = Number(d.total_achievements) || ach;
    if (hvx) hvx.textContent = (d.count || games.length) + " 款游戏";
    if (hsx) hsx.textContent = tot > 0
      ? Math.round(tot).toLocaleString() + " 小时" +
        (xTotalAch > 0 ? " · " + xTotalAch.toLocaleString() + " 成就" : "")
      : "暂无时长数据";
    if (xstats && tot > 0){
      xstats.style.display = "grid";
      $("#xt-games").textContent = (d.count || games.length);
      $("#xt-hours").textContent = Math.round(tot).toLocaleString() + " h";
      $("#xt-ach").textContent = ach > 0 ? ach.toLocaleString() : "—";
      $("#xt-top").textContent = best ? best.name : "—";
      $("#xt-top").style.fontSize = (best && best.name.length > 12) ? "15px" : "";
    }

    /* 按时长降序，无数据排最后 */
    var sorted = games.slice().sort(function(a, b){
      var ha = Number(a.hours), hb = Number(b.hours);
      return (isNaN(hb) ? -1 : hb) - (isNaN(ha) ? -1 : ha);
    });
    var maxH = 1;
    sorted.forEach(function(g){ if (g.hours > maxH) maxH = g.hours; });

    xgrid.innerHTML = "";
    sorted.forEach(function(g, i){
      var a = document.createElement("a");
      a.className = "xcard";
      a.href = g.store || "https://www.xbox.com/zh-CN/play/user/ZFSN114514";
      a.target = "_blank"; a.rel = "noopener";

      var h = Number(g.hours);
      var hasT = !isNaN(h) && h > 0;
      var pct = hasT ? Math.max(3, Math.round((h / maxH) * 100)) : 0;
      var achDone = Number(g.achievements_done) || 0;
      var achTot = Number(g.achievements_total) || 0;

      var poster = g.cover
        ? '<img src="' + esc(g.cover) + '" alt="' + esc(g.name) + ' 的游戏封面" loading="lazy" data-fb-label="' + esc((g.name || "X").slice(0, 2)) + '" onerror="__zfsnCoverFallback(this)">'
        : '<div class="xph">' + esc((g.name || "X").slice(0, 2)) + '</div>';

      a.innerHTML =
        '<div class="xposter">' + poster +
          '<span class="xrank">#' + (i + 1) + '</span>' +
          (achTot > 0 ? '<span class="xach">' + achDone + '/' + achTot + '</span>' : '') +
          '<div class="xmeta">' +
            '<div class="xn" title="' + esc(g.name) + '">' + esc(g.name) + '</div>' +
            (hasT
              ? '<div class="xh"><span class="t">' + esc(g.playtime || (h + "h")) + '</span>' +
                '<span class="bar"><i style="width:' + pct + '%"></i></span></div>'
              : '<div class="xh"><span class="t" style="color:#6a7a6a">暂无数据</span>' +
                '<span class="bar nodata"><i style="width:0"></i></span></div>') +
          '</div>' +
        '</div>';
      xgrid.appendChild(a);
    });
  }

  var loadXboxDataPending;
  function loadXboxData(){
    if (loadXboxDataPending) return loadXboxDataPending;
    loadXboxDataPending = fetchSiteData("xbox_games.json")
    .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(renderXbox)
    .catch(function(){ renderXbox(XFALLBACK); }).finally(function(){ loadXboxDataPending = null; });
    return loadXboxDataPending;
  }

  if (needFeed("steam")) whenIdle(loadXboxData, 2500);

  function addDataRefresh(label, loader){
    if (!label) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "data-refresh";
    button.textContent = "↻ 刷新数据";
    button.addEventListener("click", function(){
      button.disabled = true;
      button.textContent = "读取中…";
      Promise.resolve(loader()).finally(function(){
        button.disabled = false;
        button.textContent = "↻ 刷新数据";
      });
    });
    label.insertAdjacentElement("afterend", button);
  }
  addDataRefresh(scount, loadSteamData);
  addDataRefresh(bcount, loadBiliData);
  addDataRefresh(xcount, loadXboxData);

  /* ═══ 留言板 ═══ */
  var glist = $("#glist"), gcount = $("#g-count"), gmine = $("#g-mine");
  var gmask = $("#gmask"), gname = $("#gmname"), gtext = $("#gmtext");
  var gmloc = $("#gmloc"), gmerr = $("#gmerr"), gsubmit = $("#gsubmit");
  var gmorewrap = $("#gmorewrap"), gmorebtn = $("#gmorebtn"), gmoretxt = $("#gmoretxt");
  var modalOpener = null;   // 打开弹窗前的焦点元素，关闭后归还

  var MSG_ALL = [];
  var MSG_SHOWN = 0;
  var G_BATCH = 12;
  var myGeo = null;

  /* ── 后端服务地址探测 ──────────────────────────────────
     页面可能通过多种方式打开，后端地址各不相同：
       · https://api.zfsnnb.dpdns.org → 隧道（**当前线上方案**）
       · http://localhost:3000        → 同源，最省事
       · http://域名:3000             → 同源（公网直连方案）
       · https://域名:3443            → 同源（本机自签名 HTTPS 方案）
       · http://localhost:88          → 同源不通，需跨到 :3000
       · http://192.168.x.x:88        → 同上，用当前主机名的 3000
       · file://                      → 只能写死 localhost:3000
     所以列出所有候选地址并发探测 /api/health，取**优先级最高的那个成功地址**。

     ★ 线上现状（2026-10 起）：
       静态页挂在 Cloudflare Workers（https://www.zfsnnb.dpdns.org），
       接口由家里的 Node 后端经 **Cloudflare 隧道** 暴露为
       https://api.zfsnnb.dpdns.org。两端都是 https，且证书由
       Cloudflare 签发（受信），所以既没有混合内容问题，
       访客也不会看到自签名证书的"不安全"警告。
       隧道请求路径：访客 → CF 边缘(LAX) → 家里 cloudflared → Node:3000，
       实测 TTFB ≈ 1.0s。

     ⚠ 四个必须避开的坑：
       1. 缓存污染 —— sessionStorage 里可能残留上次的地址（比如上次用
          localhost 打开、这次用公网域名），换个浏览器标签就失效。
          所以缓存命中后仍要复验，失败就重跑全量探测。
       2. 端口相同即同源 —— 判断"同源"要看 location.port，不能只看协议。
       3. 混合内容 —— https 页面请求 http 接口会被浏览器直接拦掉
          （请求根本发不出去，表现为接口静默失败）。所以候选地址的
          协议必须跟页面一致，不能"反正都试一遍"。
          例外：http://localhost 与 http://127.0.0.1 被浏览器视为
          可信来源，https 页面下也允许请求，所以可以保留。
       4. CF 只代理固定端口 —— 免费版 Cloudflare 只回源
          80/443/8080/8443/2052/2053/2082/2083/2086/2087/2095/2096。
          **:3443 不在名单里**，写 `https://域名:3443` 是连不上的
          （旧版本的提示文案就是踩了这个坑，已改）。
     ──────────────────────────────────────────────────── */
  var API_BASE = "";          // 探测完成前为空
  /* 媒体（背景图/GIF、头像）在 8443 镜像上必须直连 443：
     同源 /media 走 IIS ARR 反代，5.8MB 的 GIF 实测几十秒都拉不完；
     直连主站边缘只要一两秒。媒体是公开资源，不依赖 Cookie。
     普通线上访问保持空字符串，继续走同源。 */
  var MEDIA_BASE = (location.hostname === "zfsnnb.dpdns.org" &&
    location.port && location.port !== "443") ? "https://www.zfsnnb.dpdns.org" : "";
  var API_READY = null;       // Promise
  var API_CACHE_KEY = "zfsn_api_base";

  /* 线上使用同源；localhost 静态预览可连接线上 Cloudflare Worker。 */
  function apiCandidates(){
    var proto = location.protocol;
    if (proto !== "http:" && proto !== "https:") return [];
    var host = location.hostname || "";
    var isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host);
    var isLanPreview = location.origin === "http://192.168.0.100:88";
    /* 本地镜像（apex 域名带自定义端口，或局域网 IP）：同源优先，线上 Worker 兜底。
     *
     * 为什么不直接优先直连：本站的语音房间、后台会话都依赖 Cookie，跨源请求
     * 不会带上 Cookie（也不接受 Set-Cookie），优先走绝对地址会把这些功能弄坏。
     * 但同源那条路是 IIS 用 ARR 反代的，首屏并发一高代理侧就掐连接
     * （IIS 日志 502 substatus 3，win32 12030 / 64），所以留一个线上地址兜底：
     * 同源探不通时自动切过去，至少不会整块功能不可用。
     * 线上（www 域名）依旧只有 ""，行为不变。 */
    if (isLocalHost || isLanPreview || (host === "zfsnnb.dpdns.org" && location.port !== "")) {
      return ["", "https://www.zfsnnb.dpdns.org"];
    }
    return [""];
  }

  /* 请求并发闸门。
   *
   * 本地 IIS 用 ARR 反代到 Cloudflare 时，每个 API 请求都要在 http.sys 里开一条
   * 到本机代理的隧道。实测并发 8 个 → 4 个立刻 502（IIS 日志 substatus 3，
   * win32 12030 ERROR_WINHTTP_CONNECTION_ERROR / 64 ERROR_NETNAME_DELETED，
   * 即代理侧把连接掐了）；并发 3 个则全部正常。
   * 线上同源（CF 边缘）没有这个问题，所以只是把并发压到 2，不影响线上体验。
   */
  var API_MAX_CONCURRENT = 2;
  var apiActive = 0;
  var apiQueue = [];

  function slot(fn){
    return new Promise(function(resolve, reject){
      function run(){
        apiActive++;
        var p;
        try { p = fn(); } catch (e) { done(); reject(e); return; }
        p.then(function(v){ done(); resolve(v); },
               function(e){ done(); reject(e); });
      }
      function done(){
        apiActive--;
        var next = apiQueue.shift();
        if (next) next();
      }
      if (apiActive < API_MAX_CONCURRENT) run();
      else apiQueue.push(run);
    });
  }

  function probe(base){
    /* ★ 超时给到 8000ms：本地 IIS 用 ARR 反代到 Cloudflare 时，请求要经过
       http.sys → ARR → 本机代理 → 境外边缘，冷连接实测 2.4~7.0s（复用了
       连接才会掉到 0.3s）。原来 3500ms 的预算会让首次加载大概率被误判成
       "后端挂了"，表现为留言板直接显示"留言服务暂时连不上"。
       另外网络层瞬断（ERR_CONNECTION_RESET / 502）会立刻失败，这种快速失败
       自动重试一次，比干等 8 秒划算。 */
    function attempt(left){
      return new Promise(function(resolve){
        var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
        var timedOut = false;
        var timer = setTimeout(function(){
          timedOut = true;
          if (ctl) ctl.abort();
          resolve(null);
        }, 10000);
        // 同源请求会被浏览器/CDN 缓存，加时间戳绕过
        var url = (base || "") + "/api/health" + (base ? "" : "?_=" + Date.now());
        slot(function(){
          return fetch(url, { signal: ctl ? ctl.signal : undefined, cache: "no-store" });
        })
          .then(function(r){
            // ⚠ 非 2xx（尤其是 ARR 反代偶发的 502）也算可重试的失败。
            //   原来这里直接返回 null，导致重试逻辑根本走不到，一次抖动就判死。
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.json();
          })
          .then(function(d){
            clearTimeout(timer);
            resolve(d && d.ok ? (base || "") : null);
          })
          .catch(function(){
            clearTimeout(timer);
            if (timedOut) { resolve(null); return; }
            // 瞬断：再试一次（失败得很快，代价可控）
            if (left > 0) { resolve(attempt(left - 1)); return; }
            resolve(null);
          });
      });
    }
    return attempt(2);
  }

  function detectAPI(){
    if (API_READY) return API_READY;

    var cached = null;
    try { cached = sessionStorage.getItem(API_CACHE_KEY); } catch (e) {}

    // 缓存值必须仍在当前候选列表里才可信 —— 否则说明用户换了访问方式
    var bases = apiCandidates();
    var cacheValid = (cached !== null && cached === bases[0]);

    /* 并发探测所有候选，但**不等全部返回**：
       一旦"优先级最高的那个成功候选"确定，就立刻收工。
       原因：候选里有走不通的地址（如 Cloudflare 不代理的 :3443，连接会一直挂到
       超时），若用 Promise.all 等全部返回，隧道明明 1s 就通了也要白等满 3.5s。
       规则：候选 i 成功时，只有排在它前面的候选都已落败，它才是最优解。 */
    function raceAll(list){
      return new Promise(function(resolve){
        var n = list.length;
        if (!n) return resolve(null);
        var res = new Array(n);          // undefined=未定论 / null=失败 / 字符串=成功
        var settledCount = 0;
        var done = false;

        function finish(v){
          if (done) return;
          done = true;
          if (v !== null){ try { sessionStorage.setItem(API_CACHE_KEY, v); } catch (e) {} }
          resolve(v);
        }
        // 从前往后扫：遇到未定论就返回 undefined（还得等），否则返回最优（或 null=全败）
        function bestSoFar(){
          for (var i = 0; i < n; i++){
            if (res[i] === undefined) return undefined;
            if (res[i] !== null) return res[i];
          }
          return null;
        }

        list.forEach(function(base, i){
          probe(base).then(function(v){
            if (done) return;
            res[i] = v;
            settledCount++;
            if (settledCount === n){ finish(bestSoFar()); return; }
            var b = bestSoFar();
            if (b !== undefined) finish(b);
          });
        });
      });
    }

    API_READY = cacheValid
      // 先复验缓存；失效就重跑全量
      ? probe(cached).then(function(ok){
          return (ok !== null) ? ok : raceAll(bases);
        })
      : raceAll(bases);

    // 探测完成后刷新对应 UI
    API_READY.then(function(base){
      API_BASE = (base === null) ? null : (base || "");
      if (window.__zfsnOnAPIReady) window.__zfsnOnAPIReady(base);
      // 作品墙依赖后端数据，等地址确定后再加载。
      if (needFeed("works") && window.__zfsnLoadGallery) window.__zfsnLoadGallery();
    });

    return API_READY;
  }

  /* 带重试的 fetch。
   *
   * 本机 IIS 走 ARR 反代到 Cloudflare 时，链路偶发返回 502/503/504 或直接
   * 断连（一次抓包实测：同一页面首轮 3 个接口全 502，强制重载后全部 200）。
   * 不做重试就会出现"留言板时好时坏"，且失败态要整页刷新才能恢复。
   *
   * 只对幂等请求重试 —— POST 提交留言万一上游已写入，重试会造成重复留言。
   */
  function fetchRetry(url, opts, tries){
    tries = (tries == null) ? 3 : tries;
    var method = ((opts && opts.method) || "GET").toUpperCase();
    var idempotent = (method === "GET" || method === "HEAD");
    var retryable = function(status){
      return status === 502 || status === 503 || status === 504;
    };
    function again(){
      return new Promise(function(res){
        setTimeout(res, 450);
      }).then(function(){ return fetchRetry(url, opts, tries - 1); });
    }
    /* 单次尝试超时：ARR 反代在代理侧卡住时，请求会既不返回也不报错，
       fetch 会一直挂着 —— 那样重试分支永远走不到，页面只能等到外层放弃。
       12s 覆盖了实测最慢的冷连接（约 7s），超时就当成可重试的失败。 */
    var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var timer = null;
    var timedOut = false;
    var ropts = opts;
    if (ctl){
      ropts = Object.assign({}, opts, { signal: ctl.signal });
      timer = setTimeout(function(){ timedOut = true; ctl.abort(); }, 12000);
    }
    function clear(){ if (timer) { clearTimeout(timer); timer = null; } }
    return fetch(url, ropts).then(function(r){
      clear();
      if (idempotent && tries > 1 && retryable(r.status)) return again();
      return r;
    }, function(err){
      clear();
      // 调用方主动取消 → 原样抛出；超时导致的 abort → 视为可重试
      if (err && err.name === "AbortError" && !timedOut) throw err;
      if (idempotent && tries > 1) return again();
      throw err;
    });
  }

  /* ═══ 私密作品（PIN）状态 ═══
   *
   * token 存在 sessionStorage：关掉标签页就失效，比 localStorage 干净
   * （共用电脑时不会留下长期后门）。它只是 HMAC 签名的一张票，
   * 真正的校验永远在服务端 —— 前端存不存在、存哪都不影响安全性。
   */
  var VAULT = {
    token: "",        // 解锁票；空 = 未解锁
    exp: 0,           // 票的过期时间戳（服务端也会校验，这里只用于提前清理）
    has: false,       // 站点是否存在私密作品
    open: false,      // 文件夹当前是否展开
    loading: false,
    items: []
  };
  var VAULT_KEY = "zfsn_vault_ticket";
  var PIN_LEN = 4;
  var pinBuf = "";
  var pinBusy = false;

  /** 票据存取（sessionStorage 在隐私模式下可能直接抛错，一律兜住） */
  function vaultSaveTicket(token, exp){
    VAULT.token = token || "";
    VAULT.exp = Number(exp) || 0;
    try {
      if (token) sessionStorage.setItem(VAULT_KEY, JSON.stringify({ token: token, exp: VAULT.exp }));
      else sessionStorage.removeItem(VAULT_KEY);
    } catch (_) { /* 存不了就只保留在内存里，本次会话仍然可用 */ }
  }

  function vaultLoadTicket(){
    try {
      var raw = sessionStorage.getItem(VAULT_KEY);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (o && o.token && (!o.exp || Number(o.exp) > Date.now())){
        VAULT.token = o.token;
        VAULT.exp = Number(o.exp) || 0;
      } else {
        sessionStorage.removeItem(VAULT_KEY);
      }
    } catch (_) { /* 坏数据当没有 */ }
  }

  /* 统一请求：先确保后端地址已探测出来 */
  function api(path, opts){
    opts = opts || {};
    opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    // 带着解锁票请求所有接口：公开接口会忽略它，私密作品接口认它。
    // 这样详情页、点赞、评论不用各自处理鉴权 —— 一处注入，处处生效。
    if (VAULT.token) opts.headers["x-private-token"] = VAULT.token;
    return detectAPI().then(function(base){
      if (base === null){
        /* ⚠ 不要在这里写「请去启动 D:\ZFSN-server\server.js」——
           站点已迁到 Workers，页面与接口同源，**不存在**需要你手动启动的本地后端
           （那个 ZFSN-Web-Backend 计划任务也已禁用）。
           访客看到这种提示只会以为要自己装个 Node 服务，纯误导。
           具体的排查指引交给 backendHelp() 按当前协议给出。 */
        throw new Error("本站接口暂时无法访问（页面与接口同源，探测未通过）");
      }
      return slot(function(){ return fetchRetry(base + path, opts); });
    }).then(function(r){
      return r.json().catch(function(){ throw new Error("服务返回异常 (HTTP " + r.status + ")"); })
        .then(function(d){
          if (!r.ok || d.ok === false) throw new Error(d.error || ("HTTP " + r.status));
          return d;
        });
    }).catch(function(err){
      /* 把底层网络错误翻译成人话。
       * 原来 abort/断网时会直接把 "signal is aborted without reason" 显示在
       * PIN 弹层上 —— 用户完全看不懂，还以为是自己的问题。 */
      var m = (err && err.message) || "";
      if (/aborted|Failed to fetch|NetworkError|network error|Load failed|ERR_/i.test(m)){
        throw new Error("网络有点慢，请再试一次");
      }
      throw err;
    });
  }

  function geoIcon(){
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
  }


  function makeMsgItem(m){
    var d = document.createElement("div");
    d.className = "gitem";
    var initial = (m.name || "?").slice(0, 1).toUpperCase();
    var loc = (m.geo && m.geo.region) || "";
    var imgs = Array.isArray(m.images) ? m.images : [];
    var voices = Array.isArray(m.voices) ? m.voices : [];
    /* 已登录用户留言带头像，其余保持首字母 */
    var mav = String(m.avatar || "").trim();
    var mavOk = mav && (/^\/[\w\-./%]+$/.test(mav) || /^https:\/\//i.test(mav));
    var avHtml = mavOk
      ? '<span class="av av-img"><img src="' + esc(mav) + '" alt="" loading="lazy" referrerpolicy="no-referrer"></span>'
      : '<span class="av">' + esc(initial) + '</span>';

    var attachHtml = "";
    if (imgs.length){
      attachHtml += '<div class="msg-imgs">' + imgs.map(function(u, i){
        return '<img src="' + mediaUrl(u) + '" alt="留言附带的图片 ' + (i + 1) + '" loading="lazy" referrerpolicy="no-referrer">';
      }).join("") + '</div>';
    }
    if (voices.length){
      attachHtml += voices.map(function(v){
        var dur = v && v.duration ? Math.round(v.duration) : 0;
        return '<div class="msg-voice">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/></svg>' +
          '<audio src="' + mediaUrl(v.url) + '" controls preload="none"></audio>' +
          (dur ? '<b>' + dur + 's</b>' : '') +
        '</div>';
      }).join("");
    }

    d.innerHTML =
      '<header>' +
        avHtml +
        '<span class="who">' + esc(m.name) + '</span>' +
        (loc ? '<span class="loc">' + geoIcon() + esc(loc) + '</span>' : '') +
        '<span class="when">' + esc(m.time || "") + '</span>' +
      '</header>' +
      '<div class="body">' + esc(m.text) + '</div>' +
      attachHtml;

    // 正文超过 6 行会被 CSS 折叠，点一下展开看全文。
    // 只给"真的被截断"的加交互，短留言点了没反应反而奇怪。
    // ⚠ 判定不能在这里做 —— 此时元素还没进 DOM，量不出宽度，见 markClamped。
    return d;
  }

  /** 判定留言卡是否被 CSS 截断，需要折叠交互。
   *
   * ⚠⚠ 必须在卡片**已插入 DOM 且所在页面可见**之后再测，两者缺一不可：
   *   1. 脱离文档流时宽度为 0 → 文字每行一个字 → scrollHeight 暴涨 →
   *      **所有留言都被误判成需要折叠**
   *   2. 在 display:none 的页面里 → scrollHeight/clientHeight **全是 0** →
   *      `0 > 0+4` 为假 → **该折叠的长留言反而没折叠**
   *   第 2 条尤其隐蔽：留言数据是启动时就拉好的，那时 #guest 还不可见。
   *   所以除了插入后立刻判一次，切页时还要 `__zfsnRemarkClamped` 再判一次。
   *
   * 幂等：已处理过的卡片直接跳过，避免切页多次后重复绑定 click。
   */
  function markClamped(card){
    if (card.__clampChecked) return;
    var body = card.querySelector(".body");
    if (!body) return;
    // 页面不可见时量不出真实高度，留待可见时再判（不要标记 __clampChecked）
    if (!body.clientHeight) return;
    card.__clampChecked = true;
    if (body.scrollHeight > body.clientHeight + 4){
      card.classList.add("clamped");

    } else {
      card.classList.remove("clamped", "open");
    }
  }

  /** 切到留言页时重新判定全部卡片的折叠状态（见 markClamped 注释第 2 条）。 */
  window.__zfsnRemarkClamped = function(force){
    if (!glist) return;
    var cards = glist.querySelectorAll(".gitem");
    for (var i = 0; i < cards.length; i++) {
      var wasOpen = cards[i].classList.contains("open");
      if (force) { cards[i].__clampChecked = false; cards[i].classList.remove("open"); }
      markClamped(cards[i]);
      if (force && wasOpen && cards[i].classList.contains("clamped")) cards[i].classList.add("open");
    }
  };
  // One delegated listener survives repeated theme/layout measurements.
  glist.addEventListener("click", function(event){
    if (event.target.closest("a,button,audio,video,input,.msg-imgs")) return;
    var card = event.target.closest(".gitem.clamped");
    if (card) card.classList.toggle("open");
  });
  function refreshGuestLayout(){ requestAnimationFrame(function(){ window.__zfsnRemarkClamped(true); }); }
  document.addEventListener("zfsn:appearance", refreshGuestLayout);
  document.querySelectorAll('link[id$="-theme"]').forEach(function(link){link.addEventListener("load",refreshGuestLayout);});
  if (window.ResizeObserver) {
    var guestWidth = 0;
    new ResizeObserver(function(entries){
      var width = entries[0].contentRect.width;
      if (width !== guestWidth) { guestWidth = width; refreshGuestLayout(); }
    }).observe(glist);
  }

  /* ── 渲染策略：grid 网格，DOM 顺序即时间顺序 ──────────────
     留言列表是 grid（见 app.css 的 .glist），列数由 CSS 决定，
     JS 只负责按 MSG_ALL 的时间倒序依次 append —— 不做任何分列计算。

     ★ 为什么回到最朴素的「依次 append」：
       试过三种方案，最终选 grid，原因是**阅读顺序天然正确**：
         · CSS columns：column-fill:balance 按「均衡」分配、与时间无关，
           最新的一批挤满第一列 → 时间顺序在列间乱跳
         - JS 最短列优先：卡片等高时退化成 round-robin（0/3/6/9 | 1/4/7/10…），
           顺序照样乱
         - JS 按序填充 + flex 分列：时间顺序对了，但各列底部参差
         - grid（现行）：行内从左到右、换行往下 = 严格时间倒序。
           代价只是同一行里短留言下方留空 —— 用户试过三种后认可这个取舍。
       **别再改回 columns 或最短列优先**，那两种都会打乱时间顺序。 */
  function gAppendBatch(){
    if (MSG_SHOWN >= MSG_ALL.length) return;
    var end = Math.min(MSG_SHOWN + G_BATCH, MSG_ALL.length);
    var frag = document.createDocumentFragment();
    for (var i = MSG_SHOWN; i < end; i++){
      var el = makeMsgItem(MSG_ALL[i]);
      el.__idx = i;                 /* 供测试按时间顺序挂桩数据 */
      el.setAttribute("data-idx", i);
      frag.appendChild(el);
    }
    glist.appendChild(frag);
    /* 插入 DOM 后再判折叠 —— 此时宽度已确定，量出来的高度才可信。
       若此刻所在页面还不可见，markClamped 内部会跳过，等切页时补判。 */
    for (var k = MSG_SHOWN; k < end; k++){
      markClamped(glist.querySelector('.gitem[data-idx="' + k + '"]'));
    }
    MSG_SHOWN = end;
    gUpdateMore();
  }

  function gUpdateMore(){
    var left = MSG_ALL.length - MSG_SHOWN;
    if (left > 0){
      gmorewrap.style.display = "block";
      gmorebtn.textContent = "加载更多（还有 " + left + " 条）";
      gmoretxt.textContent = "已显示 " + MSG_SHOWN + " / " + MSG_ALL.length + " 条";
    } else {
      gmorewrap.style.display = "block";
      gmorebtn.style.display = "none";
      gmoretxt.textContent = MSG_ALL.length ? ("已显示全部 " + MSG_ALL.length + " 条留言") : "还没有留言，来抢第一条吧";
    }
  }

  function renderMessages(list){
    MSG_ALL = (list || []).slice();
    MSG_SHOWN = 0;
    glist.innerHTML = "";
    if (!MSG_ALL.length){
      glist.innerHTML = '<div class="gempty"><span class="ic">◇</span><div class="t">还没有人留言 — 写下第一条吧</div></div>';
      gUpdateMore();
      return;
    }
    gAppendBatch();
  }

  /* 发表留言成功后把新留言直接插到最前面，不再 loadMessages() 重拉整页。
     后端已经返回完整 item（含图片/语音 URL），这里只做一次局部插入。 */
  function prependMessage(m){
    if (!m || !glist) return;
    var empty = glist.querySelector(".gempty");
    if (empty) glist.innerHTML = "";
    MSG_ALL.unshift(m);
    MSG_SHOWN = Math.min(MSG_SHOWN + 1, MSG_ALL.length);
    var el = makeMsgItem(m);
    el.__idx = 0;
    el.setAttribute("data-idx", "0");
    glist.insertBefore(el, glist.firstChild);
    /* 现有卡片的 data-idx 整体后移一位，保证「加载更多」仍从正确位置继续。 */
    var cards = glist.querySelectorAll(".gitem");
    for (var i = 1; i < cards.length; i++){
      cards[i].__idx = i;
      cards[i].setAttribute("data-idx", String(i));
    }
    markClamped(el);
    gUpdateMore();
    if (gcount){
      var cur = parseInt(String(gcount.textContent || "").replace(/[^\d]/g, ""), 10);
      gcount.textContent = isNaN(cur) ? String(MSG_ALL.length) : String(cur + 1);
    }
  }

  /* 后端连不上时给出可操作的排查指引。
     要点：区分"访问者是不是本机"——本机多半是服务没启动，
     外部访客则多半是端口没映射到公网，两者的解法完全不同。 */
  /* 接口连不上时给访客看的排查提示。
   *
   * ⚠⚠ 2026-10-05 重写：原文案已整体过时。
   *   它建立在一个**已经废弃的架构假设**上 —— 「页面在 CF 静态资源，
   *   后端在家里那台机器上，经 cloudflared 隧道暴露」，于是给出了
   *   旧文案让人「去跑 D:\ZFSN-server\启动服务.bat」「看 ZFSN-Cloudflare-Tunnel
   *   计划任务是否在运行」—— 那套东西现在全都不再是本站的组成部分。
   *   这类指引。
   *
   *   现在的实际架构：页面与 /api/* **同源**，都由 Worker 提供
   *   （见 apiCandidates() 注释 ① 与 wrangler.toml 的 run_worker_first 路径列表）。
   *   家里那台机器上的 node server.js 已不再被调用 ——
   *   对应的 ZFSN-Web-Backend 计划任务也已禁用。
   *   按旧文案去操作会让人白折腾，且完全找不到问题所在。
   *
   * 判据改成「同源 /api/* 是否可达」，这才是现在唯一相关的分叉。 */
  function backendHelp(){
    var lines = [];
    var proto = location.protocol;
    var isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname || "") || location.origin === "http://192.168.0.100:88";

    if (isLocal){
      lines.push('本地预览会优先连接本地 Worker；本地没有接口时，连接 ' +
        '<code>https://www.zfsnnb.dpdns.org</code> 的 Cloudflare 后端。');
      lines.push('请确认线上 Worker 已更新并允许 localhost、127.0.0.1 和当前 IIS 地址的跨域访问，' +
        '再检查浏览器网络面板中的 <code>/api/health</code>。也可使用 ' +
        '<code>npm run dev</code> 启动隔离的本地 Worker。');
    } else if (proto === "https:"){
      lines.push('本站的页面与接口<b style="color:#cfe3f5">同源</b>（都由 Cloudflare Workers 提供），' +
        '正常情况下不会出现这个提示。');
      lines.push('如果你是访客：多半是站点临时故障或网络问题，稍后再试即可。');
      lines.push('如果你是站主：优先看 Cloudflare 面板里 Worker 的实时日志与 ' +
        '<code style="color:#cfe3f5">wrangler tail</code>，' +
        '接口异常时 D1 / KV 绑定报错也会走到这里。');
    } else {
      lines.push('当前页面是 <b style="color:#ff8a9c">http</b> 协议，' +
        '而线上服务要求 https —— 浏览器可能按「混合内容」拦掉接口请求。');
      lines.push('请改用 <b style="color:#cfe3f5">https://' +
        location.hostname + '</b> 访问。');
    }
    return lines.join("<br>");
  }

  var msgRequested = false;
  function loadMessages(){
    msgRequested = true;
    // 缓存先出内容：留言页不必等接口往返；后台刷新失败时也能看到上次的留言。
    var cached = dataCacheGet("messages");
    if (cached && Array.isArray(cached.items)){
      renderMessages(cached.items);
      if (gcount) gcount.textContent = cached.count;
    }
    api("/api/messages").then(function(d){
      if (d && Array.isArray(d.items)) dataCacheSet("messages", d);
      renderMessages(d.items);
      if (gcount) gcount.textContent = d.count;
    }).catch(function(e){
      if (cached && Array.isArray(cached.items)) return;
      glist.innerHTML = '<div class="gempty"><span class="ic">⚠</span>' +
        '<div class="t">留言服务暂时连不上</div>' +
        '<div style="margin-top:12px;font-size:11.5px;color:var(--muted);line-height:2;text-align:left;max-width:460px;margin-left:auto;margin-right:auto">' +
        backendHelp() +
        '<div style="margin-top:10px;color:var(--muted);font-size:10.5px">技术信息：' + esc(e.message) + '</div>' +
        '</div>' +
        '<button type="button" class="data-refresh" id="g-retry" style="margin-top:14px">↻ 重试</button></div>';
      var retry = glist.querySelector("#g-retry");
      if (retry) retry.addEventListener("click", loadMessages);
      if (gcount) gcount.textContent = "—";
    });
  }

  function loadMyGeo(){
    api("/api/geo").then(function(d){
      myGeo = d;
      if (gmloc) gmloc.textContent = d.region || "未知";
      if (gmine) gmine.textContent = d.region || "未知";
    }).catch(function(){
      if (gmloc) gmloc.textContent = "识别失败";
      if (gmine) gmine.textContent = "—";
    });
  }

  function openModal(){
    gmerr.textContent = "";
    modalOpener = document.activeElement;
    gmask.classList.add("on");
    document.body.classList.add("locked");
    ensureMe();
    applyIdentity();
    // 「我的位置」平时推迟加载；弹窗打开时若还没结果就立刻补拉
    if (!myGeo) loadMyGeo();
    // Turnstile：首次打开弹窗才拉取 sitekey + 渲染 widget（未配置则零开销）
    tsPrepare();
    // 重置附件：之前留的图、录音；避免上次写一半的内容混进来
    pendingImages = [];
    pendingVoice = null;
    if (typeof renderAttachPreview === "function") renderAttachPreview();
    setTimeout(function(){ gname.focus(); }, 180);
  }
  function closeModal(){
    gmask.classList.remove("on");
    document.body.classList.remove("locked");
    // 关弹窗时如果还在录，必须停 —— 否则麦克风指示灯一直亮
    if (mediaRecorder && mediaRecorder.state === "recording"){
      mediaRecorder.stop();
    }
    // 焦点归还到打开弹窗的按钮，避免 Tab 落到背景页面
    if (modalOpener && modalOpener.focus){
      try { modalOpener.focus(); } catch (_) { /* 元素可能已移除 */ }
    }
  }

  /* ── 附件状态：图片数组 + 单条录音 ── */
  var pendingImages = [];          // [{ dataUrl, name, size }]
  var pendingVoice  = null;        // { dataUrl, duration }
  var mediaRecorder = null;
  var recChunks = [];
  var recStartTs = 0;
  var recTimer = null;
  var imgInput   = $("#gmimg");
  var imgCnt    = $("#gmimg-cnt");
  var recBtn    = $("#gmrec");
  var recLabel  = $("#gmrec-label");
  var preview   = $("#gm-preview");

  function renderAttachPreview(){
    var html = "";
    pendingImages.forEach(function(img, idx){
      html += '<div class="attach-thumb" title="' + esc(img.name || "") + '">' +
        '<img src="' + img.dataUrl + '" alt="待发送的图片：' + esc(img.name || "未命名") + '">' +
        '<span class="attach-thumb-x" data-imgidx="' + idx + '" role="button">×</span>' +
      '</div>';
    });
    if (pendingVoice){
      html += '<div class="attach-voice">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/></svg>' +
        '<audio src="' + pendingVoice.dataUrl + '" controls></audio>' +
        '<span class="attach-voice-dur">' + pendingVoice.duration + 's</span>' +
        '<span class="attach-voice-x" data-rmv="1" title="取消录音" role="button">×</span>' +
      '</div>';
    }
    preview.innerHTML = html;
    imgCnt.textContent = pendingImages.length ? "× " + pendingImages.length : "";
    preview.querySelectorAll("[data-imgidx]").forEach(function(x){
      x.addEventListener("click", function(){
        pendingImages.splice(parseInt(x.getAttribute("data-imgidx"), 10), 1);
        renderAttachPreview();
      });
    });
    var rv = preview.querySelector("[data-rmv]");
    if (rv) rv.addEventListener("click", function(){
      pendingVoice = null;
      renderAttachPreview();
    });
  }

  /* 图片选择：限制 4 张、5MB/张；用 FileReader 转 dataURL。
   * 不走 fetch/upload，是因为留言需要一次性 POST，把 base64 嵌进去最简单。 */
  imgInput.addEventListener("change", function(){
    var files = Array.from(imgInput.files || []);
    for (var i = 0; i < files.length; i++){
      if (pendingImages.length >= 4) break;
      (function(f){
        if (!/^image\//i.test(f.type)) { gmerr.textContent = "「" + f.name + "」不是图片"; return; }
        if (f.size > 5*1024*1024){ gmerr.textContent = "「" + f.name + "」超过 5MB，已跳过"; return; }
        var r = new FileReader();
        r.onload = function(ev){
          pendingImages.push({ dataUrl: ev.target.result, name: f.name, size: f.size });
          renderAttachPreview();
        };
        r.readAsDataURL(f);
      })(files[i]);
    }
    imgInput.value = "";   // 清空以便重复选同一张
  });

  /* 录音：MediaRecorder 直接拿麦克风流，结束时拼 Blob 再 dataURL。
   * 注意浏览器要求：localhost 或 https 才放行 getUserMedia；
   * 公网 https (api.zfsnnb.dpdns.org) 走 CF 隧道，但页面本身在
   * www.zfsnnb.dpdns.org（CF Workers）—— 也是 https，没问题。 */
  recBtn.addEventListener("click", function(){
    if (mediaRecorder && mediaRecorder.state === "recording"){
      mediaRecorder.stop();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      gmerr.textContent = "当前浏览器不支持录音（需 HTTPS / localhost）";
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function(stream){
      recChunks = [];
      var mime = (typeof MediaRecorder.isTypeSupported === "function" &&
                  MediaRecorder.isTypeSupported("audio/webm;codecs=opus"))
                  ? "audio/webm;codecs=opus" : "";
      mediaRecorder = mime ? new MediaRecorder(stream, { mimeType: mime })
                            : new MediaRecorder(stream);
      mediaRecorder.ondataavailable = function(e){
        if (e.data && e.data.size) recChunks.push(e.data);
      };
      mediaRecorder.onstop = function(){
        clearInterval(recTimer);
        recBtn.classList.remove("rec");
        recLabel.textContent = "录音";
        stream.getTracks().forEach(function(t){ t.stop(); });
        var blob = new Blob(recChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        if (!blob.size){ return; }
        if (blob.size > 4*1024*1024){
          gmerr.textContent = "录音超过 4MB，已自动丢弃（再短一点）";
          pendingVoice = null;
          renderAttachPreview();
          return;
        }
        var r = new FileReader();
        r.onload = function(ev){
          var dur = Math.max(1, Math.round((Date.now() - recStartTs) / 1000));
          pendingVoice = { dataUrl: ev.target.result, duration: dur };
          renderAttachPreview();
        };
        r.readAsDataURL(blob);
      };
      mediaRecorder.start();
      recStartTs = Date.now();
      recBtn.classList.add("rec");
      recLabel.textContent = "停止 00:00";
      recTimer = setInterval(function(){
        var s = Math.floor((Date.now() - recStartTs) / 1000);
        recLabel.textContent = "停止 " + Math.floor(s/60) + ":" + (s%60 < 10 ? "0" : "") + (s%60);
      }, 250);
    }).catch(function(err){
      gmerr.textContent = "无法访问麦克风：" + (err.message || err.name || "未知错误");
    });
  });

  $("#g-write").addEventListener("click", openModal);
  $("#gclose").addEventListener("click", closeModal);
  gmask.addEventListener("click", function(e){ if (e.target === gmask) closeModal(); });
  document.addEventListener("keydown", function(e){
    if (!gmask.classList.contains("on")) return;
    if (e.key === "Escape"){ closeModal(); return; }
    if (e.key !== "Tab") return;
    // 焦点陷阱：Tab / Shift+Tab 循环在弹窗内，不落到背景页面
    var focusable = gmask.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])');
    if (!focusable.length) return;
    var first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
  });

  gtext.addEventListener("input", function(){
    $("#gmtext-cnt").textContent = gtext.value.length;
  });

  /* ── Turnstile 人机验证（配置了密钥才启用）──────────────
     流程：首次打开留言弹窗 → GET /api/turnstile 拿 siteKey
       → 有 key 才加载 Cloudflare 脚本并渲染 widget；
       提交时把 token 塞进 body.turnstile，后端拿去 siteverify。
     未配置（siteKey 为空）时整段逻辑静默，与从前完全一致。 */
  var tsBox = $("#gturnstile");
  var tsSiteKey = null, tsWidgetId = null, tsLoading = false, tsScriptLoading = false;
  function tsToken(){ return tsWidgetId !== null && window.turnstile ? turnstile.getResponse(tsWidgetId) : ""; }
  function tsReset(){ if (tsWidgetId !== null && window.turnstile) turnstile.reset(tsWidgetId); }
  window.ZFSNTurnstileReady = function(){ if (tsSiteKey && gmask.classList.contains("on")) tsRender(); };
  function tsLoadScript(){
    if (tsScriptLoading) return;
    tsScriptLoading = true;
    var s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=ZFSNTurnstileReady";
    s.async = 1; s.defer = 1;
    document.head.appendChild(s);
  }
  function tsPrepare(){
    if (tsSiteKey !== null || tsLoading) return;
    tsLoading = true;
    api("/api/turnstile").then(function(d){
      tsSiteKey = (d && d.siteKey) || "";
      tsLoading = false;
      if (tsSiteKey){ tsLoadScript(); if (gmask.classList.contains("on")) tsRender(); }
    }).catch(function(){ tsLoading = false; });
  }
  function tsRender(){
    if (!tsSiteKey || tsWidgetId !== null || !window.turnstile || !tsBox) return;
    tsBox.hidden = false;
    tsWidgetId = turnstile.render(tsBox, {
      sitekey: tsSiteKey,
      theme: "dark",
      language: "zh-cn"
    });
  }

  gsubmit.addEventListener("click", function(){
    ensureMe();
    var name = ME ? ME.name : gname.value.trim();
    var text = gtext.value.trim();
    gmerr.innerHTML = "";
    if (!name){ gmerr.textContent = "请填写名字"; gname.focus(); return; }
    if (!text){ gmerr.textContent = "请填写留言内容"; gtext.focus(); return; }

    // 把附件塞进 body；空数组不发送（节省一点 JSON 体积）
    var body = { name: name, text: text };
    if (pendingImages.length) body.images = pendingImages.map(function(x){ return x.dataUrl; });
    if (pendingVoice)         body.voices = [pendingVoice];
    // Turnstile 已启用时必须带 token（后端没配 secret 会忽略这个字段）
    if (tsSiteKey){
      var token = tsToken();
      if (!token){ gmerr.textContent = "请先完成上方的人机验证"; return; }
      body.turnstile = token;
    }

    gsubmit.disabled = true;
    gsubmit.textContent = "发布中…";
    api("/api/messages", {
      method: "POST",
      body: JSON.stringify(body)
    }).then(function(d){
      gtext.value = "";
      $("#gmtext-cnt").textContent = "0";
      pendingImages = [];
      pendingVoice = null;
      renderAttachPreview();
      closeModal();
      /* 直接把新留言插到列表最前面。不要 loadMessages()：
         那会重新请求并重建整个留言列表，用户会看到页面「刷一遍」。 */
      var item = d && d.item;
      if (!item){
        item = {
          id: "local-" + Date.now(), name: name, text: text, avatar: "",
          ts: Date.now(), time: "", geo: {}, images: [], voices: [], deleted: false
        };
      }
      prependMessage(item);
      // 同步进本地缓存：30 天内再次进留言页，从缓存秒开时也能看到刚发的留言。
      dataCachePatch("messages", function(data){
        if (!Array.isArray(data.items)) return;
        if (!data.items.some(function(x){ return x && x.id === item.id; })) data.items.unshift(item);
        data.count = (Number(data.count) || 0) + 1;
      });
      // 让「我的位置」也刷新一下
      if (!myGeo) loadMyGeo();
    }).catch(function(e){
      var msg = e.message || "发布失败";
      gmerr.innerHTML = esc(msg);
      // 人机验证失败（token 过期/被吃掉）就重置 widget 让访客重验
      if (/人机验证/.test(msg)) tsReset();
      // 后端连不上时，给出可操作的指引
      if (/未启动|Failed to fetch|NetworkError|Load failed/i.test(msg)){
        gmerr.innerHTML = '无法连接后端服务<br>' +
          '<span style="color:#7a7a8c;font-size:11px">' + backendHelp() + '</span>';
      }
    }).then(function(){
      gsubmit.disabled = false;
      gsubmit.textContent = "发布留言";
    });
  });

  gmorebtn.addEventListener("click", gAppendBatch);

  /* ═══ 首页「关于我」 ═══
   * 内容由后台「关于我」标签页维护，存 D1 的 config 表。
   * 只在首页存在容器时拉取 —— 其它页面（作品/详情）不需要这段请求。
   *
   * 渲染要点：
   *   · 纯文本，用 textContent 赋值（不用 innerHTML）—— 从根上杜绝 XSS，
   *     站长自己也省得操心转义。
   *   · 换行靠 CSS 的 white-space:pre-wrap 保留，不做任何 \n → <br> 转换。
   *   · 后端返回 has_content=false（没填 / 全是空白）时整块保持 hidden，
   *     不留一个空壳占位把版式撑开。
   */
  (function initHomeAbout(){
    var box = document.getElementById("home-about");
    if (!box) return;
    var body = document.getElementById("home-about-body");
    if (!body) return;

    api("/api/about").then(function(d){
      if (!d || !d.has_content) return;
      body.textContent = d.text;
      box.hidden = false;
    }).catch(function(){ /* 静默：自我介绍拉不到不影响网站主功能 */ });
  })();

  /* ═══ 首页「接入节点」 ═══
   * 卡片完全由后台「站点设置 → 接入节点」决定（默认 8 个与静态模板一致）。
   * 做法是**原地复用已有 DOM**：按序号逐张改文案/链接/图标/色调，
   * 缺的补一张、多的删一张 —— 这样首次渲染时页面几乎不动（不会闪），
   * 3D 倾斜和聚光也保持在原来那几个元素上。
   */
  (function initHomeNodes(){
    /* 只要首页那一组：游戏库页面里还有一组 .links，不能误伤 */
    var wrap = document.querySelector(".portal-label + .links") || document.querySelector(".links");
    if (!wrap || !document.querySelector(".portal-label")) return;
    var label = document.querySelector(".portal-label .portal-count");

    // 内置图标池：先把静态模板里那 8 个 SVG 收下，再补一批通用图标
    var ICONS = {};
    Array.prototype.forEach.call(wrap.querySelectorAll(".card svg"), function(svg){
      var key = svg.parentElement.getAttribute("data-icon");
      if (key && !ICONS[key]) ICONS[key] = svg.outerHTML;
    });
    var EXTRA = {
      /* 打字练习：后台「接入节点」里图标名是 typing，但模板里没有静态卡片了，
         以前会退化成占位字符「ty」。这里补回原来的键盘图标。 */
      typing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2.6"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 13.5h.01M18 13.5h.01M9.5 13.5h5"/></svg>',
      link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.2-1.2"/></svg>',
      star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m12 3.6 2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z"/></svg>',
      play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 8.6v6.8l5.6-3.4z"/></svg>',
      book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5h6.5A2 2 0 0 1 12 7v12.5A2 2 0 0 0 10 17.5H4z"/><path d="M20 5.5h-6.5A2 2 0 0 0 12 7v12.5a2 2 0 0 1 2-2h6z"/></svg>',
      chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5h16v11H9l-5 4z"/></svg>',
      code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 7-5 5 5 5M15 7l5 5-5 5"/></svg>',
      music: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.6"/><circle cx="16.5" cy="16" r="2.6"/></svg>',
      video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2.4"/><path d="m16 10.5 5-2.6v8.2l-5-2.6z"/></svg>',
      image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><circle cx="9" cy="9.5" r="1.6"/><path d="m4.5 17 4.8-4.4 3.4 3 2.6-2.3 4.2 3.9"/></svg>',
      gamepad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 8h9a4.5 4.5 0 0 1 4.4 5.4l-.6 3a2.4 2.4 0 0 1-4.2 1.2L14.4 16H9.6l-1.7 1.6A2.4 2.4 0 0 1 3.7 16.4l-.6-3A4.5 4.5 0 0 1 7.5 8Z"/><path d="M8 11v2.4M6.8 12.2h2.4M15.6 11.6h.01M17.4 13.2h.01"/></svg>',
      doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5h8l4.5 4.5v12.5H6z"/><path d="M14 3.5V8h4.5"/></svg>',
      globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8.6"/><path d="M3.5 12h17M12 3.4c2.4 2.5 3.6 5.4 3.6 8.6s-1.2 6.1-3.6 8.6c-2.4-2.5-3.6-5.4-3.6-8.6S9.6 5.9 12 3.4Z"/></svg>'
    };
    Object.keys(EXTRA).forEach(function(k){ if (!ICONS[k]) ICONS[k] = EXTRA[k]; });

    function iconEl(icon){
      if (ICONS[icon]) {
        var box = document.createElement("div");
        box.innerHTML = ICONS[icon];
        return box.firstElementChild;
      }
      // 不是内置图标名 → 当成一个字符/emoji 直接画出来
      var s = document.createElement("span");
      s.className = "ico-glyph";
      s.textContent = String(icon || "·").slice(0, 2);
      return s;
    }

    function ensureCard(i){
      var cards = wrap.querySelectorAll(".card");
      if (cards[i]) return cards[i];
      var c = document.createElement("a");
      c.className = "card reveal";
      c.innerHTML = '<span class="c3d" aria-hidden="true"></span><span class="txt"><span class="t"></span><span class="s"></span></span><span class="arrow"></span>';
      wrap.appendChild(c);
      if (window.__zfsnCardFX) window.__zfsnCardFX(c);
      return c;
    }

    function paint(c, n){
      if (c.getAttribute("data-icon") !== n.icon) {
        c.setAttribute("data-icon", n.icon);
        var old = c.querySelector("svg, .ico-glyph");
        var neo = iconEl(n.icon);
        if (old) old.replaceWith(neo); else c.insertBefore(neo, c.querySelector(".txt"));
      }
      /* 链接：站内相对路径保持原样，外链才加 target/rel */
      if (c.getAttribute("href") !== n.href) c.setAttribute("href", n.href);
      if (n.target === "_blank") { c.setAttribute("target", "_blank"); c.setAttribute("rel", "noopener"); }
      else { c.removeAttribute("target"); c.removeAttribute("rel"); }
      c.setAttribute("data-tone", n.tone || "accent");
      var t = c.querySelector(".t"), s = c.querySelector(".s"), a = c.querySelector(".arrow");
      if (t) t.textContent = n.title;
      if (s) s.textContent = n.sub || "";
      if (a) a.textContent = n.play ? "▶" : "↗";
      c.setAttribute("aria-label", n.title + (n.sub ? " · " + n.sub : ""));
    }

    function render(nodes){
      /* 兜底：设置被清空或未带 nodes 时回到内置默认，别让首页空成一片 */
      if (!Array.isArray(nodes) || !nodes.length) {
        nodes = window.ZFSNSiteSettings && window.ZFSNSiteSettings.nodeDefaults;
      }
      if (!Array.isArray(nodes) || !nodes.length) return;
      /* 首页只保留前 8 个快捷入口（桌面正好两行 4 列）。
       * 2026-12-06：以前最多铺 12 个，手机首页会拉得很长，而且和应用中心
       * 重复。第 9 个之后仍可从「全部应用」或底部「应用」进入。 */
      var list = nodes.slice(0, 8);
      list.forEach(function(n, i){ paint(ensureCard(i), n); });
      var cards = wrap.querySelectorAll(".card");
      for (var i = list.length; i < cards.length; i++) cards[i].remove();
      if (label) label.textContent = "EXTERNAL CONNECTIONS / " + (list.length < 10 ? "0" : "") + list.length;
    }

    var rendered = false;
    function safeRender(nodes){
      if (!Array.isArray(nodes) || !nodes.length) return;
      rendered = true;
      render(nodes);
    }

    if (window.__zfsnAppearance) safeRender(window.__zfsnAppearance.nodes);
    document.addEventListener("zfsn:appearance", function(e){
      if (e.detail) safeRender(e.detail.nodes);
    });
    /* appearance.js 可能在本脚本绑定监听之前就完成了首屏应用（脚本执行顺序不保证），
       那种情况下事件已经错过 —— 稍等一拍还没渲染过，就自己拉一次设置补上。 */
    setTimeout(function(){
      if (rendered) return;
      api("/api/appearance").then(function(d){
        if (!rendered && d && d.settings) safeRender(d.settings.nodes);
      }).catch(function(){ /* 拉不到就保持静态模板的默认 8 个 */ });
    }, 600);
  })();

  /* ═══ 启动时应用地址栏路由 ═══
   * 别人分享的 #work/<id> 链接，打开就直接落在作品详情页 ——
   * 这正是"详情页可分享"的意义。
   */
  if (window.__zfsnApplyRoute) window.__zfsnApplyRoute();

  /* 页面打开就预探测后端，这样点「写留言」时已经就绪 */
  detectAPI();
  /* 留言板列表与「我的位置」都只在留言页/写留言弹窗里用到，首屏不需要，
   * 推迟到空闲帧再拉。 */
  if (needFeed("guest")) { whenIdle(loadMessages, 3000); whenIdle(loadMyGeo, 3000); }

  /* 首次进入也计一次 —— 页面刚打开时不会触发 setActive（没有页面切换），
     只靠 setActive 里的上报会漏掉「直接打开首页/直接打开分享的作品链接」
     这两种最主要的情形。放到最后执行，确保 __zfsnWorkId 已经被
     __zfsnApplyRoute 设好（分享链接直达详情页时要用到）。 */
  countView(typeof window.__zfsnWorkId === "string" && window.__zfsnWorkId &&
            document.body.getAttribute("data-page") === "work"
    ? "work"
    : (document.body.getAttribute("data-page") || "home"));

  /* 暴露给独立模块（弹幕等）使用 */
  window.ZFSN = window.ZFSN || {};
  window.ZFSN.api = api;
  window.ZFSN.openPrivatePin = function(msg, onDone){ pinOpen(msg, onDone); };
  window.ZFSN.getBase = function(){ return API_BASE; };
  window.ZFSN.getMediaBase = function(){ return MEDIA_BASE || API_BASE || ""; };
  /* 服务端把私密票作废后（改过 PIN / 票据过期），客户端内存里那份还会继续带着发请求，
     表现就是「私密相册卡片还在、点进去图片全 404」。相册模块发现鉴权失败时会调它，
     把内存状态和 sessionStorage 一起清干净，再重新弹 PIN 键盘。 */
  window.ZFSN.clearVault = function(){
    VAULT.token = "";
    VAULT.exp = 0;
    VAULT.open = false;
    try { sessionStorage.removeItem(VAULT_KEY); } catch (_) {}
    try { vaultSyncUI(); } catch (_) {}
  };

  /* 8443 是 IIS ARR 镜像：同源 /api/appearance 实测会被代理侧卡住 12s+，
     而直连主站 443 只要 0.6s。外观配置是公开接口，不需要 Cookie，
     所以本地镜像端口直接走 443，失败再回退同源 api()。
     否则访客会先看到好几秒的纯色背景，误以为上传的背景/GIF 没同步。 */
  function appearanceDirectBase(){
    var host = location.hostname || "";
    if (host !== "zfsnnb.dpdns.org") return "";
    if (!location.port || location.port === "443") return "";
    return "https://www.zfsnnb.dpdns.org";
  }

  function applyAppearance(data){
    if (data && data.settings && window.ZFSNAppearance) window.ZFSNAppearance.setSite(data.settings);
  }

  function loadAppearance(){
    if (!window.ZFSNAppearance || window.ZFSNAppearance.isPreview) return;
    var directBase = appearanceDirectBase();
    if (directBase){
      var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
      var timer = setTimeout(function(){ if (ctl) ctl.abort(); }, 8000);
      fetch(directBase + "/api/appearance?direct=" + Date.now(), {
        cache: "no-store",
        credentials: "omit",
        signal: ctl ? ctl.signal : undefined
      }).then(function(r){
        clearTimeout(timer);
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).then(function(data){
        if (!data || !data.settings) throw new Error("empty appearance");
        applyAppearance(data);
      }).catch(function(){
        clearTimeout(timer);
        api("/api/appearance").then(applyAppearance).catch(function(){ /* Keep the original theme if settings are unavailable. */ });
      });
      return;
    }
    api("/api/appearance").then(applyAppearance).catch(function(){ /* Keep the original theme if settings are unavailable. */ });
  }
  loadAppearance();
  document.addEventListener("visibilitychange", function(){ if (!document.hidden) loadAppearance(); });

  /* ═══ 页脚「RSS 订阅」 ═══
   * 原来是个裸 <a href="/feed.xml">，一点就跳过去 —— 浏览器把 XML 源码糊满一屏，
   * 访客第一反应是"网站坏了"。现在点一下只复制订阅地址，再粘到阅读器里就行。
   * 右键 / 中键 / Ctrl+点击 仍然走原链接，真想看源码的人不被挡。
   */
  function copyPlainText(text){
    return new Promise(function(resolve, reject){
      function legacy(){
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);   // iOS 上 select() 有时选不全
        var ok = false;
        try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error("copy failed"));
      }
      if (navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(text).then(resolve, legacy);
        return;
      }
      legacy();
    });
  }

  (function initRssEntry(){
    var a = document.querySelector("footer a.rss");
    if (!a) return;
    a.title = "复制 RSS 订阅地址（右键可打开原始 XML）";
    a.addEventListener("click", function(e){
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      var url = a.href;
      copyPlainText(url).then(function(){
        toast("订阅地址已复制，粘贴到 RSS 阅读器即可");
      }, function(){
        toast("订阅地址：" + url);
      });
    });
  })();
})();
