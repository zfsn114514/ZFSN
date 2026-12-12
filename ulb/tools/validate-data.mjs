/**
 * ulb/tools/validate-data.mjs — 数据校验
 * 用法：node --no-warnings ulb/tools/validate-data.mjs [文件...]
 * 默认校验 ulb/data/phase1.json。任何字段缺失/越界都会给出「路径 + 原因」，退出码非 0。
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(HERE, "..", "data");

const PATTERNS = ["boneV", "boneH", "boneWall", "blaster", "knife"];
const COLORS = ["white", "blue", "orange"];
const STEPS = ["dialogue", "wave", "wait", "title"];
const SOUL_MODES = ["red", "blue"];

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

// 模板表：攻击里写 { "template": "名字" } 时先展开再校验
const TEMPLATES = {};
const TEMPLATES_PATH = resolve(DATA_DIR, "templates.json");
if (existsSync(TEMPLATES_PATH)) {
  try {
    const t = JSON.parse(readFileSync(TEMPLATES_PATH, "utf8"));
    Object.assign(TEMPLATES, t.templates || {});
  } catch (e) {
    err("templates.json", `解析失败：${e.message}`);
  }
}

function checkSpawn(spawn, path) {
  if (!spawn || typeof spawn !== "object") return err(path, "spawn 必须是对象");
  if (spawn.template) {
    const base = TEMPLATES[spawn.template];
    if (!base) return err(`${path}.template`, `未定义的模板「${spawn.template}」`);
    const { template, ...rest } = spawn;
    return checkSpawn({ ...base, ...rest }, `${path}(模板:${template})`);
  }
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
    ["accel", 0, 1200],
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
  if (data.soul !== undefined) {
    if (!SOUL_MODES.includes(data.soul.mode)) {
      err(`${p}.soul.mode`, `只能填 ${SOUL_MODES.join(" / ")}`);
    }
    if (data.soul.mode === "blue") {
      needNum(data.soul, "gravity", `${p}.soul`, { min: 200, max: 4000 });
      needNum(data.soul, "jump", `${p}.soul`, { min: 100, max: 900 });
      if (isNum(data.soul.jump) && isNum(data.soul.gravity)) {
        const h = (data.soul.jump * data.soul.jump) / (2 * data.soul.gravity);
        console.log(`  跳跃高度约 ${h.toFixed(0)}px（要能越过 10px 骨、40px 光柱）`);
        if (h < 60) warn(`${p}.soul`, `跳跃高度只有 ${h.toFixed(0)}px，可能跳不过贴地光柱`);
      }
    }
  }
  if (data.damage !== undefined) {
    const dm = data.damage;
    const dp = `${p}.damage`;
    if (!["frame", "iframes"].includes(dm.mode)) {
      err(`${dp}.mode`, '只能是 "frame"（每帧接触伤害）或 "iframes"（一次命中 + 无敌）');
    }
    if (dm.mode === "frame") {
      needNum(dm, "dps", dp, { min: 1, max: 120 });
      if (isNum(dm.dps)) {
        const secs = data.player?.hp ? data.player.hp / dm.dps : 0;
        console.log(`  ${p}: 帧伤害 ${dm.dps}/s，站着不动约 ${secs.toFixed(1)}s 掉光血`);
        if (secs < 2) warn(dp, `dps ${dm.dps} 太高，${secs.toFixed(1)}s 就会死，几乎无法通过`);
      }
    }
    if (dm.karma !== undefined) needNum(dm, "karma", dp, { min: 0, max: 60, required: false });
    if (dm.karmaMax !== undefined) needNum(dm, "karmaMax", dp, { min: 1, max: 92, required: false });
    if (dm.karmaMax !== undefined && dm.karma !== undefined && dm.karma > dm.karmaMax) {
      warn(dp, `karma(${dm.karma}) 大于 karmaMax(${dm.karmaMax})，实际会被截断`);
    }
  }
  if (data.music !== undefined && data.music !== false) {
    const mu = data.music;
    const mp = `${p}.music`;
    if (typeof mu !== "object" || mu === null) {
      err(mp, "music 只能是 false（关掉音乐）或 { intro, loop } 对象");
    } else {
      const files = [mu.intro, mu.loop].filter((v) => v !== undefined);
      if (!files.length) err(mp, "至少要给 intro 或 loop 一个音频文件名");
      for (const f of files) {
        if (typeof f !== "string") { err(mp, "音频文件名必须是字符串"); continue; }
        if (!/\.(ogg|mp3|wav)$/i.test(f)) err(mp, `${f} 不是 ogg/mp3/wav`);
        const abs = resolve(DATA_DIR, "..", "assets", "audio", f);
        if (!existsSync(abs)) err(mp, `找不到音频文件 assets/audio/${f}`);
      }
    }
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

const rawArgs = process.argv.slice(2);
const withMods = rawArgs.includes("--mods");
const args = rawArgs.filter((a) => !a.startsWith("--"));
const files = args.length
  ? args.map((f) => resolve(process.cwd(), f))
  : readdirSync(DATA_DIR)
      .filter((f) => f.endsWith(".json") && f !== "manifest.json" && f !== "templates.json")
      .map((f) => resolve(DATA_DIR, f));

if (!files.length) {
  console.error("没有找到要校验的 JSON");
  process.exit(1);
}
console.log("校验 ULB 数据：");
files.forEach(validate);

// manifest：阶段列表与对应文件是否都在
const manifestPath = resolve(DATA_DIR, "manifest.json");
try {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(m.phases) || !m.phases.length) err("manifest.phases", "必须是非空数组");
  else {
    const ids = new Set();
    m.phases.forEach((ph, i) => {
      const pp = `manifest.phases[${i}]`;
      if (!ph.id) err(`${pp}.id`, "缺少 id");
      if (ids.has(ph.id)) err(`${pp}.id`, `id 重复：${ph.id}`);
      ids.add(ph.id);
      if (!ph.label) err(`${pp}.label`, "缺少 label");
      if (!["open", "soon"].includes(ph.status)) err(`${pp}.status`, "只能是 open / soon");
      if (ph.status === "open") {
        if (!ph.file) err(`${pp}.file`, "开放阶段必须有 file");
        else if (!readdirSync(DATA_DIR).includes(ph.file)) err(`${pp}.file`, `找不到数据文件 ${ph.file}`);
      }
    });
    console.log(`  manifest.json: ${m.phases.length} 个阶段`);
  }
} catch (e) {
  err("manifest.json", `无法读取或解析：${e.message}`);
}

// 模板表本身：每个模板都要能当作一条 spawn 通过检查
if (existsSync(TEMPLATES_PATH)) {
  try {
    const t = JSON.parse(readFileSync(TEMPLATES_PATH, "utf8"));
    const map = t.templates || {};
    if (typeof map !== "object" || Array.isArray(map)) err("templates.templates", "必须是对象");
    for (const [name, spec] of Object.entries(map)) {
      if (!/^[A-Za-z0-9_-]+$/.test(name)) err(`templates.${name}`, "模板名只能用字母/数字/下划线/短横");
      if (!spec || typeof spec !== "object") { err(`templates.${name}`, "模板必须是对象"); continue; }
      if (spec.template) err(`templates.${name}`, "模板里不能再引用别的模板");
      else checkSpawn(spec, `templates.${name}`);
    }
    console.log(`  templates.json: ${Object.keys(map).length} 个模板`);
  } catch (e) {
    err("templates.json", `解析失败：${e.message}`);
  }
}

// 模组：--mods 时顺带检查 data/mods 下每个包
if (withMods) {
  const modsDir = resolve(DATA_DIR, "mods");
  if (existsSync(modsDir)) {
    const manifestIds = (() => {
      try {
        const m = JSON.parse(readFileSync(manifestPath, "utf8"));
        return new Set((m.phases || []).map((p) => p.id));
      } catch { return new Set(); }
    })();
    const mods = readdirSync(modsDir).filter((f) => f.endsWith(".json") && f !== "index.json");
    for (const f of mods) {
      const mp = `mods/${f}`;
      let mod;
      try {
        mod = JSON.parse(readFileSync(resolve(modsDir, f), "utf8"));
      } catch (e) {
        err(mp, `JSON 语法错误 — ${e.message}`);
        continue;
      }
      if (typeof mod.name !== "string" || !mod.name.trim()) err(`${mp}.name`, "需要模组显示名");
      for (const key of Object.keys(mod)) {
        if (!["name", "description", "phases", "templates"].includes(key)) {
          warn(`${mp}.${key}`, "未识别的字段，引擎会忽略");
        }
      }
      for (const [pid, patch] of Object.entries(mod.phases || {})) {
        if (!manifestIds.has(pid)) err(`${mp}.phases.${pid}`, "manifest 里没有这个阶段 id");
        if (patch.player?.hp !== undefined) {
          const hp = patch.player.hp;
          if (!isNum(hp) || hp < 1 || hp > 999) err(`${mp}.phases.${pid}.player.hp`, `血量越界 [1, 999]：${hp}`);
        }
        const dm = patch.damage;
        if (dm) {
          if (dm.mode !== undefined && !["frame", "iframes"].includes(dm.mode)) {
            err(`${mp}.phases.${pid}.damage.mode`, '只能是 "frame" 或 "iframes"');
          }
          if (dm.dps !== undefined && (!isNum(dm.dps) || dm.dps < 1 || dm.dps > 120)) {
            err(`${mp}.phases.${pid}.damage.dps`, `dps 越界 [1, 120]：${dm.dps}`);
          }
          if (dm.karma !== undefined && (!isNum(dm.karma) || dm.karma < 0 || dm.karma > 60)) {
            err(`${mp}.phases.${pid}.damage.karma`, `karma 越界 [0, 60]：${dm.karma}`);
          }
        }
        // 补丁里自带的 script 片段也要能过步骤检查（模板按当前表展开）
        (patch.script || []).forEach((st, i) => checkStep(st, `${mp}.phases.${pid}.script[${i}]`));
      }
      for (const [name, spec] of Object.entries(mod.templates || {})) {
        checkSpawn(spec, `${mp}.templates.${name}`);
      }
      console.log(`  ${mp}: ${mod.name}（${Object.keys(mod.phases || {}).length} 段补丁）`);
    }
    // index.json 里列的包必须存在
    try {
      const idx = JSON.parse(readFileSync(resolve(modsDir, "index.json"), "utf8"));
      for (const it of idx.mods || []) {
        if (!it.file) err("mods/index.json", "条目缺少 file");
        else if (!readdirSync(modsDir).includes(it.file)) err("mods/index.json", `找不到 ${it.file}`);
      }
    } catch (e) {
      if (existsSync(resolve(modsDir, "index.json"))) err("mods/index.json", `解析失败：${e.message}`);
    }
  }
}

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
