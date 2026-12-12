/* 数据加载：三个 JSON 合并成一个 bundle，支持模组覆盖与热重载。
 *
 * 缓存策略：
 * - 正常访问用浏览器默认缓存（配合 _headers 里给 data/*.json 设的短 max-age）；
 * - 带 ?nocache=1 或 debug 热重载时加时间戳 + no-store，保证改完刷新立刻生效。
 */

import { validateBundle, summarize } from "./schema.js";

const DATA_DIR = new URL("../data/", import.meta.url);

function bust(url, noCache) {
  if (!noCache) return url;
  const u = new URL(url, location.href);
  u.searchParams.set("t", String(Date.now()));
  return u.toString();
}

async function getJSON(url, noCache) {
  const res = await fetch(bust(url, noCache), {
    cache: noCache ? "no-store" : "default",
    credentials: "same-origin"
  });
  if (!res.ok) throw new Error(`${new URL(url, location.href).pathname} → HTTP ${res.status}`);
  try { return await res.json(); }
  catch (_) { throw new Error(`${new URL(url, location.href).pathname} 不是合法 JSON`); }
}

/**
 * 解析 ?mod= 参数：
 *   ?mod=example-mod       → data/mods/example-mod.json（同源）
 *   ?mod=/resonance/data/mods/xxx.json → 同源绝对路径
 *   ?mod=https://…/x.json  → 跨域（需对方带 CORS 头）
 *   data: / blob: 一律拒绝，避免把任意脚本塞进数据管线
 */
export function resolveMod(modParam) {
  if (!modParam) return null;
  const raw = String(modParam).trim();
  if (!raw) return null;
  if (/^(data|blob|javascript|file):/i.test(raw)) {
    throw new Error("不支持的模组地址协议（只允许同源路径或 https 链接）");
  }
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("/")) return raw;
  if (/\.json$/i.test(raw)) return raw.startsWith("./") ? raw : `./data/mods/${raw}`;
  return `./data/mods/${raw}.json`;
}

/** 合并模组：按键覆盖；phases 按 id 局部打补丁，新 id 追加；_remove 可删条目 */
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

/**
 * 载入完整数据包。
 * @returns {{bundle:object, modName:string|null, warnings:string[]}}
 */
export async function loadBundle({ mod = null, noCache = false } = {}) {
  const [boss, templates, attacks] = await Promise.all([
    getJSON(new URL("boss.json", DATA_DIR).toString(), noCache),
    getJSON(new URL("templates.json", DATA_DIR).toString(), noCache),
    getJSON(new URL("attacks.json", DATA_DIR).toString(), noCache)
  ]);

  let bundle = { boss, templates, attacks };
  let modName = null;

  if (mod) {
    const url = resolveMod(mod);
    const modData = await getJSON(url, noCache);
    bundle = mergeBundle(bundle, modData);
    modName = modData.name || modData.id || String(mod);
  }

  const result = validateBundle(bundle);
  if (result.errors.length) {
    const err = new Error("数据校验未通过\n" + summarize(result));
    err.errors = result.errors;
    err.warnings = result.warnings;
    throw err;
  }
  return { bundle, modName, warnings: result.warnings };
}

export { summarize };
