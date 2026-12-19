/* ══════════════════════════════════════════════════════════════
 *  ZF ASMR —— 后台内容管理（CMS）
 *
 *  存储：Cloudflare KV（env.MEDIA）
 *    · 配置快照：  asmr/cms/config（JSON：version/updatedAt/categories/tools/scenes/content）
 *    · 场景底图：  asmr/scene-file/<sceneId>（原始 bytes + httpMetadata）
 *
 *  默认兜底快照：静态资源 /asmr/data/cms-defaults.json（只读，勿改）。
 *
 *  公开路由：
 *    GET  /api/asmr/config                 合并后的完整配置（ETag / 304）
 *    GET  /api/asmr/scenes/<id>/image      场景底图 bytes
 *
 *  管理路由（前缀 /api/asmr/admin/cms，需管理员）：
 *    GET    /                              当前合并配置
 *    PUT    /categories                    分类整表保存
 *    POST   /categories                    新建分类
 *    PATCH  /categories/<id>               分类局部更新
 *    DELETE /categories/<id>               删除分类（非空 400）
 *    POST   /categories/<id>/reset         内置分类恢复默认
 *    PUT    /tools                         工具整表保存
 *    POST   /tools                         新建自定义工具
 *    PATCH  /tools/<id>                    工具局部更新
 *    DELETE /tools/<id>                    删除自定义工具（内置 400）
 *    POST   /tools/<id>/reset               内置工具恢复默认
 *    POST   /tools/reorder                 工具排序
 *    PUT    /content                       页面文案保存
 *    POST   /content/reset                 文案恢复默认
 *    PUT    /scenes                        场景元数据整表保存
 *    POST   /scenes                        新建自定义场景（multipart）
 *    PATCH  /scenes/<id>                   场景局部更新
 *    DELETE /scenes/<id>                   删除自定义场景（内置 400）
 *    POST   /scenes/<id>/image             替换场景底图（multipart）
 *    POST   /scenes/<id>/reset             内置场景恢复默认
 *    POST   /scenes/reorder                场景排序
 *    POST   /reset                         整块恢复默认
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import { adminContext } from "./voice-auth.js";

/* ── 常量 ────────────────────────────────────────────────────── */

const CONFIG_KEY = "asmr/cms/config";
const SCENE_PREFIX = "asmr/scene-file/";
const META_PREFIX = "asmr/meta/";

const ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const PERIODS = ["day", "night"];
const WEATHERS = [
  "sunny", "light-rain", "moderate-rain",
  "heavy-rain", "thunderstorm", "snow"
];

const GAIN_MIN = 0.25;
const GAIN_MAX = 4;
const MAX_VARIANTS = 20;
const MAX_SCENE_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME = {
  "image/webp": "webp",
  "image/jpeg": "jpeg",
  "image/png": "png"
};

const CONTENT_STR_KEYS = [
  "siteTitle", "brandTitle", "brandSubtitle", "workspaceHint",
  "ageTitle", "ageText", "credits", "onboardingTitle"
];
const CONTENT_MAX = 5000;

/* ── 基础工具 ────────────────────────────────────────────────── */

const clone = (v) => JSON.parse(JSON.stringify(v == null ? {} : v));

function clampNum(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 读取静态默认快照（Worker 内经 ASSETS 绑定；容错返回 null）。 */
let assetsOrigin = "https://assets.internal";
async function readDefaults(env) {
  try {
    if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
      // ASSETS.fetch 需要绝对 URL；origin 在 handleAsmrCms 入口由请求 URL 更新
      const res = await env.ASSETS.fetch(assetsOrigin + "/asmr/data/cms-defaults.json");
      if (res && res.ok) {
        const j = await res.json();
        if (j && typeof j === "object") return j;
      }
    }
  } catch (_) { /* 快照缺失时由调用方兜底为空骨架 */ }
  return null;
}

/* ── 配置合并（KV + 默认快照）────────────────────────────────── */

function fillCategory(raw, def, builtin) {
  return {
    id: String(raw.id),
    name: L.clean(raw.name, 40) || (def && def.name) || "未命名",
    icon: L.clean(raw.icon, 16) || (def && def.icon) || "📁",
    hidden: !!raw.hidden,
    nsfw: !!raw.nsfw,
    builtin
  };
}

function mergeVariants(stored, defVariants) {
  const defMap = new Map((defVariants || []).map((v) => [v.id, v]));
  const out = [];
  const seen = new Set();
  for (const raw of stored) {
    if (!raw || typeof raw !== "object") continue;
    const id = L.clean(raw.id, 24) || ("v" + L.randomHex(4));
    if (seen.has(id)) continue;
    seen.add(id);
    const def = defMap.get(id) || null;
    out.push({
      id,
      name: L.clean(raw.name, 40) || (def && def.name) || "标准",
      src: L.clean(raw.src, 500) || (def && def.src) || "",
      loop: raw.loop === undefined ? (def ? def.loop !== false : true) : !!raw.loop,
      loopStart: raw.loopStart == null ? (def ? def.loopStart ?? null : null) : Number(raw.loopStart),
      loopEnd: raw.loopEnd == null ? (def ? def.loopEnd ?? null : null) : Number(raw.loopEnd),
      gain: raw.gain == null || raw.gain === "" ? (def ? Number(def.gain) || 1 : 1) : Number(raw.gain),
      note: L.clean(raw.note, 200) || (def && def.note) || "",
      ...(raw.uploadId ? { uploadId: String(raw.uploadId) } : {})
    });
  }
  // 注意：已落库的 variants 是权威快照，管理员删掉的默认变体不得被补回；
  // 仅当快照本身缺失 variants 字段时，fillTool 才回退到默认变体。
  return out;
}

