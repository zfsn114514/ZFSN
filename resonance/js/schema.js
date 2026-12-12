/* ══════════════════════════════════════════════════════════════════
 * schema.js — 数据校验（浏览器与 Node 共用，纯函数、零依赖）
 *
 * 为什么单独一个文件：页面加载时要立刻拦住坏数据给出可读报错，
 * 命令行里也要能在提交前跑一遍。规则只写一份，避免两边漂移。
 *
 * 用法：
 *   import { validateBundle } from "./schema.js";
 *   const { errors, warnings } = validateBundle({ boss, templates, attacks });
 * ══════════════════════════════════════════════════════════════════ */

export const MOVERS = ["linear", "accel", "sine", "homing", "ring", "orbit"];
export const HARMS = ["touch", "move", "idle", "dir"];
export const SHAPES = ["dot", "ring", "cross", "chevron", "diamond"];

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const isColor = (v) => typeof v === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);

export function validateBundle(bundle) {
  const errors = [];
  const warnings = [];
  const E = (path, msg) => errors.push(`${path}：${msg}`);
  const W = (path, msg) => warnings.push(`${path}：${msg}`);

  if (!isObj(bundle)) { E("bundle", "必须是一个对象"); return { errors, warnings }; }

  const boss = bundle.boss;
  const templates = bundle.templates;
  const attacks = bundle.attacks;

  /* ── 顶层 ─────────────────────────────────────────────── */
  if (!isObj(boss)) E("boss", "缺少 boss.json 内容");
  if (!isObj(templates)) E("templates", "缺少 templates.json 内容");
  if (!isObj(attacks)) E("attacks", "缺少 attacks.json 内容");
  if (errors.length) return { errors, warnings };

  if (!isStr(boss.id)) E("boss.id", "必填字符串");
  if (!isStr(boss.title)) E("boss.title", "必填字符串");
  if (!isNum(boss.version)) W("boss.version", "建议写数字版本号，便于排查缓存");

  /* ── 场地 ─────────────────────────────────────────────── */
  const ar = boss.arena;
  if (!isObj(ar)) E("boss.arena", "必填对象 {x,y,w,h}");
  else {
    for (const k of ["x", "y", "w", "h"]) {
      if (!isNum(ar[k])) E(`boss.arena.${k}`, "必须是数字");
    }
    if (isNum(ar.w) && (ar.w < 120 || ar.w > 1600)) E("boss.arena.w", "范围 120–1600");
    if (isNum(ar.h) && (ar.h < 90 || ar.h > 1200)) E("boss.arena.h", "范围 90–1200");
  }

  /* ── 玩家 ─────────────────────────────────────────────── */
  const pl = boss.player;
  if (!isObj(pl)) E("boss.player", "必填对象");
  else {
    if (!isNum(pl.hp) || pl.hp < 1 || pl.hp > 999) E("boss.player.hp", "范围 1–999");
    if (!isNum(pl.speed) || pl.speed <= 0 || pl.speed > 20) E("boss.player.speed", "范围 (0,20] 逻辑像素/帧");
    if (!isNum(pl.hitRadius) || pl.hitRadius <= 0 || pl.hitRadius > 40) E("boss.player.hitRadius", "范围 (0,40]");
    if (pl.iframes != null && (!isNum(pl.iframes) || pl.iframes < 0 || pl.iframes > 5)) E("boss.player.iframes", "范围 0–5 秒");
    const d = pl.dash;
    if (d != null) {
      if (!isObj(d)) E("boss.player.dash", "必须是对象");
      else {
        if (!isNum(d.distance) || d.distance <= 0 || d.distance > 400) E("boss.player.dash.distance", "范围 (0,400]");
        if (!isNum(d.cooldown) || d.cooldown < 0.2 || d.cooldown > 30) E("boss.player.dash.cooldown", "范围 0.2–30 秒");
        if (d.invuln != null && (!isNum(d.invuln) || d.invuln < 0 || d.invuln > 2)) E("boss.player.dash.invuln", "范围 0–2 秒");
      }
    }
  }

  /* ── 弹幕模板 ─────────────────────────────────────────── */
  // 以 _ 开头的键视为注释（如 "_comment"），不参与校验与加载
  const tplIds = Object.keys(templates).filter((k) => !k.startsWith("_"));
  if (!tplIds.length) E("templates", "至少要有一个模板");
  for (const id of tplIds) {
    const t = templates[id];
    const p = `templates.${id}`;
    if (!isObj(t)) { E(p, "必须是对象"); continue; }
    if (!isNum(t.size) || t.size <= 0 || t.size > 60) E(`${p}.size`, "范围 (0,60]");
    if (!isNum(t.life) || t.life <= 0 || t.life > 60) E(`${p}.life`, "范围 (0,60] 秒");
    if (t.harm != null && !HARMS.includes(t.harm)) E(`${p}.harm`, `只能是 ${HARMS.join(" / ")}`);
    if (t.shape != null && !SHAPES.includes(t.shape)) E(`${p}.shape`, `只能是 ${SHAPES.join(" / ")}`);
    if (t.color != null && !isColor(t.color)) E(`${p}.color`, "必须是 #rgb 或 #rrggbb");
    if (t.damage != null && (!isNum(t.damage) || t.damage < 0 || t.damage > 99)) E(`${p}.damage`, "范围 0–99");
    const mv = t.mover;
    if (!isObj(mv)) E(`${p}.mover`, "必填对象 {type, ...}");
    else if (!MOVERS.includes(mv.type)) E(`${p}.mover.type`, `只能是 ${MOVERS.join(" / ")}`);
    else {
      if (mv.type === "accel" && ![mv.ax, mv.ay].every((v) => v == null || isNum(v))) E(`${p}.mover`, "accel 需要数字 ax / ay");
      if (mv.type === "sine" && mv.amp != null && (!isNum(mv.amp) || Math.abs(mv.amp) > 400)) E(`${p}.mover.amp`, "范围 -400–400");
      if (mv.type === "sine" && mv.freq != null && (!isNum(mv.freq) || mv.freq <= 0 || mv.freq > 12)) E(`${p}.mover.freq`, "范围 (0,12] Hz");
      if (mv.type === "homing" && mv.turn != null && (!isNum(mv.turn) || mv.turn < 0 || mv.turn > 720)) E(`${p}.mover.turn`, "范围 0–720 度/秒");
      if (mv.type === "ring" && mv.speed != null && (!isNum(mv.speed) || mv.speed < 0 || mv.speed > 900)) E(`${p}.mover.speed`, "范围 0–900");
      if (mv.type === "orbit" && mv.angular != null && (!isNum(mv.angular) || Math.abs(mv.angular) > 12)) E(`${p}.mover.angular`, "范围 -12–12 弧度/秒");
    }
  }

  /* ── 攻击 ─────────────────────────────────────────────── */
  const atkIds = Object.keys(attacks).filter((k) => !k.startsWith("_"));
  if (!atkIds.length) E("attacks", "至少要有一个攻击");
  for (const id of atkIds) {
    const a = attacks[id];
    const p = `attacks.${id}`;
    if (!isObj(a)) { E(p, "必须是对象"); continue; }
    if (!isNum(a.at) || a.at < 0 || a.at > 300) E(`${p}.at`, "范围 0–300 秒（阶段内相对时间）");
    if (a.duration != null && (!isNum(a.duration) || a.duration <= 0)) E(`${p}.duration`, "必须是正数秒");
    if (!isStr(a.template)) E(`${p}.template`, "必填，指向 templates 里的 id");
    else if (!templates[a.template]) E(`${p}.template`, `找不到模板 "${a.template}"`);

    const rp = a.repeat;
    if (rp != null) {
      if (!isObj(rp)) E(`${p}.repeat`, "必须是对象 {interval,count}");
      else {
        if (!isNum(rp.interval) || rp.interval < 0.02 || rp.interval > 30) E(`${p}.repeat.interval`, "范围 0.02–30 秒");
        if (!isNum(rp.count) || rp.count < 1 || rp.count > 400) E(`${p}.repeat.count`, "范围 1–400");
      }
    }

    const pr = a.params || {};
    if (pr.count != null && (!isNum(pr.count) || pr.count < 1 || pr.count > 120)) E(`${p}.params.count`, "范围 1–120");
    if (pr.speed != null && (!isNum(pr.speed) || pr.speed < 0 || pr.speed > 900)) E(`${p}.params.speed`, "范围 0–900");
    if (pr.spread != null && (!isNum(pr.spread) || pr.spread < 0 || pr.spread > 360)) E(`${p}.params.spread`, "范围 0–360 度");
    if (pr.angle != null && !isNum(pr.angle)) E(`${p}.params.angle`, "必须是数字（度，0 = 向右，90 = 向下）");
    if (pr.life != null && (!isNum(pr.life) || pr.life <= 0 || pr.life > 60)) E(`${p}.params.life`, "范围 (0,60] 秒（覆盖模板）");
    if (pr.size != null && (!isNum(pr.size) || pr.size <= 0 || pr.size > 60)) E(`${p}.params.size`, "范围 (0,60]");
  }

  /* ── 阶段 ─────────────────────────────────────────────── */
  const phases = boss.phases;
  if (!Array.isArray(phases) || !phases.length) E("boss.phases", "至少要有 1 个阶段");
  else {
    const seen = new Set();
    let total = 0;
    phases.forEach((ph, i) => {
      const p = `boss.phases[${i}]`;
      if (!isObj(ph)) { E(p, "必须是对象"); return; }
      if (!isStr(ph.id)) E(`${p}.id`, "必填字符串");
      else if (seen.has(ph.id)) E(`${p}.id`, `重复的 id "${ph.id}"`);
      else seen.add(ph.id);
      if (!isNum(ph.duration) || ph.duration < 3 || ph.duration > 180) E(`${p}.duration`, "范围 3–180 秒");
      else total += ph.duration;
      if (ph.bg != null && !isColor(ph.bg)) E(`${p}.bg`, "必须是颜色");
      if (ph.tint != null && !isColor(ph.tint)) E(`${p}.tint`, "必须是颜色");
      if (!Array.isArray(ph.attacks) || !ph.attacks.length) E(`${p}.attacks`, "至少要引用 1 个攻击 id");
      else ph.attacks.forEach((ref, k) => {
        const rid = typeof ref === "string" ? ref : ref && ref.id;
        if (!rid) E(`${p}.attacks[${k}]`, "必须是攻击 id 字符串");
        else if (!attacks[rid]) E(`${p}.attacks[${k}]`, `找不到攻击 "${rid}"`);
      });
      if (ph.intro != null && !isObj(ph.intro)) E(`${p}.intro`, "必须是对象 {who,text,duration}");
      if (ph.intro && ph.intro.text != null && typeof ph.intro.text !== "string") E(`${p}.intro.text`, "必须是字符串");
      if (ph.outro != null && typeof ph.outro !== "string") E(`${p}.outro`, "必须是字符串");
    });
    if (total > 0 && total < 20) W("boss.phases", `总时长只有 ${total}s，可能太短`);
    if (total > 600) W("boss.phases", `总时长 ${total}s，注意别让玩家等太久`);
  }

  /* ── 引用完整性：模板/攻击是否真的被用到 ─────────────── */
  const usedTpl = new Set(atkIds.map((id) => attacks[id] && attacks[id].template));
  for (const id of tplIds) if (!usedTpl.has(id)) W(`templates.${id}`, "没有被任何攻击引用（允许，但可能是笔误）");

  return { errors, warnings };
}

/** 给命令行用的一行摘要 */
export function summarize(result) {
  const { errors, warnings } = result;
  const lines = [];
  if (warnings.length) lines.push(`⚠ ${warnings.length} 条警告：\n  - ` + warnings.join("\n  - "));
  if (errors.length) lines.push(`✖ ${errors.length} 条错误：\n  - ` + errors.join("\n  - "));
  if (!errors.length && !warnings.length) lines.push("✔ 数据校验通过");
  return lines.join("\n");
}
