/* ZF ASMR 后台内容管理（CMS）后端单测。
 * 不依赖第三方库：内存伪造 MEDIA KV 与 D1（sessions 管理员令牌），
 * 静态默认快照经伪造 ASSETS 绑定读取 asmr/data/cms-defaults.json。
 * 运行：node --no-warnings tests/asmr/asmr-cms.test.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleAsmrCms } from "../../src/asmr-cms.js";
import { handleAsmrMedia } from "../../src/asmr-media.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/* ── 伪造数据库（管理员令牌走 sessions 表）────────────────────── */

const adminSessions = { "admin-token": Date.now() + 3600_000 };

const DB = {
  prepare(sql) {
    const run = {
      async first() {
        if (/FROM sessions/.test(sql)) {
          const exp = adminSessions[this._args[0]];
          return exp ? { exp } : null;
        }
        return null;
      },
      async all() { return { results: [] }; },
      async run() { return { success: true, meta: { changes: 1 } }; }
    };
    return {
      bind(...args) { run._args = args; return run; },
      first: run.first,
      all: run.all,
      run: run.run
    };
  }
};

/* ── 伪造 KV（支持 json / arrayBuffer / httpMetadata / list）───── */

const mediaStore = new Map();
const MEDIA = {
  async put(k, v, opts) {
    mediaStore.set(k, { value: v, metadata: (opts && opts.httpMetadata) || null });
  },
  async get(k, type) {
    const rec = mediaStore.get(k);
    if (!rec) return null;
    const v = rec.value;
    if (type === "arrayBuffer") return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    if (type === "json") {
      try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return null; }
    }
    return v;
  },
  async delete(k) { mediaStore.delete(k); },
  async list(opts) {
    const prefix = (opts && opts.prefix) || "";
    return { keys: [...mediaStore.keys()].filter((n) => n.startsWith(prefix)).map((name) => ({ name })) };
  }
};

/* ── 伪造静态资源绑定：默认快照 ────────────────────────────────── */

const ASSETS = {
  async fetch(req) {
    const u = typeof req === "string" ? req : req.url;
    let pathname = u;
    try { pathname = new URL(u, "https://assets.internal").pathname; } catch (_) { pathname = u; }
    if (pathname === "/asmr/data/cms-defaults.json") {
      const body = fs.readFileSync(path.join(ROOT, "asmr/data/cms-defaults.json"), "utf8");
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 404 });
  }
};

const env = { DB, MEDIA, ASSETS };

/* ── 请求助手 ─────────────────────────────────────────────────── */

async function call(handler, method, path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (opts.adminToken) headers.set("X-Admin-Token", opts.adminToken);
  const url = new URL("https://asmr.local" + path);
  const res = await handler(
    new Request(url.toString(), { method, headers, body: opts.body }),
    env, {}, url
  );
  assert.ok(res, "路由应返回 Response，而不是 null");
  let data = null;
  const ct = res.headers.get("content-type") || "";
  if (ct.indexOf("application/json") === 0) {
    try { data = await res.json(); } catch { data = null; }
  }
  return { status: res.status, data, res };
}

const callCms = (method, path, opts) => call(handleAsmrCms, method, path, { adminToken: "admin-token", ...opts });
const callMedia = (method, path, opts) => call(handleAsmrMedia, method, path, opts);

function jsonBody(obj) {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(obj) };
}

const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x10, 0x20, 0x30]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

async function adminUpload(name) {
  const form = new FormData();
  form.append("file", new File([MP3_BYTES], name, { type: "audio/mpeg" }));
  const r = await callMedia("POST", "/api/asmr/admin/uploads", { adminToken: "admin-token", body: form });
  assert.equal(r.status, 201, "管理员上传应返回 201");
  return r.data.item;
}

/* ── 1. 公开配置：默认快照 + ETag / 304 ────────────────────────── */

const cfg0 = await callCms("GET", "/api/asmr/config");
assert.equal(cfg0.status, 200);
assert.equal(cfg0.data.ok, true);
assert.equal(cfg0.data.version, "defaults-1");
assert.equal(cfg0.data.updatedAt, 0);
assert.equal(cfg0.data.categories.length, 11);
assert.equal(cfg0.data.tools.length, 63);
assert.equal(cfg0.data.scenes.length, 12);
assert.ok(cfg0.data.content.siteTitle, "content 应含站点标题");
assert.ok(Array.isArray(cfg0.data.content.onboardingSteps));
assert.equal(cfg0.data.tools.every((t) => t.randomVariant === false), true, "默认所有工具 randomVariant 为 false");