function fillTool(raw, def, builtin) {
  const variants = Array.isArray(raw.variants)
    ? mergeVariants(raw.variants, def && def.variants || [])
    : clone((def && def.variants) || []);
  return {
    id: String(raw.id),
    name: L.clean(raw.name, 40) || (def && def.name) || "未命名工具",
    icon: L.clean(raw.icon, 16) || (def && def.icon) || "🔧",
    desc: raw.desc == null ? (def && def.desc) || "" : L.clean(raw.desc, 500),
    category: String(raw.category || (def && def.category) || ""),
    nsfw: !!raw.nsfw,
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : (def && def.order) || 0,
    hidden: !!raw.hidden,
    defaultVolume: clampNum(raw.defaultVolume, (def && def.defaultVolume) || 0.8, 0.05, 1),
    defaultSpeed: clampNum(raw.defaultSpeed, (def && def.defaultSpeed) || 1, 0.5, 1.5),
    randomVariant: !!raw.randomVariant,
    kind: raw.kind === "synth" ? "synth" : "sample",
    source: String(raw.source || (def && def.source) || "sample"),
    builtin,
    variants,
    ...(raw.loop !== undefined || (def && def.loop !== undefined) ? { loop: !!(raw.loop ?? (def && def.loop)) } : {}),
    ...(raw.duration != null || (def && def.duration != null) ? { duration: Number(raw.duration ?? def.duration) } : {}),
    ...(raw.maxVolume != null || (def && def.maxVolume != null) ? { maxVolume: Number(raw.maxVolume ?? def.maxVolume) } : {}),
    ...(raw.special || (def && def.special) ? { special: def ? def.special : raw.special } : {})
  };
}

function fillScene(raw, def, builtin) {
  return {
    id: String(raw.id),
    name: L.clean(raw.name, 40) || (def && def.name) || "未命名场景",
    period: PERIODS.includes(raw.period) ? raw.period : ((def && def.period) || "day"),
    weather: WEATHERS.includes(raw.weather) ? raw.weather : ((def && def.weather) || "sunny"),
    image: L.clean(raw.image, 500) || (def && def.image) || "",
    hidden: !!raw.hidden,
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : (def && def.order) || 0,
    builtin
  };
}

function mergeSection(stored, defaults, fill) {
  const defMap = new Map((defaults || []).map((d) => [d.id, d]));
  const out = [];
  const seen = new Set();
  // 已落库的配置快照为权威：管理员删除的分类/工具/场景不得被默认值重新补回；
  // 仅当该段缺失（非数组）时才回退到静态默认。
  const arr = Array.isArray(stored) ? stored : (Array.isArray(defaults) ? defaults : []);
  for (const raw of arr) {
    if (!raw || typeof raw !== "object" || !raw.id) continue;
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    const def = defMap.get(raw.id) || null;
    out.push(fill(raw, def, !!def));
  }
  return out;
}

function mergeContent(stored, defaults) {
  const out = clone(defaults && defaults.content || {});
  if (stored && typeof stored === "object") {
    for (const k of Object.keys(stored)) {
      if (CONTENT_STR_KEYS.includes(k)) out[k] = L.clean(stored[k], CONTENT_MAX);
      else if (k === "onboardingSteps") out[k] = stored[k];
    }
  }
  return out;
}

/** 读 KV 配置并与默认快照合并；损坏 JSON 不导致 500。 */
export async function readConfig(env) {
  const defaults = await readDefaults(env) || { categories: [], tools: [], scenes: [], content: {} };
  let stored = null;
  try { stored = await env.MEDIA.get(CONFIG_KEY, "json"); } catch (_) { stored = null; }

  if (!stored || typeof stored !== "object") {
    return {
      version: "defaults-1",
      updatedAt: 0,
      categories: defaults.categories.map((d) => fillCategory(clone(d), d, true)),
      tools: defaults.tools.map((d) => fillTool(clone(d), d, true)),
      scenes: defaults.scenes.map((d) => fillScene(clone(d), d, true)),
      content: mergeContent(null, defaults)
    };
  }

  return {
    version: String(stored.version || "draft"),
    updatedAt: Number(stored.updatedAt) || 0,
    categories: mergeSection(stored.categories, defaults.categories, fillCategory),
    tools: mergeSection(stored.tools, defaults.tools, fillTool),
    scenes: mergeSection(stored.scenes, defaults.scenes, fillScene),
    content: mergeContent(stored.content, defaults)
  };
}

