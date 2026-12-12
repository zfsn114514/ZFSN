/**
 * ulb/tools/validate-data.mjs — 数据校验
 * 用法：node --no-warnings ulb/tools/validate-data.mjs [文件...]
 * 默认校验 ulb/data/phase1.json。任何字段缺失/越界都会给出「路径 + 原因」，退出码非 0。
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(HERE, "..", "data");

const PATTERNS = ["boneV", "boneH", "boneWall", "blaster"];
const COLORS = ["white", "blue", "orange"];
const STEPS = ["dialogue", "wave", "wait", "title"];

const errors = [];
const warnings = [];

function err(path, msg) {
  errors.push(`${path}: ${msg}`);
}
function warn(path, msg) {
  warnings.push(`${path}: ${msg}`);
}
function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}
function needNum(obj, key, path, { min = -Infinity, max = Infinity, required = true } = {}) {
  const v = obj[key];
  if (v === undefined) {
    if (required) err(`${path}.${key}`, "缺少必填数字");
    return;
  }
  if (!isNum(v)) return err(`${path}.${key}`, `必须是数字，当前是 ${JSON.stringify(v)}`);
  if (v < min || v > max) err(`${path}.${key}`, `超出范围 [${min}, ${max}]，当前 ${v}`);
}

function checkSpawn(spawn, path) {
  if (!spawn || typeof spawn !== "object") return err(path, "spawn 必须是对象");
  if (!PATTERNS.includes(spawn.pattern)) {
    return err(`${path}.pattern`, `未知弹幕图案「${spawn.pattern}」，可用：${PATTERNS.join(", ")}`);
  }
  if (spawn.color !== undefined && !COLORS.includes(spawn.color)) {
    err(`${path}.color`, `颜色只能是 ${COLORS.join(" / ")}`);
  }
  if (spawn.from !== undefined && !["left", "right", "top", "bottom"].includes(spawn.from)) {
    err(`${path}.from`, "from 只能是 left / right / top / bottom");
  }
  if (spawn.side !== undefined && !["left", "right", "top", "bottom"].includes(spawn.side)) {
    err(`${path}.side`, "side 只能是 left / right / top / bottom");
  }
  if (spawn.x !== undefined && spawn.x !== "random" && !isNum(spawn.x)) err(`${path}.x`, "x 必须是数字或 \"random\"");
  if (spawn.y !== undefined && spawn.y !== "random" && !isNum(spawn.y)) err(`${path}.y`, "y 必须是数字或 \"random\"");
  if (spawn.offset !== undefined && spawn.offset !== "random") {
    needNum(spawn, "offset", path, { min: 0, max: 1, required: false });
  }
  for (const [key, min, max] of [
    ["length", 10, 640], ["speed", 10, 600], ["spacing", 4, 400],
    ["count", 1, 30], ["life", 0.2, 15], ["damage", 0, 20],
    ["gap", 24, 300], ["thick", 6, 60], ["warn", 0.1, 3], ["fire", 0.05, 3], ["width", 8, 200],
  ]) {
    if (spawn[key] !== undefined) needNum(spawn, key, path, { min, max, required: false });
  }
}

function checkStep(step, path) {
  if (!STEPS.includes(step.type)) return err(`${path}.type`, `未知步骤类型「${step.type}」`);
  if (step.type === "dialogue") {
    if (!Array.isArray(step.lines) || !step.lines.length) return err(`${path}.lines`, "对话至少需要一行");
    step.lines.forEach((line, i) => {
      if (typeof line !== "string" || !line.trim()) err(`${path}.lines[${i}]`, "必须是非空字符串");
      else if (line.length > 70) warn(`${path}.lines[${i}]`, `一行 ${line.length} 字，可能超出框宽（建议 ≤ 60）`);
    });
  }
  if (step.type === "wave") {
    if (typeof step.name !== "string" || !step.name.trim()) err(`${path}.name`, "波次需要一个名字");
    needNum(step, "duration", path, { min: 0.5, max: 60 });
    if (!Array.isArray(step.events) || !step.events.length) return err(`${path}.events`, "至少需要一条事件");
    step.events.forEach((ev, i) => {
      const ep = `${path}.events[${i}]`;
      if (!isNum(ev.at)) err(`${ep}.at`, "缺少起始时间 at");
      else if (ev.at < 0 || ev.at > 60) err(`${ep}.at`, `起始时间越界 [0, 60]：${ev.at}`);
      if (ev.repeat) {
        needNum(ev.repeat, "every", `${ep}.repeat`, { min: 0.05, max: 30 });
        needNum(ev.repeat, "times", `${ep}.repeat`, { min: 1, max: 200 });
        if (isNum(ev.at) && isNum(ev.repeat.every) && isNum(ev.repeat.times)) {
          const last = ev.at + ev.repeat.every * (ev.repeat.times - 1);
          if (last > step.duration + 0.001) {
            warn(ep, `最后一次生成在 ${last.toFixed(2)}s，超过波次时长 ${step.duration}s，会被截断`);
          }
        }
      }
      const spawns = ev.spawns || (ev.spawn ? [ev.spawn] : []);
      if (!spawns.length) err(ep, "缺少 spawn 或 spawns");
      spawns.forEach((s, j) => checkSpawn(s, ev.spawns ? `${ep}.spawns[${j}]` : `${ep}.spawn`));
    });
  }
  if (step.type === "wait") needNum(step, "duration", path, { min: 0, max: 10 });
  if (step.type === "title" && typeof step.text !== "string") err(`${path}.text`, "标题需要文字");
}

function validate(file) {
  const raw = readFileSync(file, "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    errors.push(`${basename(file)}: JSON 语法错误 — ${e.message}`);
    return;
  }
  const p = basename(file);
  if (!data.box) err(`${p}.box`, "缺少战斗框定义");
  else {
    needNum(data.box, "x", `${p}.box`, { min: 0, max: 600 });
    needNum(data.box, "y", `${p}.box`, { min: 0, max: 440 });
    needNum(data.box, "w", `${p}.box`, { min: 100, max: 640 });
    needNum(data.box, "h", `${p}.box`, { min: 60, max: 480 });
    if (isNum(data.box.x) && isNum(data.box.w) && data.box.x + data.box.w > 640) {
      err(`${p}.box`, "战斗框右侧超出 640 画布");
    }
    if (isNum(data.box.y) && isNum(data.box.h) && data.box.y + data.box.h > 480) {
      err(`${p}.box`, "战斗框下侧超出 480 画布");
    }
  }
  if (!data.player) err(`${p}.player`, "缺少玩家配置");
  else {
    needNum(data.player, "hp", `${p}.player`, { min: 1, max: 999 });
    needNum(data.player, "speed", `${p}.player`, { min: 20, max: 400 });
  }
  if (!Array.isArray(data.script) || !data.script.length) {
    err(`${p}.script`, "script 必须是非空数组");
  } else {
    data.script.forEach((s, i) => checkStep(s, `${p}.script[${i}]`));
    const waves = data.script.filter((s) => s.type === "wave").length;
    const total = data.script
      .filter((s) => s.type === "wave")
      .reduce((a, s) => a + (s.duration || 0), 0);
    console.log(`  ${p}: ${data.script.length} 步 / ${waves} 波 / 弹幕总时长约 ${total.toFixed(1)}s`);
  }
}

const args = process.argv.slice(2);
const files = args.length
  ? args.map((f) => resolve(process.cwd(), f))
  : readdirSync(DATA_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => resolve(DATA_DIR, f));

if (!files.length) {
  console.error("没有找到要校验的 JSON");
  process.exit(1);
}
console.log("校验 ULB 数据：");
files.forEach(validate);

if (warnings.length) {
  console.log("\n警告：");
  warnings.forEach((w) => console.log("  ⚠ " + w));
}
if (errors.length) {
  console.error("\n错误：");
  errors.forEach((e) => console.error("  ✗ " + e));
  process.exit(1);
}
console.log("\n✓ 全部通过");
