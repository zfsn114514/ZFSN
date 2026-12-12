/* 引导：读参数 → 载数据 → 建引擎 → 接 UI。
 * URL 参数：
 *   ?debug=1    显示判定框 / FPS / 时间轴（F1 也可切换）
 *   ?mod=name   加载 data/mods/name.json 覆盖数据
 *   ?nocache=1  数据加时间戳绕过缓存（改数据后调试用）
 */

import { Renderer } from "./render.js";
import { Input } from "./input.js";
import { Hud } from "./hud.js";
import { Audio } from "./audio.js";
import { Engine } from "./engine.js";
import { loadBundle } from "./data.js";
import { getBest, setBest } from "./storage.js";

const q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const screens = {
  start: $("scStart"), pause: $("scPause"), win: $("scWin"),
  lose: $("scLose"), load: $("scLoad"), err: $("scErr")
};

function only(name) {
  for (const k of Object.keys(screens)) screens[k].classList.toggle("on", k === name);
}

function showErr(msg) {
  $("errBox").textContent = msg;
  only("err");
}

const audio = new Audio();
const hud = new Hud();
let engine = null;
let debugFlag = q.get("debug") === "1";
let modParam = q.get("mod");
let noCache = q.get("nocache") === "1" || debugFlag;

/* ── 覆盖层按钮 ───────────────────────────────────────── */
$("btnStart").addEventListener("click", () => {
  audio.ensure();
  audio.resume();
  audio.sfx("click");
  only(null);
  engine.start();
});

$("btnResume").addEventListener("click", () => {
  audio.sfx("click");
  only(null);
  engine.togglePause();
});

$("btnRestart2").addEventListener("click", () => {
  audio.sfx("click");
  only(null);
  engine.restart();
});

$("btnAgain").addEventListener("click", () => {
  audio.sfx("click");
  only(null);
  engine.restart();
});

$("btnRetry").addEventListener("click", () => {
  audio.sfx("click");
  only(null);
  engine.restart();
});

$("btnPause").addEventListener("click", () => {
  if (!engine) return;
  const st = engine.state;
  if (st === "playing") { engine.togglePause(); only("pause"); }
  else if (st === "paused") { only(null); engine.togglePause(); }
});

$("btnMute").addEventListener("click", () => {
  const m = audio.toggleMute();
  hud.muteState(m);
  hud.toast(m ? "已静音" : "已开声音", 1200);
});

/* ── 键盘 / 失焦 ──────────────────────────────────────── */
const input = new Input({
  onPause: () => {
    if (!engine) return;
    const st = engine.state;
    if (st === "playing") { engine.togglePause(); only("pause"); }
    else if (st === "paused") { only(null); engine.togglePause(); }
    else if (st === "ready") { $("btnStart").click(); }
  },
  onDebug: () => {
    if (!engine) return;
    engine.debug = !engine.debug;
    hud.toast(engine.debug ? "调试模式：开" : "调试模式：关", 1200);
  },
  onMute: () => $("btnMute").click(),
  onBlur: () => {
    if (!engine) return;
    if (engine.state === "playing") { engine.pauseIfPlaying(); only("pause"); }
  },
  onReload: async (e) => {
    // 只有调试模式或显式 nocache 才允许热重载，避免线上误触
    if (!engine) return;
    if (!(engine.debug || noCache || e.shiftKey)) return;
    hud.toast("正在重载数据…", 1200);
    try {
      const { bundle, modName } = await loadBundle({ mod: modParam, noCache: true });
      engine.reloadBundle(bundle);
      hud.toast(`已重载${modName ? "：" + modName : ""}`, 1600);
    } catch (err) {
      hud.toast("重载失败：" + (err.message || err), 2600);
    }
  }
});
input.attach();
hud.muteState(audio.muted);

if (Input.isTouch()) {
  $("touch").classList.add("on");
  input.attachStick($("stick"), $("stickKnob"));
  $("btnDash").addEventListener("pointerdown", (e) => { e.preventDefault(); input.pressDash(); });
  if (innerHeight > innerWidth) setTimeout(() => hud.toast("横过来玩，视野更宽", 2600), 900);
}

if (audio.muted) $("btnMute").style.color = "rgba(255,255,255,.28)";

/* ── 加载 ─────────────────────────────────────────────── */
(async function boot() {
  const renderer = new Renderer($("cv"));
  try {
    const { bundle, modName, warnings } = await loadBundle({ mod: modParam, noCache });
    if (warnings && warnings.length) console.warn("[resonance] 数据警告", warnings);

    engine = new Engine({
      renderer, bundle, hud, audio, input,
      onPhase: (ph, i) => hud.phase(i, ph.name),
      onCue: (cue) => {
        const el = $("cue");
        if (!cue) { el.classList.remove("on"); return; }
        $("cueWho").textContent = cue.who || "";
        $("cueWhat").textContent = cue.text || "";
        el.classList.add("on");
      },
      onWin: ({ time, boss }) => {
        const best = setBest(boss.id, time);
        $("winTitle").textContent = boss.ui?.winTitle || "相位稳定";
        $("winSub").textContent = boss.ui?.winText || "";
        $("winStat").textContent = `用时 ${time.toFixed(1)} 秒` + (best ? " · 新纪录" : "");
        only("win");
      },
      onLose: ({ time, phaseIdx, boss }) => {
        const phases = boss.phases.length;
        $("loseSub").textContent = boss.ui?.loseText || "";
        $("loseStat").textContent = `坚持 ${time.toFixed(1)} 秒 · 阶段 ${phaseIdx + 1}/${phases}`;
        only("lose");
      }
    });

    engine.debug = debugFlag;
    // 调试/自动化测试入口：控制台里可以直接看状态
    window.__resonance = { engine, audio, hud, get bundle() { return engine.bundle; } };
    if (modName) {
      document.title = `残响协议 · ${modName} — ZFSN`;
      hud.toast(`已载入模组：${modName}`, 2200);
    }
    if (debugFlag) hud.toast("调试模式已开启：F1 关闭 · R 热重载数据", 2600);

    const best = getBest(bundle.boss.id);
    if (best) {
      const sub = document.querySelector("#scStart .sub");
      if (sub) sub.insertAdjacentHTML("afterend",
        `<div class="sub">最佳用时 ${best.time.toFixed(1)} 秒</div>`);
    }

    only("start");
  } catch (err) {
    console.error(err);
    const extra = err.errors && err.errors.length ? "\n\n" + err.errors.slice(0, 8).join("\n") : "";
    showErr((err.message || String(err)) + extra);
  }
})();