/** 生成新 version/updatedAt 并写回 KV；失败返回 false。 */
async function writeConfig(env, cfg) {
  cfg.version = "v" + Date.now() + "-" + L.randomHex(3);
  cfg.updatedAt = Date.now();
  try {
    await env.MEDIA.put(CONFIG_KEY, JSON.stringify(cfg));
    return true;
  } catch (e) {
    console.error("[asmr-cms] 写入失败: %s", e && e.message);
    return false;
  }
}

/* ── 载荷校验 ─────────────────────────────────────────────────── */

function validateCategoryPayload(raw, defCatMap, existingIds) {
  const id = L.clean(raw.id, 32);
  if (!ID_RE.test(id)) return { error: "分类 id 不合法（小写字母/数字/中划线/下划线，2–32 位）" };
  if (existingIds && existingIds.has(id)) return { error: "分类 id 已存在：" + id };
  const name = L.clean(raw.name, 40);
  if (!name) return { error: "分类名称不能为空" };
  const icon = L.clean(raw.icon, 16);
  return { value: {
    id,
    name,
    icon,
    hidden: !!raw.hidden,
    nsfw: !!raw.nsfw,
    builtin: !!defCatMap.get(id)
  } };
}

function validateVariantPayload(raw, index) {
  let src = L.clean(raw.src, 500);
  const uploadId = raw.uploadId ? L.clean(raw.uploadId, 64) : null;
  // 只要带 uploadId（上传/替换音频）就以该上传资源为准，避免旧 src 覆盖新音频
  if (uploadId) src = "/api/asmr/uploads/" + uploadId + "/file";
  if (!src) return { error: "变体音频不能为空" };
  if (!/^\/(asmr\/|api\/asmr\/uploads\/)/.test(src)) return { error: "变体音频路径不合法" };

  let loopStart = null;
  let loopEnd = null;
  if (raw.loopStart !== undefined && raw.loopStart !== null && raw.loopStart !== "") {
    const s = Number(raw.loopStart);
    const e = (raw.loopEnd === undefined || raw.loopEnd === null || raw.loopEnd === "") ? null : Number(raw.loopEnd);
    if (!Number.isFinite(s) || s < 0) return { error: "循环起点必须是非负数字" };
    if (e === null || !Number.isFinite(e)) return { error: "循环起点与终点必须同时填写" };
    if (!(s < e)) return { error: "循环起点必须小于终点" };
    loopStart = s;
    loopEnd = e;
  }

  let gain = raw.gain === undefined || raw.gain === null || raw.gain === "" ? 1 : Number(raw.gain);
  if (!Number.isFinite(gain) || gain < GAIN_MIN || gain > GAIN_MAX) {
    return { error: "增益需在 " + GAIN_MIN + " ~ " + GAIN_MAX + " 之间" };
  }

  const name = L.clean(raw.name, 40) || ("变体 " + (index + 1));
  const note = L.clean(raw.note, 200);
  const id = L.clean(raw.id, 24) || ("v" + L.randomHex(4));
  return { value: {
    id,
    name,
    src,
    loop: raw.loop === undefined ? true : !!raw.loop,
    loopStart,
    loopEnd,
    gain,
    note,
    ...(uploadId ? { uploadId } : {})
  } };
}

/**
 * 校验工具载荷。base 为已存在/默认工具，用于保留运行时字段
 * （kind/source/special/loop/duration/maxVolume）。
 */
function validateToolPayload(raw, base, opts) {
  const id = L.clean(raw.id, 32);
  if (opts.requireId) {
    if (!ID_RE.test(id)) return { error: "工具 id 不合法" };
    if (opts.existingIds && !opts.existingIds.has(id)) return { error: "工具不存在：" + id };
  } else if (id) {
    if (!ID_RE.test(id)) return { error: "工具 id 不合法" };
    if (opts.existingIds && opts.existingIds.has(id)) return { error: "工具 id 已存在：" + id };
  }

  const name = L.clean(raw.name, 40);
  if (!name) return { error: "工具名称不能为空" };
  const category = L.clean(raw.category, 32);
  if (!opts.catIds.has(category)) return { error: "分类不存在：" + category };

  const icon = L.clean(raw.icon, 16);
  const desc = L.clean(raw.desc, 500);
  const nsfw = !!raw.nsfw;
  const order = Number.isFinite(Number(raw.order)) ? Number(raw.order) : 0;
  const hidden = !!raw.hidden;
  const defaultVolume = clampNum(raw.defaultVolume, (base && base.defaultVolume) || 0.8, 0.05, 1);
  const defaultSpeed = clampNum(raw.defaultSpeed, (base && base.defaultSpeed) || 1, 0.5, 1.5);
  const kind = base ? base.kind : (raw.kind === "synth" ? "synth" : "sample");
  const source = base ? base.source : (id && opts.defToolMap.get(id) ? opts.defToolMap.get(id).source : "custom");
  const builtin = !!(id && opts.defToolMap.get(id));
  const special = base && base.special;

  let variants = [];
  if (raw.variants !== undefined) {
    if (!Array.isArray(raw.variants)) return { error: "variants 必须是数组" };
    if (raw.variants.length > MAX_VARIANTS) return { error: "变体数量最多 " + MAX_VARIANTS + " 个" };
    const errs = [];
    raw.variants.forEach((v, i) => {
      const r = validateVariantPayload(v, i);
      if (r.error) errs.push(r.error);
      else variants.push(r.value);
    });
    if (errs.length) return { error: errs[0] };
  } else if (base && Array.isArray(base.variants)) {
    variants = clone(base.variants);
  }

  if (kind === "sample" && !special && variants.length < 1) {
    return { error: "素材工具至少需要 1 个变体" };
  }
  // 随机变体仅素材类可用；合成类与随机耳语强制关闭
  const randomVariant = kind === "sample" && !special ? !!raw.randomVariant : false;

  return { value: {
    id: id || ("custom-" + L.randomHex(12)),
    name, icon, desc, category, nsfw, order, hidden,
    defaultVolume, defaultSpeed, randomVariant, kind, source, builtin, variants,
    ...(base && base.loop !== undefined ? { loop: !!base.loop } : {}),
    ...(base && base.duration != null ? { duration: base.duration } : {}),
    ...(base && base.maxVolume != null ? { maxVolume: base.maxVolume } : {}),
    ...(special ? { special } : {})
  } };
}

