/* 节拍护盾选曲 / 游戏页前端审计测试：
   - 纯函数单测（交互目标判定、HUD 缓存）
   - 静态断言（HTML 可访问性属性、JS 守卫 / 缓存 / 触控逻辑、CSS 焦点可见与安全区）
   不依赖浏览器环境。 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { createHudCache, isInteractiveElement } from "../rhythm/js/game/ui-helpers.js";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const indexHtml = read("../rhythm/index.html");
const playHtml = read("../rhythm/play.html");
const selectJs = read("../rhythm/js/game/select.js");
const playJs = read("../rhythm/js/game/play.js");
const css = read("../rhythm/style.css");

/* ── 纯函数：交互目标判定 ─────────────────────────────────── */

test("isInteractiveElement：原生控件与 closest 匹配判定", () => {
  assert.equal(isInteractiveElement(null), false);
  assert.equal(isInteractiveElement({ tagName: "DIV", closest: () => null }), false);
  assert.equal(isInteractiveElement({ tagName: "BUTTON" }), true);
  assert.equal(isInteractiveElement({ tagName: "A" }), true);
  assert.equal(isInteractiveElement({ tagName: "INPUT" }), true);
  assert.equal(isInteractiveElement({ tagName: "SELECT" }), true);
  // 内部元素落在按钮内时也算交互控件
  assert.equal(
    isInteractiveElement({ tagName: "SPAN", closest: (sel) => sel.includes("button") }),
    true
  );
});

/* ── 纯函数：HUD 数值缓存 ─────────────────────────────────── */

test("createHudCache：仅值变化时判定为 changed，reset 后重新计数", () => {
  const cache = createHudCache();
  assert.equal(cache.changed("hp", "60/60"), true);
  assert.equal(cache.changed("hp", "60/60"), false);
  assert.equal(cache.changed("hp", "55/60"), true);
  assert.equal(cache.changed("score", "120"), true);
  assert.equal(cache.changed("score", "120"), false);
  cache.reset();
  assert.equal(cache.changed("hp", "55/60"), true);
});

/* ── play.html：遮罩对话框可访问性 ───────────────────────── */

test("四个遮罩均为 role=dialog + aria-modal，并标注 aria-labelledby", () => {
  const overlays = [
    ["start-overlay", "start-title"],
    ["pause-overlay", "pause-title"],
    ["result-overlay", "result-title"],
    ["error-overlay", "error-title"]
  ];
  for (const [id, label] of overlays) {
    const block = playHtml.match(new RegExp(`id="${id}"[^>]*`))?.[0] || "";
    assert.ok(block.includes('role="dialog"'), `${id} 缺少 role="dialog"`);
    assert.ok(block.includes('aria-modal="true"'), `${id} 缺少 aria-modal`);
    assert.ok(block.includes(`aria-labelledby="${label}"`), `${id} 缺少 aria-labelledby`);
  }
});

test("HUD 不再整块 aria-live 刷屏，独立状态区只播报关键变化", () => {
  assert.ok(!/class="play-hud"[^>]*aria-live/.test(playHtml), "play-hud 不应再带 aria-live");
  assert.ok(playHtml.includes('id="hud-status"'), "缺少 hud-status 状态区");
  const status = playHtml.match(/id="hud-status"[^>]*/)?.[0] || "";
  assert.ok(status.includes('role="status"'), "hud-status 缺少 role=status");
  assert.ok(status.includes('aria-live="polite"'), "hud-status 缺少 aria-live");
});

test("canvas 补充角色与说明", () => {
  const canvas = playHtml.match(/<canvas[^>]*>/)?.[0] || "";
  assert.ok(canvas.includes('role="img"'), "canvas 缺少 role=img");
  assert.ok(canvas.includes("aria-label"), "canvas 缺少 aria-label 说明");
});

/* ── index.html：排行榜失败重试 ──────────────────────────── */

test("选曲页排行榜带重试按钮", () => {
  assert.ok(indexHtml.includes('id="score-retry"'), "缺少排行榜重试按钮");
  assert.ok(indexHtml.includes('type="button"'), "重试按钮应声明 type=button");
});

/* ── select.js：控件守卫与试听竞态 ───────────────────────── */

test("选曲页全局快捷键在交互控件内不劫持", () => {
  assert.ok(selectJs.includes("isInteractiveElement"), "未接入交互控件守卫");
  // 聚焦按钮 / 链接时 Enter 走原生点击，不直接开局
  assert.match(selectJs, /if \(isInteractiveElement\(e\.target\) && !inList\) return;\s*e\.preventDefault\(\);\s*startGame/);
  // 歌曲列表容器（tabindex=0）与歌曲项属于列表导航区域，不能被交互控件守卫误判拦截
  assert.ok(selectJs.includes('closest("#song-list")'), "未排除歌曲列表容器本身");
  assert.ok(/const interactive = isInteractiveElement\(e\.target\) && !inList/.test(selectJs), "列表区域不应被判定为交互控件");
});