const etag = cfg0.res.headers.get("etag");
assert.ok(etag && etag.indexOf("defaults-1") >= 0, "应下发 ETag");
assert.equal(cfg0.res.headers.get("cache-control"), "public, max-age=15, stale-while-revalidate=60");

const r304 = await callCms("GET", "/api/asmr/config", { headers: { "if-none-match": etag } });
assert.equal(r304.status, 304, "ETag 命中应返回 304");

/* ── 2. 管理员鉴权：无令牌一律 403 ────────────────────────────── */

const r403a = await callCms("GET", "/api/asmr/admin/cms", { adminToken: null });
assert.equal(r403a.status, 403, "无令牌读后台配置应 403");
assert.match(r403a.data.error, /管理员/);

const r403b = await callCms("POST", "/api/asmr/admin/cms/categories", { adminToken: null, ...jsonBody({ name: "x" }) });
assert.equal(r403b.status, 403, "无令牌新建分类应 403");

/* ── 3. 分类 CRUD 与删除保护 ──────────────────────────────────── */

const rCatNew = await callCms("POST", "/api/asmr/admin/cms/categories", jsonBody({
  name: "测试分类", icon: "🧪", nsfw: false
}));
assert.equal(rCatNew.status, 200, "新建分类应成功");
const customCat = rCatNew.data.item;
assert.ok(/^cat-/.test(customCat.id), "无 id 自动生成 cat-<hex>");
assert.equal(customCat.builtin, false);
assert.equal(rCatNew.data.categories.length, 12);

const rCatPatch = await callCms("PATCH", `/api/asmr/admin/cms/categories/${customCat.id}`, jsonBody({
  name: "改名分类", nsfw: true, icon: "🧫"
}));
assert.equal(rCatPatch.status, 200);
const patchedCat = rCatPatch.data.categories.find((c) => c.id === customCat.id);
assert.equal(patchedCat.name, "改名分类");
assert.equal(patchedCat.nsfw, true);

// 非空分类删除 → 400（先建一个挂到该分类的工具）
const up1 = await adminUpload("分类占用.mp3");
const rToolCat = await callCms("POST", "/api/asmr/admin/cms/tools", jsonBody({
  name: "占用工具", icon: "🎵", category: customCat.id,
  variants: [{ uploadId: up1.id, name: "标准" }]
}));
assert.equal(rToolCat.status, 200, "挂到新分类的工具应创建成功");

const rDelInUse = await callCms("DELETE", `/api/asmr/admin/cms/categories/${customCat.id}`);
assert.equal(rDelInUse.status, 400, "非空分类应拒绝删除");
assert.match(rDelInUse.data.error, /请先移走或删除工具/);

// 工具删除后分类可删
const rToolDel = await callCms("DELETE", `/api/asmr/admin/cms/tools/${rToolCat.data.item.id}`);
assert.equal(rToolDel.status, 200);
const rDelEmpty = await callCms("DELETE", `/api/asmr/admin/cms/categories/${customCat.id}`);
assert.equal(rDelEmpty.status, 200, "空分类应可删除");

// 内置分类 reset；自定义分类 reset → 400
const builtinCat = cfg0.data.categories[0];
const rCatReset = await callCms("POST", `/api/asmr/admin/cms/categories/${builtinCat.id}/reset`);
assert.equal(rCatReset.status, 200, "内置分类恢复默认应成功");
const rCatResetCustom = await callCms("POST", `/api/asmr/admin/cms/categories/${customCat.id}/reset`);
assert.equal(rCatResetCustom.status, 400, "自定义分类无默认配置");

// 整表保存：顺序 / 改名 / 隐藏
const rCatPut = await callCms("PUT", "/api/asmr/admin/cms/categories", jsonBody({
  categories: cfg0.data.categories.map((c, i) => ({
    id: c.id, name: c.name + (i === 0 ? "·改" : ""), icon: c.icon,
    hidden: c.id === "nsfw", nsfw: c.nsfw
  }))
}));
assert.equal(rCatPut.status, 200);
assert.equal(rCatPut.data.categories.length, 11);
assert.equal(rCatPut.data.categories[0].name, builtinCat.name + "·改");
assert.equal(rCatPut.data.categories.find((c) => c.id === "nsfw").hidden, true);