function validateScenePayload(raw, base, defSceneMap) {
  const name = L.clean(raw.name, 40);
  if (!name) return { error: "场景名称不能为空" };
  const period = PERIODS.includes(raw.period) ? raw.period : (base ? base.period : "day");
  const weather = WEATHERS.includes(raw.weather) ? raw.weather : (base ? base.weather : "sunny");
  const hidden = !!raw.hidden;
  const order = Number.isFinite(Number(raw.order)) ? Number(raw.order) : (base ? base.order : 0);
  const image = L.clean(raw.image, 500) || (base ? base.image : "");
  const id = String(raw.id || (base && base.id) || ("scene-" + L.randomHex(12)));
  return { value: {
    id, name, period, weather, image, hidden, order,
    builtin: !!defSceneMap.get(id)
  } };
}

function validateContentPayload(raw, base) {
  if (!raw || typeof raw !== "object") return { error: "content 必须是对象" };
  const out = clone(base || {});
  for (const k of CONTENT_STR_KEYS) {
    if (raw[k] !== undefined) {
      const s = L.clean(raw[k], CONTENT_MAX);
      if (!s) return { error: "文案字段不能为空：" + k };
      out[k] = s;
    }
  }
  if (raw.onboardingSteps !== undefined) {
    if (!Array.isArray(raw.onboardingSteps) || raw.onboardingSteps.length < 1 || raw.onboardingSteps.length > 5) {
      return { error: "引导步骤需为 1–5 项" };
    }
    out.onboardingSteps = raw.onboardingSteps.map((s) => ({
      icon: L.clean(s.icon, 16),
      title: L.clean(s.title, 40),
      body: L.clean(s.body, 2000),
      sub: L.clean(s.sub, 1000)
    }));
  }
  const unknown = Object.keys(raw).filter((k) => !CONTENT_STR_KEYS.includes(k) && k !== "onboardingSteps");
  if (unknown.length) return { error: "未知文案字段：" + unknown.join(", ") };
  return { value: out };
}

/* ── 音频上传记录存在性（供工具变体校验）───────────────────────── */

async function uploadExists(env, id) {
  if (!/^[a-z0-9_-]{6,64}$/i.test(String(id || ""))) return false;
  try {
    const m = await env.MEDIA.get(META_PREFIX + id, "json");
    return !!(m && m.id);
  } catch (_) { return false; }
}

/* ── 场景图上传解析 ──────────────────────────────────────────── */

async function parseSceneImage(request) {
  const ct = String(request.headers.get("content-type") || "").toLowerCase();
  let bytes = null;
  let fileName = "";
  let fields = {};

  if (ct.indexOf("multipart/form-data") === 0) {
    let form = null;
    try { form = await request.formData(); } catch (_) { return { error: "上传内容不是有效的表单", status: 400 }; }
    for (const [k, v] of form.entries()) {
      if (typeof v === "string") fields[k] = v;
    }
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") return { error: "没有选择图片", status: 400 };
    fileName = String(file.name || "");
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (_) { return { error: "读取上传图片失败", status: 400 }; }
  } else {
    try { bytes = new Uint8Array(await request.arrayBuffer()); } catch (_) { return { error: "读取上传图片失败", status: 400 }; }
  }

  if (!bytes || !bytes.length) return { error: "图片内容为空", status: 400 };
  if (bytes.length > MAX_SCENE_BYTES) return { error: "场景图不能超过 10 MB", status: 413 };

  const mime = ct.split(";")[0].trim();
  const extGuess = fileName.indexOf(".") >= 0 ? fileName.split(".").pop().toLowerCase() : "";
  let type = IMAGE_MIME[mime];
  if (!type) {
    const byExt = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };
    if (byExt[extGuess]) type = IMAGE_MIME[byExt[extGuess]];
  }
  if (!type) return { error: "不支持的图片格式，仅支持 webp / jpeg / png", status: 400 };

  return { bytes, mime: IMAGE_MIME[type], fields };
}