test("选曲页试听：切歌作废在途请求时同步恢复按钮与加载态", () => {
  const stop = selectJs.match(/function stopPreview\(\)\s*\{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(stop.includes("state.previewSeq++"), "stopPreview 未作废在途请求");
  assert.ok(stop.includes("els.preview.disabled = false"), "stopPreview 未恢复试听按钮，会导致永久禁用");
  assert.ok(stop.includes("state.loading = false"), "stopPreview 未复位 loading");
  const fin = selectJs.match(/finally\s*\{[\s\S]*?\n  \}/)?.[0] || "";
  assert.ok(fin.includes("seq === state.previewSeq"), "finally 应仅在请求仍有效时复位按钮");
});

test("试听请求带序号竞态保护：切歌 / 停止后旧请求回来被丢弃", () => {
  assert.ok(selectJs.includes("previewSeq"), "缺少试听请求序号");
  assert.ok(selectJs.includes("seq !== state.previewSeq"), "未在 await 后校验请求序号");
  assert.ok(selectJs.includes("visibilitychange"), "页面隐藏时应停止试听");
});

/* ── play.js：守卫 / 焦点陷阱 / 缓存 / 触控 ──────────────── */

test("游戏页接入辅助模块：控件守卫、焦点陷阱、HUD 缓存", () => {
  assert.ok(playJs.includes('from "./ui-helpers.js"'), "未引入 ui-helpers");
  assert.ok(playJs.includes("isInteractiveElement"), "键盘守卫未接入交互控件判定");
  assert.ok(playJs.includes("trapTabKey"), "对话框未接入 Tab 焦点陷阱");
  assert.ok(playJs.includes("createHudCache"), "未接入 HUD 数值缓存");
  assert.ok(playJs.includes("hudCache.changed"), "updateHud 未按缓存差异写 DOM");
});

test("对话框打开 / 关闭时焦点移入与归还", () => {
  assert.ok(playJs.includes("openDialog"), "缺少打开对话框的焦点处理");
  assert.ok(playJs.includes("closeDialog"), "缺少关闭对话框的焦点归还");
  assert.ok(playJs.includes("lastFocused"), "未记录打开前的焦点元素");
});

test("暂停时停止 rAF 空转，恢复后重新起帧", () => {
  const pauseGame = playJs.match(/function pauseGame\(\)\s*\{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(pauseGame.includes("cancelAnimationFrame(raf)"), "暂停时未取消 rAF");
  const resumeGame = playJs.match(/async function resumeGame\(\)\s*\{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(resumeGame.includes("requestAnimationFrame(loop)"), "恢复后未重新起帧");
  assert.ok(resumeGame.includes("resumePending"), "恢复未防重入，连续触发会起两条 rAF 循环");
  assert.ok(/if \(paused \|\| finished\)\s*\{[\s\S]*?raf = 0;/.test(playJs), "loop 在暂停 / 结算时应停止调度");
});

test("暂停面板焦点在控件上时 Esc 仍可继续，空格让原生控件优先", () => {
  const keydown = playJs.match(/window\.addEventListener\("keydown",[\s\S]*?\n  \}, \{ passive: false \}\);/)?.[0] || "";
  const escPos = keydown.indexOf('e.code === "Escape"');
  const guardPos = keydown.indexOf("isInteractiveElement(e.target)");
  assert.ok(escPos > 0 && guardPos > 0 && escPos < guardPos, "Esc 应在交互控件守卫之前处理");
  const spacePos = keydown.indexOf('e.code === "Space"');
  assert.ok(spacePos > guardPos, "空格应在交互控件守卫之后处理");
});

test("触控按钮：状态守卫、指针取消 / 捕获释放、键盘可达", () => {
  assert.ok(playJs.includes("lostpointercapture"), "触控按钮缺少 lostpointercapture 释放");
  assert.ok(playJs.includes("pointercancel"), "触控按钮缺少 pointercancel 处理");
  assert.ok(/if \(!started \|\| paused \|\| finished\) return;/.test(playJs), "触控按下缺少状态守卫");
  assert.ok(playJs.includes('e.code === "Enter"'), "触控按钮键盘 Enter 未支持");
  assert.ok(playJs.includes('e.code === "Space"'), "触控按钮键盘空格未支持");
});

test("自由旋转画布使用指针捕获，滑出画布不丢瞄准", () => {
  assert.ok(playJs.includes("setPointerCapture"), "画布未设置指针捕获");
  assert.ok(playJs.includes("releasePointerCapture"), "画布未释放指针捕获");
});

/* ── CSS：焦点可见、安全区、触控行为 ──────────────────────── */

test("关键控件提供 :focus-visible 样式", () => {
  assert.ok(css.includes(".song-item:focus-visible"), "曲目项缺少焦点可见样式");
  assert.ok(css.includes(".touch:focus-visible"), "触控按钮缺少焦点可见样式");
  assert.ok(css.includes(".foot-link:focus-visible"), "页脚链接缺少焦点可见样式");
});

test("安全区与触控行为适配", () => {
  assert.ok(css.includes("env(safe-area-inset-bottom)"), "缺少 safe-area 底部内边距");
  assert.ok(/\.touch-controls\{[^}]*touch-action:none/.test(css), "触控方向盘缺少 touch-action:none");
  assert.ok(css.includes("-webkit-touch-callout"), "缺少长按呼出菜单禁用");
  assert.ok(css.includes("-webkit-user-select"), "缺少触控文本选择禁用");
});

test("只读播报区样式存在", () => {
  assert.ok(css.includes(".sr-only"), "缺少 .sr-only 视觉隐藏样式");
});