// 重复 id → 400
const rCatDup = await callCms("PUT", "/api/asmr/admin/cms/categories", jsonBody({
  categories: [{ id: "weather", name: "A" }, { id: "weather", name: "B" }]
}));
assert.equal(rCatDup.status, 400, "分类 id 重复应拒绝");

/* ── 4. 工具：新建 / 改 / 隐藏 / 删除 / 排序 / 恢复默认 ────────── */

const up2 = await adminUpload("自定义音效.mp3");
const rToolNew = await callCms("POST", "/api/asmr/admin/cms/tools", jsonBody({
  name: "自定义音效", icon: "🎧", category: "pleasure", desc: "测试自定义工具",
  defaultVolume: 0.7, defaultSpeed: 1.2,
  variants: [{ uploadId: up2.id, name: "主音色", gain: 0.9, loop: true }]
}));
assert.equal(rToolNew.status, 200, "新建自定义工具应成功");
const customTool = rToolNew.data.item;
assert.equal(customTool.builtin, false);
assert.equal(customTool.source, "custom");
assert.equal(customTool.kind, "sample");
assert.equal(customTool.variants.length, 1);
assert.equal(customTool.variants[0].src, `/api/asmr/uploads/${up2.id}/file`);
assert.equal(customTool.variants[0].uploadId, up2.id);
assert.equal(customTool.variants[0].gain, 0.9);
assert.equal(rToolNew.data.tools.length, 64);
assert.equal(customTool.order, 63, "新建自定义工具应追加到末尾（order = max + 1）");

// 引用不存在的上传 → 400
const rToolBadUpload = await callCms("POST", "/api/asmr/admin/cms/tools", jsonBody({
  name: "坏工具", category: "pleasure", variants: [{ uploadId: "a000000000000" }]
}));
assert.equal(rToolBadUpload.status, 400, "上传记录不存在应拒绝");

// PATCH：隐藏 / 默认音量 / 改名；合成类传 variants → 400
const rToolPatch = await callCms("PATCH", `/api/asmr/admin/cms/tools/${customTool.id}`, jsonBody({
  hidden: true, defaultVolume: 0.5, name: "改名音效"
}));
assert.equal(rToolPatch.status, 200);
const patchedTool = rToolPatch.data.tools.find((t) => t.id === customTool.id);
assert.equal(patchedTool.hidden, true);
assert.equal(patchedTool.name, "改名音效");
assert.equal(patchedTool.defaultVolume, 0.5);

const synthTool = cfg0.data.tools.find((t) => t.kind === "synth");
const rSynthVariants = await callCms("PATCH", `/api/asmr/admin/cms/tools/${synthTool.id}`, jsonBody({
  variants: [{ src: "/asmr/audio/x.mp3" }]
}));
assert.equal(rSynthVariants.status, 400, "合成类不允许改 variants");

// 随机变体：默认关闭，素材类 PATCH 可开启并回读；合成类强制关闭
assert.equal(customTool.randomVariant, false, "新建素材工具默认不开启随机变体");
const rRandomOn = await callCms("PATCH", `/api/asmr/admin/cms/tools/${customTool.id}`, jsonBody({ randomVariant: true }));
assert.equal(rRandomOn.status, 200);
assert.equal(rRandomOn.data.tools.find((t) => t.id === customTool.id).randomVariant, true, "PATCH randomVariant 应保存");
const rRandomCfg = await callCms("GET", "/api/asmr/config");
assert.equal(rRandomCfg.data.tools.find((t) => t.id === customTool.id).randomVariant, true, "公开配置应下发 randomVariant");
const rSynthRandom = await callCms("PATCH", `/api/asmr/admin/cms/tools/${synthTool.id}`, jsonBody({ randomVariant: true }));
assert.equal(rSynthRandom.status, 200);
assert.equal(rSynthRandom.data.tools.find((t) => t.id === synthTool.id).randomVariant, false, "合成类不得开启随机变体");