/* ── 响应构造 ────────────────────────────────────────────────── */

function configResponse(cfg, request) {
  const body = JSON.stringify({
    ok: true,
    version: cfg.version,
    updatedAt: cfg.updatedAt,
    categories: cfg.categories,
    tools: cfg.tools,
    scenes: cfg.scenes,
    content: cfg.content
  });
  const etag = '"' + cfg.version + '"';
  const ifNone = request.headers.get("if-none-match") || "";
  if (ifNone.indexOf(cfg.version) >= 0) {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, "Cache-Control": "public, max-age=15, stale-while-revalidate=60" }
    });
  }
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=15, stale-while-revalidate=60",
      ETag: etag
    }
  });
}

async function sceneImageResponse(env, id) {
  let bytes = null;
  try { bytes = await env.MEDIA.get(SCENE_PREFIX + id, "arrayBuffer"); } catch (_) {}
  if (!bytes || !bytes.byteLength) return L.fail("场景图不存在或已被删除", 404);
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff"
    }
  });
}

/** 清理不在保留集合内的场景底图 KV。 */
async function purgeSceneFiles(env, keepIds) {
  try {
    const list = await env.MEDIA.list({ prefix: SCENE_PREFIX });
    for (const k of list.keys || []) {
      const id = k.name.slice(SCENE_PREFIX.length);
      if (!keepIds.has(id)) await env.MEDIA.delete(k.name);
    }
  } catch (_) { /* 清理失败不阻塞主流程 */ }
}

/* ══ HTTP 分发 ══════════════════════════════════════════════════ */

