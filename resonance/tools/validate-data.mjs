#!/usr/bin/env node
/* 数据校验：提交前跑一遍，把坏数据拦在部署之前。
 *
 * 用法（在仓库根目录）：
 *   node resonance/tools/validate-data.mjs            # 只校验三个主数据文件
 *   node resonance/tools/validate-data.mjs --mods     # 连同 data/mods/*.json 一起校验
 *   node resonance/tools/validate-data.mjs --mods --warn-as-error
 *
 * 退出码：0 = 通过（可能有警告），1 = 有错误。
 * 校验规则与浏览器端共用 js/schema.js，避免两边不一致。
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBundle, summarize } from "../js/schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(HERE, "../data");
const args = new Set(process.argv.slice(2));
const warnAsError = args.has("--warn-as-error");
const checkMods = args.has("--mods") || args.has("--all");

const readJSON = (p) => {
  try { return JSON.parse(readFileSync(p, "utf8")); }
  catch (e) { throw new Error(`${p} 读取失败：${e.message}`); }
};

/** 与 js/data.js 的 mergeBundle 保持一致 */
function mergeBundle(base, mod) {
  const out = {
    boss: { ...base.boss },
    templates: { ...base.templates },
    attacks: { ...base.attacks }
  };
  if (mod.templates) Object.assign(out.templates, mod.templates);
  if (mod.attacks) Object.assign(out.attacks, mod.attacks);
  if (mod.boss) {
    const { phases, ...rest } = mod.boss;
    Object.assign(out.boss, rest);
    if (phases) out.boss.phases = mergePhases(base.boss.phases, phases);
  }
  if (mod.phases) out.boss.phases = mergePhases(base.boss.phases, mod.phases);

  const rm = mod._remove || {};
  if (rm.attacks) for (const id of rm.attacks) delete out.attacks[id];
  if (rm.templates) for (const id of rm.templates) delete out.templates[id];
  if (rm.phases) out.boss.phases = out.boss.phases.filter((p) => !rm.phases.includes(p.id));
  return out;
}

function mergePhases(baseList, patchList) {
  const list = baseList.map((p) => ({ ...p }));
  for (const patch of patchList) {
    const i = list.findIndex((p) => p.id === patch.id);
    if (i >= 0) list[i] = { ...list[i], ...patch };
    else list.push({ ...patch });
  }
  return list;
}

/** schema 里没覆盖的补充检查：发射位置 / 边缘合法性 */
function extraChecks(bundle) {
  const errors = [];
  for (const [id, a] of Object.entries(bundle.attacks)) {
    if (id.startsWith("_")) continue; // 注释键
    const sp = a.spawn || { from: "boss" };
    if (!["boss", "point", "edge", "center"].includes(sp.from)) {
      errors.push(`attacks.${id}.spawn.from：只能是 boss / point / edge / center（当前 "${sp.from}"）`);
    }
    if (sp.from === "edge" && sp.edge && !["top", "bottom", "left", "right"].includes(sp.edge)) {
      errors.push(`attacks.${id}.spawn.edge：只能是 top / bottom / left / right（当前 "${sp.edge}"）`);
    }
    if (sp.from === "point" && (typeof sp.x !== "number" || typeof sp.y !== "number")) {
      errors.push(`attacks.${id}.spawn：from=point 时必须给数字 x / y`);
    }
    if (sp.jitter != null && (typeof sp.jitter !== "number" || sp.jitter < 0 || sp.jitter > 1200)) {
      errors.push(`attacks.${id}.spawn.jitter：范围 0–1200`);
    }
  }
  return errors;
}

let failed = false;

function report(title, bundle) {
  const result = validateBundle(bundle);
  const extra = extraChecks(bundle);
  const lines = [];

  const phases = bundle.boss?.phases?.length ?? 0;
  const atk = Object.keys(bundle.attacks || {}).length;
  const tpl = Object.keys(bundle.templates || {}).length;
  lines.push(`—— ${title} ——  阶段 ${phases} · 攻击 ${atk} · 模板 ${tpl}`);

  const text = summarize(result);
  if (text) lines.push(text);
  if (extra.length) lines.push(`✖ 补充检查 ${extra.length} 条：\n  - ` + extra.join("\n  - "));

  const bad = result.errors.length + extra.length + (warnAsError ? result.warnings.length : 0);
  if (bad) failed = true;
  console.log(lines.join("\n"));
  return bad === 0;
}

const boss = readJSON(join(DATA, "boss.json"));
const templates = readJSON(join(DATA, "templates.json"));
const attacks = readJSON(join(DATA, "attacks.json"));
const base = { boss, templates, attacks };

report("默认数据", base);

if (checkMods) {
  const dir = join(DATA, "mods");
  if (!existsSync(dir)) {
    console.log("（没有 data/mods 目录，跳过模组校验）");
  } else {
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    if (!files.length) console.log("（data/mods 为空，跳过）");
    for (const f of files) {
      let mod;
      try { mod = readJSON(join(dir, f)); }
      catch (e) { console.log(`✖ ${f}：${e.message}`); failed = true; continue; }
      report(`模组 ${f}`, mergeBundle(base, mod));
    }
  }
}

process.exit(failed ? 1 : 0);