// 内置素材工具删除默认变体：落库快照为权威，重新 GET 不得把已删默认变体补回
const earDef = cfg0.data.tools.find((t) => t.id === "ear-pick");
assert.ok(earDef && earDef.variants.length >= 2, "ear-pick 默认应有多个变体");
const keptVariants = earDef.variants.slice(0, -1);
const rDropVar = await callCms("PATCH", "/api/asmr/admin/cms/tools/ear-pick", jsonBody({ variants: keptVariants }));
assert.equal(rDropVar.status, 200, "删除内置工具的一个默认变体应成功");
assert.deepEqual(rDropVar.data.tools.find((t) => t.id === "ear-pick").variants.map((v) => v.id), keptVariants.map((v) => v.id));
const rAdminAfterDrop = await callCms("GET", "/api/asmr/admin/cms");
assert.deepEqual(rAdminAfterDrop.data.tools.find((t) => t.id === "ear-pick").variants.map((v) => v.id), keptVariants.map((v) => v.id), "后台 GET 不应补回已删变体");
const rPubAfterDrop = await call(handleAsmrCms, "GET", "/api/asmr/config");
assert.deepEqual(rPubAfterDrop.data.tools.find((t) => t.id === "ear-pick").variants.map((v) => v.id), keptVariants.map((v) => v.id), "前台配置不应补回已删变体");
// 恢复默认后应回到完整默认变体
const rEarReset = await callCms("POST", "/api/asmr/admin/cms/tools/ear-pick/reset");
assert.equal(rEarReset.status, 200);
assert.deepEqual(rEarReset.data.tools.find((t) => t.id === "ear-pick").variants.map((v) => v.id), earDef.variants.map((v) => v.id));

// 排序：按 order 列表重排
const allToolIds = rToolPatch.data.tools.map((t) => t.id);
const reversed = [...allToolIds].reverse();
const rReorder = await callCms("POST", "/api/asmr/admin/cms/tools/reorder", jsonBody({ order: reversed }));
assert.equal(rReorder.status, 200);
const reordered = rReorder.data.tools;
assert.deepEqual(reordered.map((t) => t.id), reversed);
reordered.forEach((t, i) => assert.equal(t.order, i));

// 内置工具删除 → 400；自定义删除 → 200
const rBuiltinDel = await callCms("DELETE", `/api/asmr/admin/cms/tools/${synthTool.id}`);
assert.equal(rBuiltinDel.status, 400, "内置工具应使用隐藏");
assert.match(rBuiltinDel.data.error, /内置工具请使用隐藏/);

const rCustomDel = await callCms("DELETE", `/api/asmr/admin/cms/tools/${customTool.id}`);
assert.equal(rCustomDel.status, 200, "自定义工具应可删除");
assert.equal(rCustomDel.data.tools.length, 63);

// 内置工具恢复默认
const rToolReset = await callCms("POST", `/api/asmr/admin/cms/tools/${synthTool.id}/reset`);
assert.equal(rToolReset.status, 200, "内置工具恢复默认应成功");
const rToolResetCustom = await callCms("POST", `/api/asmr/admin/cms/tools/${customTool.id}/reset`);
assert.equal(rToolResetCustom.status, 400, "自定义工具无默认配置");

/* ── 5. 场景：上传 / 替换 / 删除 / 恢复默认 ─────────────────────── */

const rSceneNew = await callCms("POST", "/api/asmr/admin/cms/scenes", {
  body: (() => {
    const form = new FormData();
    form.append("name", "自定义雪夜");
    form.append("period", "night");
    form.append("weather", "snow");
    form.append("file", new File([WEBP_BYTES], "scene.webp", { type: "image/webp" }));
    return form;
  })()
});
assert.equal(rSceneNew.status, 200, "新建自定义场景应成功");
const customScene = rSceneNew.data.scene;
assert.ok(/^scene-/.test(customScene.id));
assert.equal(customScene.builtin, false);
assert.equal(customScene.order, 12, "新建自定义场景应追加到末尾（order = max + 1）");
assert.ok(customScene.image.indexOf(`/api/asmr/scenes/${customScene.id}/image?v=`) === 0);

const rSceneImg = await callCms("GET", `/api/asmr/scenes/${customScene.id}/image`);
assert.equal(rSceneImg.status, 200, "自定义场景底图应可读");
assert.equal(rSceneImg.res.headers.get("cache-control"), "public, max-age=31536000, immutable");
const imgBytes = await rSceneImg.res.arrayBuffer();
assert.equal(imgBytes.byteLength, WEBP_BYTES.length);