export async function handleAsmrCms(request, env, ctx, url) {
  const p = url.pathname;
  if (p.indexOf("/api/asmr/") !== 0) return null;
  if (url && url.origin) assetsOrigin = url.origin;
  const method = request.method.toUpperCase();

  /* 公开：完整配置（ETag / 304） */
  if (p === "/api/asmr/config" && method === "GET") {
    const cfg = await readConfig(env);
    return configResponse(cfg, request);
  }

  /* 公开：场景底图 */
  const sceneImg = /^\/api\/asmr\/scenes\/([^/]+)\/image$/.exec(p);
  if (sceneImg && method === "GET") return sceneImageResponse(env, sceneImg[1]);

  if (p !== "/api/asmr/admin/cms" && p.indexOf("/api/asmr/admin/cms/") !== 0) return null;

  const ac = await adminContext(env, request);
  if (!ac) return L.fail("需要管理员权限", 403);

  if (p === "/api/asmr/admin/cms" && method === "GET") {
    const cfg0 = await readConfig(env);
    return L.json({
      ok: true, version: cfg0.version, updatedAt: cfg0.updatedAt,
      categories: cfg0.categories, tools: cfg0.tools, scenes: cfg0.scenes, content: cfg0.content
    });
  }

  const cfg = await readConfig(env);
  const defaults = await readDefaults(env) || { categories: [], tools: [], scenes: [], content: {} };
  const defCatMap = new Map(defaults.categories.map((c) => [c.id, c]));
  const defToolMap = new Map(defaults.tools.map((t) => [t.id, t]));
  const defSceneMap = new Map(defaults.scenes.map((s) => [s.id, s]));
  const catIds = new Set(cfg.categories.map((c) => c.id));
  const existingToolIds = new Set(cfg.tools.map((t) => t.id));
  const existingSceneIds = new Set(cfg.scenes.map((s) => s.id));

  const ok = (extra) => L.json(Object.assign({
    ok: true,
    version: cfg.version,
    updatedAt: cfg.updatedAt,
    categories: cfg.categories,
    tools: cfg.tools,
    scenes: cfg.scenes,
    content: cfg.content
  }, extra || {}));

  const save = async () => {
    if (!(await writeConfig(env, cfg))) return L.fail("配置保存失败，请稍后重试", 500);
    return ok();
  };

  const readBody = async () => {
    try { return await L.readJSON(request, 256 * 1024); } catch (_) { return undefined; }
  };

  /* ── 重置整块 ─────────────────────────────────────────────── */
  if (p === "/api/asmr/admin/cms/reset" && method === "POST") {
    const body = await readBody();
    const section = body && typeof body.section === "string" ? body.section : "all";
    if (!["all", "categories", "tools", "scenes", "content"].includes(section)) {
      return L.fail("section 不合法", 400);
    }
    if (section === "all") {
      try { await env.MEDIA.delete(CONFIG_KEY); } catch (_) {}
      await purgeSceneFiles(env, new Set());
      const fresh = await readConfig(env);
      cfg.categories = fresh.categories;
      cfg.tools = fresh.tools;
      cfg.scenes = fresh.scenes;
      cfg.content = fresh.content;
      cfg.version = "defaults-1";
      cfg.updatedAt = Date.now();
      return ok();
    }
    if (section === "categories") cfg.categories = clone(defaults.categories);
    if (section === "tools") cfg.tools = clone(defaults.tools);
    if (section === "scenes") {
      cfg.scenes = clone(defaults.scenes);
      await purgeSceneFiles(env, new Set(cfg.scenes.map((s) => s.id)));
    }
    if (section === "content") cfg.content = clone(defaults.content);
    return save();
  }

  /* ── 分类 ─────────────────────────────────────────────────── */
  const catBase = "/api/asmr/admin/cms/categories";
  if (p === catBase) {
    if (method === "GET") return ok();

    if (method === "PUT") {
      const body = await readBody();
      if (!body || !Array.isArray(body.categories)) return L.fail("categories 必须是数组", 400);
      const existing = new Set();
      const next = [];
      for (const raw of body.categories) {
        const r = validateCategoryPayload(raw, defCatMap, existing);
        if (r.error) return L.fail(r.error, 400);
        existing.add(r.value.id);
        next.push(r.value);
      }
      cfg.categories = next;
      return save();
    }

    if (method === "POST") {
      const body = await readBody();
      if (!body) return L.fail("请求内容无效", 400);
      if (!body.id) body.id = "cat-" + L.randomHex(4);
      const existing = new Set(cfg.categories.map((c) => c.id));
      const r = validateCategoryPayload(body, defCatMap, existing);
      if (r.error) return L.fail(r.error, 400);
      cfg.categories.push(r.value);
      if (!(await writeConfig(env, cfg))) return L.fail("配置保存失败，请稍后重试", 500);
      return L.json(Object.assign({
        ok: true, version: cfg.version, updatedAt: cfg.updatedAt,
        categories: cfg.categories, tools: cfg.tools, scenes: cfg.scenes, content: cfg.content
      }, { item: r.value }));
    }
  }

  const catMatch = /^\/api\/asmr\/admin\/cms\/categories\/([^/]+)(?:\/reset)?$/.exec(p);
  if (catMatch) {
    const id = catMatch[1];
    const isReset = p.endsWith("/reset");
    const idx = cfg.categories.findIndex((c) => c.id === id);

    if (method === "POST" && isReset) {
      if (!defCatMap.get(id)) return L.fail("自定义分类无默认配置", 400);
      cfg.categories = cfg.categories.map((c) => c.id === id ? fillCategory(clone(defCatMap.get(id)), defCatMap.get(id), true) : c);
      return save();
    }

    if (idx < 0) return L.fail("分类不存在：" + id, 404);
    const target = cfg.categories[idx];

    if (method === "PATCH") {
      const body = await readBody();
      if (!body) return L.fail("请求内容无效", 400);
      const merged = Object.assign({}, target, {
        name: body.name !== undefined ? body.name : target.name,
        icon: body.icon !== undefined ? body.icon : target.icon,
        hidden: body.hidden !== undefined ? !!body.hidden : target.hidden,
        nsfw: body.nsfw !== undefined ? !!body.nsfw : target.nsfw
      });
      const r = validateCategoryPayload(merged, defCatMap, null);
      if (r.error) return L.fail(r.error, 400);
      cfg.categories[idx] = r.value;
      return save();
    }

    if (method === "DELETE") {
      const inUse = cfg.tools.some((t) => t.category === id);
      if (inUse) return L.fail("该分类下仍有工具，请先移走或删除工具", 400);
      cfg.categories.splice(idx, 1);
      return save();
    }
  }

  /* ── 工具 ─────────────────────────────────────────────────── */
  const toolBase = "/api/asmr/admin/cms/tools";
  if (p === toolBase) {
    if (method === "GET") return ok();

    if (method === "PUT") {
      const body = await readBody();
      if (!body || !Array.isArray(body.tools)) return L.fail("tools 必须是数组", 400);
      const next = [];
      const seen = new Set();
      for (const raw of body.tools) {
        const id = L.clean(raw && raw.id, 32);
        if (!ID_RE.test(id)) return L.fail("工具 id 不合法", 400);
        if (seen.has(id)) return L.fail("工具 id 重复：" + id, 400);
        seen.add(id);
        const base = defToolMap.get(id) || cfg.tools.find((t) => t.id === id) || null;
        const r = validateToolPayload(raw, base, {
          catIds, defToolMap, existingIds: existingToolIds
        });
        if (r.error) return L.fail(r.error, 400);
        next.push(r.value);
      }
      cfg.tools = next;
      return save();
    }

    if (method === "POST") {
      const body = await readBody();
      if (!body) return L.fail("请求内容无效", 400);
      if (body.order === undefined || body.order === null || body.order === "") {
        body.order = cfg.tools.reduce((m, t) => Math.max(m, Number(t.order) || 0), -1) + 1;
      }
      const r = validateToolPayload(body, null, {
        catIds, defToolMap, existingIds: existingToolIds
      });
      if (r.error) return L.fail(r.error, 400);
      // 变体引用的上传记录必须存在
      for (const v of r.value.variants) {
        let uploadId = v.uploadId || null;
        if (!uploadId) {
          const m = /^\/api\/asmr\/uploads\/([^/]+)\/file$/.exec(v.src || "");
          if (m) uploadId = m[1];
        }
        if (uploadId && !(await uploadExists(env, uploadId))) {
          return L.fail("变体引用的音频不存在：" + uploadId, 400);
        }
      }
      cfg.tools.push(r.value);
      if (!(await writeConfig(env, cfg))) return L.fail("配置保存失败，请稍后重试", 500);
      return L.json(Object.assign({
        ok: true, version: cfg.version, updatedAt: cfg.updatedAt,
        categories: cfg.categories, tools: cfg.tools, scenes: cfg.scenes, content: cfg.content
      }, { item: r.value }));
    }
  }

  if (p === "/api/asmr/admin/cms/tools/reorder" && method === "POST") {
    const body = await readBody();
    if (!body || !Array.isArray(body.order)) return L.fail("order 必须是数组", 400);
    const ids = body.order.filter((x) => typeof x === "string");
    const idSet = new Set(ids);
    if (idSet.size !== ids.length) return L.fail("排序 id 重复", 400);
    for (const id of ids) {
      if (!existingToolIds.has(id)) return L.fail("工具不存在：" + id, 400);
    }
    const byId = new Map(cfg.tools.map((t) => [t.id, t]));
    const next = [];
    ids.forEach((id, i) => {
      const t = Object.assign({}, byId.get(id), { order: i });
      next.push(t);
    });
    // 未出现在排序列表里的工具追加到末尾
    for (const t of cfg.tools) {
      if (!idSet.has(t.id)) next.push(Object.assign({}, t, { order: next.length }));
    }
    cfg.tools = next;
    return save();
  }

  const toolMatch = /^\/api\/asmr\/admin\/cms\/tools\/([^/]+)(?:\/reset)?$/.exec(p);
  if (toolMatch) {
    const id = toolMatch[1];
    const isReset = p.endsWith("/reset");
    const idx = cfg.tools.findIndex((t) => t.id === id);

    if (method === "POST" && isReset) {
      if (!defToolMap.get(id)) return L.fail("自定义工具无默认配置", 400);
      cfg.tools = cfg.tools.map((t) => t.id === id ? fillTool(clone(defToolMap.get(id)), defToolMap.get(id), true) : t);
      return save();
    }

    if (idx < 0) return L.fail("工具不存在：" + id, 404);
    const target = cfg.tools[idx];

    if (method === "PATCH") {
      const body = await readBody();
      if (!body) return L.fail("请求内容无效", 400);
      // 合成类 / 随机耳语：不允许改 variants
      if (body.variants !== undefined && (target.kind === "synth" || target.special)) {
        return L.fail("合成类仅可改元数据", 400);
      }
      const merged = Object.assign({}, target, {
        name: body.name !== undefined ? body.name : target.name,
        icon: body.icon !== undefined ? body.icon : target.icon,
        desc: body.desc !== undefined ? body.desc : target.desc,
        category: body.category !== undefined ? body.category : target.category,
        nsfw: body.nsfw !== undefined ? body.nsfw : target.nsfw,
        hidden: body.hidden !== undefined ? !!body.hidden : target.hidden,
        order: body.order !== undefined ? body.order : target.order,
        defaultVolume: body.defaultVolume !== undefined ? body.defaultVolume : target.defaultVolume,
        defaultSpeed: body.defaultSpeed !== undefined ? body.defaultSpeed : target.defaultSpeed,
        randomVariant: body.randomVariant !== undefined ? body.randomVariant : target.randomVariant,
        variants: body.variants !== undefined ? body.variants : target.variants
      });
      const r = validateToolPayload(merged, target, {
        catIds, defToolMap, existingIds: existingToolIds, requireId: true
      });
      if (r.error) return L.fail(r.error, 400);
      cfg.tools[idx] = r.value;
      return save();
    }

    if (method === "DELETE") {
      if (target.builtin) return L.fail("内置工具请使用隐藏", 400);
      cfg.tools.splice(idx, 1);
      return save();
    }
  }

  /* ── 页面文案 ─────────────────────────────────────────────── */
  if (p === "/api/asmr/admin/cms/content" && method === "PUT") {
    const body = await readBody();
    const r = validateContentPayload(body && body.content, cfg.content);
    if (r.error) return L.fail(r.error, 400);
    cfg.content = r.value;
    return save();
  }

  if (p === "/api/asmr/admin/cms/content/reset" && method === "POST") {
    cfg.content = clone(defaults.content);
    return save();
  }

  /* ── 场景 ─────────────────────────────────────────────────── */
  const sceneBase = "/api/asmr/admin/cms/scenes";
  if (p === sceneBase) {
    if (method === "GET") return ok();

    if (method === "PUT") {
      const body = await readBody();
      if (!body || !Array.isArray(body.scenes)) return L.fail("scenes 必须是数组", 400);
      const next = [];
      const seen = new Set();
      for (const raw of body.scenes) {
        const id = L.clean(raw && raw.id, 32);
        if (!existingSceneIds.has(id)) return L.fail("场景不存在：" + id, 400);
        if (seen.has(id)) return L.fail("场景 id 重复：" + id, 400);
        seen.add(id);
        const base = cfg.scenes.find((s) => s.id === id) || null;
        const r = validateScenePayload(raw, base, defSceneMap);
        if (r.error) return L.fail(r.error, 400);
        next.push(r.value);
      }
      cfg.scenes = next;
      return save();
    }

    if (method === "POST") {
      const parsed = await parseSceneImage(request);
      if (parsed.error) return L.fail(parsed.error, parsed.status);
      const f = parsed.fields || {};
      const payload = {
        name: f.name,
        period: f.period,
        weather: f.weather,
        order: cfg.scenes.reduce((m, s) => Math.max(m, Number(s.order) || 0), -1) + 1
      };
      const r = validateScenePayload(payload, null, defSceneMap);
      if (r.error) return L.fail(r.error, 400);
      const scene = r.value;
      scene.image = "/api/asmr/scenes/" + scene.id + "/image?v=" + Date.now();
      try {
        await env.MEDIA.put(SCENE_PREFIX + scene.id, parsed.bytes, {
          httpMetadata: { contentType: parsed.mime }
        });
      } catch (e) {
        console.error("[asmr-cms] 场景图写入失败: %s", e && e.message);
        return L.fail("场景图保存失败，请稍后重试", 500);
      }
      cfg.scenes.push(scene);
      if (!(await writeConfig(env, cfg))) return L.fail("配置保存失败，请稍后重试", 500);
      return L.json(Object.assign({
        ok: true, version: cfg.version, updatedAt: cfg.updatedAt,
        categories: cfg.categories, tools: cfg.tools, scenes: cfg.scenes, content: cfg.content
      }, { scene }));
    }
  }

  if (p === "/api/asmr/admin/cms/scenes/reorder" && method === "POST") {
    const body = await readBody();
    if (!body || !Array.isArray(body.order)) return L.fail("order 必须是数组", 400);
    const ids = body.order.filter((x) => typeof x === "string");
    const idSet = new Set(ids);
    if (idSet.size !== ids.length) return L.fail("排序 id 重复", 400);
    for (const id of ids) {
      if (!existingSceneIds.has(id)) return L.fail("场景不存在：" + id, 400);
    }
    const byId = new Map(cfg.scenes.map((s) => [s.id, s]));
    const next = [];
    ids.forEach((id, i) => {
      next.push(Object.assign({}, byId.get(id), { order: i }));
    });
    for (const s of cfg.scenes) {
      if (!idSet.has(s.id)) next.push(Object.assign({}, s, { order: next.length }));
    }
    cfg.scenes = next;
    return save();
  }

  const sceneMatch = /^\/api\/asmr\/admin\/cms\/scenes\/([^/]+)(?:\/image|\/reset)?$/.exec(p);
  if (sceneMatch) {
    const id = sceneMatch[1];
    const isImage = p.endsWith("/image");
    const isReset = p.endsWith("/reset");
    const idx = cfg.scenes.findIndex((s) => s.id === id);

    if (method === "POST" && isReset) {
      if (!defSceneMap.get(id)) return L.fail("自定义场景无默认配置", 400);
      try { await env.MEDIA.delete(SCENE_PREFIX + id); } catch (_) {}
      cfg.scenes = cfg.scenes.map((s) => s.id === id ? fillScene(clone(defSceneMap.get(id)), defSceneMap.get(id), true) : s);
      return save();
    }

    if (idx < 0) return L.fail("场景不存在：" + id, 404);
    const target = cfg.scenes[idx];

    if (method === "POST" && isImage) {
      const parsed = await parseSceneImage(request);
      if (parsed.error) return L.fail(parsed.error, parsed.status);
      try {
        await env.MEDIA.put(SCENE_PREFIX + id, parsed.bytes, {
          httpMetadata: { contentType: parsed.mime }
        });
      } catch (e) {
        console.error("[asmr-cms] 场景图写入失败: %s", e && e.message);
        return L.fail("场景图保存失败，请稍后重试", 500);
      }
      target.image = "/api/asmr/scenes/" + id + "/image?v=" + Date.now();
      cfg.scenes[idx] = target;
      return save();
    }

    if (method === "PATCH") {
      const body = await readBody();
      if (!body) return L.fail("请求内容无效", 400);
      const merged = Object.assign({}, target, {
        name: body.name !== undefined ? body.name : target.name,
        period: body.period !== undefined ? body.period : target.period,
        weather: body.weather !== undefined ? body.weather : target.weather,
        hidden: body.hidden !== undefined ? !!body.hidden : target.hidden,
        order: body.order !== undefined ? body.order : target.order
      });
      const r = validateScenePayload(merged, target, defSceneMap);
      if (r.error) return L.fail(r.error, 400);
      cfg.scenes[idx] = r.value;
      return save();
    }

    if (method === "DELETE") {
      if (target.builtin) return L.fail("内置场景请使用隐藏", 400);
      try { await env.MEDIA.delete(SCENE_PREFIX + id); } catch (_) {}
      cfg.scenes.splice(idx, 1);
      return save();
    }
  }

  return null;
}
