/**
 * data.js — 数据层
 * 负责三件事，引擎其它部分只吃「已经展开好的阶段数据」：
 *   1. loadJson：带 no-store 的 JSON 读取，失败直接抛错（方便 debug 热重载）
 *   2. deepMerge：模组补丁的深合并（对象递归、数组整体替换）
 *   3. expandTemplates：把 spawn.template 展开成具体参数，模板里没写的字段由攻击自己覆盖
 */

export async function loadJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} 载入失败: HTTP ${res.status}`);
  return res.json();
}

export function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch.map((v) => v);
  const baseIsObj = base && typeof base === "object" && !Array.isArray(base);
  if (patch && typeof patch === "object" && !Array.isArray(patch)) {
    const out = { ...(baseIsObj ? base : {}) };
    for (const [k, v] of Object.entries(patch)) {
      out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(baseIsObj ? base[k] : undefined, v) : v;
    }
    return out;
  }
  return patch;
}

/**
 * 展开 spawns 里的 template 引用。
 * 合并顺序：模板 → 攻击里写的字段（后者覆盖前者）。template 名不存在时抛错，避免静默变成空弹幕。
 */
export function expandTemplates(phase, templates, label = "phase") {
  const out = structuredClone(phase);
  const tpl = templates || {};
  for (const step of out.script || []) {
    if (step.type !== "wave") continue;
    for (const ev of step.events || []) {
      const list = ev.spawns || (ev.spawn ? [ev.spawn] : []);
      const expanded = list.map((sp) => {
        if (!sp || !sp.template) return sp;
        const base = tpl[sp.template];
        if (!base) throw new Error(`${label}: 未知模板「${sp.template}」`);
        const { template, ...rest } = sp;
        return { ...base, ...rest };
      });
      if (ev.spawns) ev.spawns = expanded;
      else if (expanded.length) ev.spawn = expanded[0];
    }
  }
  return out;
}