// 替换底图
const WEBP2 = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const rSceneImgReplace = await callCms("POST", `/api/asmr/admin/cms/scenes/${customScene.id}/image`, {
  body: (() => {
    const form = new FormData();
    form.append("file", new File([WEBP2], "scene2.webp", { type: "image/webp" }));
    return form;
  })()
});
assert.equal(rSceneImgReplace.status, 200, "替换场景底图应成功");
const replacedScene = rSceneImgReplace.data.scenes.find((s) => s.id === customScene.id);
assert.ok(replacedScene.image.indexOf("?v=") >= 0);
const rSceneImg2 = await callCms("GET", `/api/asmr/scenes/${customScene.id}/image`);
assert.equal((await rSceneImg2.res.arrayBuffer()).byteLength, WEBP2.length);

// 非法图片格式 → 400
const rSceneBad = await callCms("POST", "/api/asmr/admin/cms/scenes", {
  body: (() => {
    const form = new FormData();
    form.append("name", "坏场景");
    form.append("period", "day");
    form.append("weather", "sunny");
    form.append("file", new File([MP3_BYTES], "x.mp3", { type: "audio/mpeg" }));
    return form;
  })()
});
assert.equal(rSceneBad.status, 400, "非图片格式应拒绝");

// 内置场景删除 → 400；自定义删除 → 200（同时清 KV 底图）
const builtinScene = cfg0.data.scenes[0];
const rBuiltinSceneDel = await callCms("DELETE", `/api/asmr/admin/cms/scenes/${builtinScene.id}`);
assert.equal(rBuiltinSceneDel.status, 400, "内置场景应使用隐藏");

const rSceneDel = await callCms("DELETE", `/api/asmr/admin/cms/scenes/${customScene.id}`);
assert.equal(rSceneDel.status, 200, "自定义场景应可删除");
const sceneFileGone = await MEDIA.get("asmr/scene-file/" + customScene.id, "arrayBuffer");
assert.equal(sceneFileGone, null, "KV 底图应已删除");

// 内置场景替换后恢复默认：删 KV 覆盖图并还原默认 image
const rSceneImgOver = await callCms("POST", `/api/asmr/admin/cms/scenes/${builtinScene.id}/image`, {
  body: (() => {
    const form = new FormData();
    form.append("file", new File([WEBP2], "over.webp", { type: "image/webp" }));
    return form;
  })()
});
assert.equal(rSceneImgOver.status, 200);
assert.ok(mediaStore.has("asmr/scene-file/" + builtinScene.id), "覆盖图应写入 KV");

const rSceneReset = await callCms("POST", `/api/asmr/admin/cms/scenes/${builtinScene.id}/reset`);
assert.equal(rSceneReset.status, 200, "内置场景恢复默认应成功");
assert.ok(!mediaStore.has("asmr/scene-file/" + builtinScene.id), "恢复默认应删除覆盖图");
const resetScene = rSceneReset.data.scenes.find((s) => s.id === builtinScene.id);
assert.equal(resetScene.image, builtinScene.image, "image 应还原为默认静态路径");

const rSceneResetCustom = await callCms("POST", `/api/asmr/admin/cms/scenes/${customScene.id}/reset`);
assert.equal(rSceneResetCustom.status, 400, "自定义场景无默认配置");

// 场景元数据整表保存 + 排序
const rScenePut = await callCms("PUT", "/api/asmr/admin/cms/scenes", jsonBody({
  scenes: cfg0.data.scenes.map((s, i) => ({
    id: s.id, name: s.name, period: s.period, weather: s.weather, hidden: false, order: i
  }))
}));
assert.equal(rScenePut.status, 200);
assert.equal(rScenePut.data.scenes.length, 12);

const rSceneReorder = await callCms("POST", "/api/asmr/admin/cms/scenes/reorder", jsonBody({
  order: [...cfg0.data.scenes].reverse().map((s) => s.id)
}));
assert.equal(rSceneReorder.status, 200);

/* ── 6. 页面文案：保存 / 校验 / 重置 ───────────────────────────── */

const rContentPut = await callCms("PUT", "/api/asmr/admin/cms/content", jsonBody({
  content: { siteTitle: "测试标题", ageText: "测试 18+ 文案" }
}));
assert.equal(rContentPut.status, 200);
assert.equal(rContentPut.data.content.siteTitle, "测试标题");
assert.equal(rContentPut.data.content.ageText, "测试 18+ 文案");
assert.ok(rContentPut.data.content.brandTitle, "未改字段保留默认");

const rContentUnknown = await callCms("PUT", "/api/asmr/admin/cms/content", jsonBody({
  content: { notAKey: "x" }
}));
assert.equal(rContentUnknown.status, 400, "未知文案字段应拒绝");

const rContentSteps = await callCms("PUT", "/api/asmr/admin/cms/content", jsonBody({
  content: { onboardingSteps: [] }
}));
assert.equal(rContentSteps.status, 400, "引导步骤为空应拒绝");

const rContentReset = await callCms("POST", "/api/asmr/admin/cms/content/reset");
assert.equal(rContentReset.status, 200);
assert.equal(rContentReset.data.content.siteTitle, cfg0.data.content.siteTitle);

/* ── 7. 整块 reset（section / all）─────────────────────────────── */

// 先制造自定义工具与自定义场景
const up3 = await adminUpload("reset 前.mp3");
const rCustTool = await callCms("POST", "/api/asmr/admin/cms/tools", jsonBody({
  name: "待重置工具", category: "pleasure",
  variants: [{ uploadId: up3.id, name: "标准" }]
}));
assert.equal(rCustTool.status, 200);
const rCustScene = await callCms("POST", "/api/asmr/admin/cms/scenes", {
  body: (() => {
    const form = new FormData();
    form.append("name", "待重置场景");
    form.append("period", "day");
    form.append("weather", "rain");
    form.append("file", new File([WEBP_BYTES], "s.webp", { type: "image/webp" }));
    return form;
  })()
});
assert.equal(rCustScene.status, 200);

const rResetTools = await callCms("POST", "/api/asmr/admin/cms/reset", jsonBody({ section: "tools" }));
assert.equal(rResetTools.status, 200);
assert.equal(rResetTools.data.tools.length, 63, "tools 整块回默认");
assert.equal(rResetTools.data.scenes.length, 13, "scenes 不受 tools 重置影响");

const rResetScenes = await callCms("POST", "/api/asmr/admin/cms/reset", jsonBody({ section: "scenes" }));
assert.equal(rResetScenes.status, 200);
assert.equal(rResetScenes.data.scenes.length, 12, "scenes 整块回默认");
const orphanSceneFile = await MEDIA.get("asmr/scene-file/" + rCustScene.data.scene.id, "arrayBuffer");
assert.equal(orphanSceneFile, null, "非默认场景底图应被清理");

const rResetAll = await callCms("POST", "/api/asmr/admin/cms/reset", jsonBody({ section: "all" }));
assert.equal(rResetAll.status, 200);
assert.equal(rResetAll.data.tools.length, 63);
assert.equal(rResetAll.data.categories.length, 11);
assert.equal(rResetAll.data.scenes.length, 12);
const configGone = await MEDIA.get("asmr/cms/config", "json");
assert.equal(configGone, null, "all 重置应删除配置快照");

const rResetBad = await callCms("POST", "/api/asmr/admin/cms/reset", jsonBody({ section: "nope" }));
assert.equal(rResetBad.status, 400, "非法 section 应拒绝");

/* ── 8. 上传引用关系：未引用 403，被配置变体引用后公开可读 ────── */

const up4 = await adminUpload("待引用.mp3");
const rUnlinked = await callMedia("GET", `/api/asmr/uploads/${up4.id}/file`);
assert.equal(rUnlinked.status, 403, "未被配置引用的上传非管理员不可读");

const rLink = await callCms("POST", "/api/asmr/admin/cms/tools", jsonBody({
  name: "引用工具", category: "pleasure",
  variants: [{ uploadId: up4.id, name: "标准" }]
}));
assert.equal(rLink.status, 200);

const rLinked = await callMedia("GET", `/api/asmr/uploads/${up4.id}/file`);
assert.equal(rLinked.status, 200, "被配置变体引用后非管理员可读");
assert.equal(rLinked.res.headers.get("content-type"), "audio/mpeg");

// 后台管理员始终可读
const rLinkedAdmin = await callMedia("GET", `/api/asmr/uploads/${up4.id}/file`, { adminToken: "admin-token" });
assert.equal(rLinkedAdmin.status, 200);

console.log("asmr-cms.test.mjs: 全部通过");
