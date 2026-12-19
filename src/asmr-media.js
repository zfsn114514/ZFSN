/* ══════════════════════════════════════════════════════════════
 *  ZF ASMR —— 音频上传与管理员归类（工单 #6）
 *
 *  存储：Cloudflare KV（env.MEDIA），不依赖本机常开服务。
 *    · 文件字节：  asmr/file/<id>
 *    · 元数据：    asmr/meta/<id>（JSON）
 *    · 全局索引：  asmr/index（JSON 数组，存 id）
 *    · 用户索引：  asmr/user/<userId>（JSON 数组，存 id）
 *
 *  鉴权复用 adminContext（X-Admin-Token 或语音管理员 Cookie）；
 *  普通用户上传 / 列表 / 删除一律 403，仅管理员可操作。
 *
 *  路由约定：本模块只处理下列路径；其它 /api/asmr/* 一律返回 null，
 *  交回 #7 的 handleAsmrAPI（/api/asmr/me、/api/asmr/rooms*）。
 *    GET    /api/asmr/library                  公开库（非管理员返回空列表）
 *    GET    /api/asmr/uploads                  上传列表（仅管理员）
 *    POST   /api/asmr/uploads                  一律 403（仅管理员可后台上传）
 *    GET    /api/asmr/uploads/<id>/file        音频字节（管理员 / 被配置变体引用）
 *    DELETE /api/asmr/uploads/<id>            删除（仅管理员）
 *    GET    /api/asmr/admin/uploads            全部上传（管理员）
 *    POST   /api/asmr/admin/uploads            管理员直接上传音频（管理员）
 *    POST   /api/asmr/admin/uploads/batch     批量归类 / 循环 / 增益（管理员）
 *    PATCH  /api/asmr/admin/uploads/<id>       归类 / 映射工具 / 公开状态 / 循环 / 增益（管理员）
 *    DELETE /api/asmr/admin/uploads/<id>        删除（管理员，清文件与索引）
 *    GET    /api/asmr/admin/uploads/<id>/audio 管理员试听字节流
 * ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import { adminContext } from "./voice-auth.js";
import { readConfig } from "./asmr-cms.js";

/* ── 常量 ────────────────────────────────────────────────────── */

/** 单文件大小上限（10MB）。导出便于单测用较小 body 验证超限分支。 */
export const ASMR_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** 扩展名 → MIME（白名单）。 */
const MIME_BY_EXT = {
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/m4a"
};

/** MIME → 扩展名（兼容部分浏览器给的别名）。 */
const EXT_BY_MIME = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/ogg": "ogg",
  "application/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mp4": "m4a"
};

/**
 * 允许落到工具库的分类：取当前 CMS 配置的分类 id，兜底旧 mine / whisper。
 * 普通用户上传已被后端禁用，分类校验仅作用于管理员归类接口。
 */
async function categoryWhitelist(env) {
  const set = new Set(["mine", "whisper"]);
  try {
    const cfg = await readConfig(env);
    for (const c of cfg.categories) set.add(c.id);
  } catch (_) { /* 配置读取失败时仅保留兜底分类 */ }
  return set;
}

/** 响度归一化增益（线性）允许区间，默认 1（不增减）。 */
const GAIN_MIN = 0.25;
const GAIN_MAX = 4;

const META_PREFIX = "asmr/meta/";
const FILE_PREFIX = "asmr/file/";
const INDEX_KEY = "asmr/index";
const USER_INDEX_PREFIX = "asmr/user/";

/* ── 内部工具 ────────────────────────────────────────────────── */

/** 解析扩展名 + MIME 是否在白名单内；不一致返回 null。 */
function resolveType(extRaw, mimeRaw) {
  const ext = String(extRaw || "").toLowerCase().replace(/^\./, "");
  if (!MIME_BY_EXT[ext]) return null;
  let mime = String(mimeRaw || "").toLowerCase().split(";")[0].trim();
  if (!EXT_BY_MIME[mime]) mime = MIME_BY_EXT[ext];
  if (EXT_BY_MIME[mime] !== ext) return null;
  return { ext, mime };
}

function safeName(raw, fallback) {
  const v = L.clean(raw, 120);
  return v || fallback || "audio";
}

async function readJsonArray(env, key) {
  try {
    const v = await env.MEDIA.get(key, "json");
    return Array.isArray(v) ? v : [];
  } catch (_) {
    return [];
  }
}

async function readMeta(env, id) {
  if (!/^[a-z0-9_-]{6,64}$/i.test(String(id || ""))) return null;
  try {
    const m = await env.MEDIA.get(META_PREFIX + id, "json");
    return m && m.id ? m : null;
  } catch (_) {
    return null;
  }
}

/** 同步全局索引与用户索引。 */
async function syncIndexes(env, meta) {
  const all = await readJsonArray(env, INDEX_KEY);
  if (all.indexOf(meta.id) < 0) {
    all.push(meta.id);
    await env.MEDIA.put(INDEX_KEY, JSON.stringify(all));
  }
  const uKey = USER_INDEX_PREFIX + meta.userId;
  const mine = await readJsonArray(env, uKey);
  if (mine.indexOf(meta.id) < 0) {
    mine.push(meta.id);
    await env.MEDIA.put(uKey, JSON.stringify(mine));
  }
}

/** 删除文件、元数据与两处索引（幂等）。 */
async function purgeRecord(env, meta) {
  try { await env.MEDIA.delete(FILE_PREFIX + meta.id); } catch (_) {}
  try { await env.MEDIA.delete(META_PREFIX + meta.id); } catch (_) {}
  const all = (await readJsonArray(env, INDEX_KEY)).filter((x) => x !== meta.id);
  await env.MEDIA.put(INDEX_KEY, JSON.stringify(all));
  const uKey = USER_INDEX_PREFIX + meta.userId;
  const mine = (await readJsonArray(env, uKey)).filter((x) => x !== meta.id);
  await env.MEDIA.put(uKey, JSON.stringify(mine));
}

/** 公开库视图（不泄露 userId 之外的内部字段）。 */
function publicView(meta) {
  return {
    id: meta.id,
    name: meta.name,
    category: meta.category || "mine",
    toolId: meta.toolId || null,
    toolName: meta.toolName || null,
    variantName: meta.variantName || null,
    fileUrl: "/api/asmr/uploads/" + meta.id + "/file",
    mime: meta.mime || "",
    size: Number(meta.size) || 0,
    authorName: meta.userName || "",
    loopStart: meta.loopStart == null ? null : Number(meta.loopStart),
    loopEnd: meta.loopEnd == null ? null : Number(meta.loopEnd),
    gain: Number(meta.gain) || 1,
    duration: Number(meta.duration) || null
  };
}

/** 我的上传视图（含归属，仅供本人读取）。 */
function ownerView(meta) {
  return Object.assign({}, publicView(meta), {
    userId: meta.userId,
    published: !!meta.published,
    createdAt: Number(meta.createdAt) || 0
  });
}

/* ── 元数据校验与批量打补丁 ────────────────────────────────────── */

/** 解析循环区间；null / "" 表示整段循环。返回 { value } 或 { invalid, reason }。 */
function parseLoopPoint(v) {
  if (v === null || v === undefined || v === "") return { value: null };
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return { invalid: true, reason: "循环点必须是非负数字" };
  return { value: n };
}

/** 校验并写入 loopStart / loopEnd（秒）。返回 { error, status } 或 null。 */
function applyLoopRange(meta, body) {
  let start = meta.loopStart == null ? null : Number(meta.loopStart);
  let end = meta.loopEnd == null ? null : Number(meta.loopEnd);
  if (body.loopStart !== undefined) {
    const r = parseLoopPoint(body.loopStart);
    if (r.invalid) return { error: r.reason, status: 400 };
    start = r.value;
  }
  if (body.loopEnd !== undefined) {
    const r = parseLoopPoint(body.loopEnd);
    if (r.invalid) return { error: r.reason, status: 400 };
    end = r.value;
  }
  if (start === null && end === null) {
    meta.loopStart = null;
    meta.loopEnd = null;
    return null;
  }
  if (start === null || end === null) return { error: "循环起点与终点必须同时填写", status: 400 };
  if (!(start < end)) return { error: "循环起点必须小于终点", status: 400 };
  meta.loopStart = start;
  meta.loopEnd = end;
  return null;
}

/** 校验并写入 gain（线性增益）。返回 { error, status } 或 null。 */
function applyGain(meta, body) {
  if (body.gain === undefined) return null;
  if (body.gain === null || body.gain === "") {
    meta.gain = 1;
    return null;
  }
  const n = Number(body.gain);
  if (!Number.isFinite(n)) return { error: "增益必须是数字", status: 400 };
  if (n < GAIN_MIN || n > GAIN_MAX) return { error: "增益需在 " + GAIN_MIN + " ~ " + GAIN_MAX + " 之间", status: 400 };
  meta.gain = n;
  return null;
}

/**
 * 把管理端补丁写入元数据（单条 PATCH 与批量接口共用）。
 * 校验失败返回 { error, status }；通过返回 null 并原地修改 meta。
 */
async function applyAdminPatch(env, meta, body) {
  if (body.category !== undefined) {
    const cat = String(body.category || "").trim();
    const wl = await categoryWhitelist(env);
    if (!wl.has(cat)) return { error: "分类不合法", status: 400 };
    meta.category = cat;
  }
  if (body.toolId !== undefined) {
    meta.toolId = body.toolId ? L.clean(body.toolId, 64) : null;
  }
  if (body.toolName !== undefined) {
    meta.toolName = body.toolName ? L.clean(body.toolName, 60) : null;
  }
  if (body.variantName !== undefined) {
    meta.variantName = body.variantName ? L.clean(body.variantName, 40) : null;
  }
  if (body.published !== undefined) {
    meta.published = body.published === true || body.published === "true";
  }
  const loopErr = applyLoopRange(meta, body);
  if (loopErr) return loopErr;
  const gainErr = applyGain(meta, body);
  if (gainErr) return gainErr;
  if (body.duration !== undefined) {
    const d = Number(body.duration);
    meta.duration = Number.isFinite(d) && d > 0 ? d : null;
  }
  return null;
}

/* ── 上传解析 ────────────────────────────────────────────────── */

/**
 * 读取上传请求体。支持两种形式：
 *  1. multipart/form-data：字段 `file`；
 *  2. 原始字节：文件名取查询参数 `?name=`、Content-Disposition 或 X-Filename 头。
 * 返回 { bytes, name, mime, ext }；校验失败返回 { error, status }。
 */
async function parseUpload(request, url) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > ASMR_UPLOAD_MAX_BYTES + 64 * 1024) {
    return { error: "单个音频不能超过 10 MB", status: 413 };
  }

  const ct = String(request.headers.get("content-type") || "").toLowerCase();
  let bytes = null;
  let fileName = "";
  let mimeFromReq = "";
  const fields = {};

  if (ct.indexOf("multipart/form-data") === 0) {
    let form = null;
    try { form = await request.formData(); } catch (_) {
      return { error: "上传内容不是有效的表单", status: 400 };
    }
    for (const [k, v] of form.entries()) {
      if (typeof v === "string") fields[k] = v;
    }
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") {
      return { error: "没有选择文件", status: 400 };
    }
    fileName = String(file.name || "");
    mimeFromReq = String(file.type || "");
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (_) {
      return { error: "读取上传文件失败", status: 400 };
    }
  } else {
    try {
      bytes = new Uint8Array(await request.arrayBuffer());
    } catch (_) {
      return { error: "读取上传文件失败", status: 400 };
    }
    fileName = String(
      url.searchParams.get("name") ||
      request.headers.get("x-filename") ||
      contentDispositionName(request.headers.get("content-disposition")) ||
      ""
    );
    mimeFromReq = ct;
  }

  if (!bytes || !bytes.length) return { error: "文件内容为空", status: 400 };
  if (bytes.length > ASMR_UPLOAD_MAX_BYTES) return { error: "单个音频不能超过 10 MB", status: 413 };

  const extGuess = fileName.indexOf(".") >= 0 ? fileName.split(".").pop() : "";
  const type = resolveType(extGuess, mimeFromReq);
  if (!type) return { error: "不支持的音频格式，仅支持 mp3 / ogg / wav / m4a", status: 400 };

  const base = fileName.replace(/\.[^.]+$/, "").trim() || "audio";
  const name = safeName(base, "audio") + "." + type.ext;
  return { bytes, name, mime: type.mime, ext: type.ext, fields };
}

function contentDispositionName(header) {
  if (!header) return "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) return decodeURIComponent(star[1]);
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : "";
}

/* ── 音频字节响应 ─────────────────────────────────────────────── */

function audioResponse(meta, bytes) {
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": meta.mime || "application/octet-stream",
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline; filename=\"" + encodeURIComponent(meta.name || "audio") + "\""
    }
  });
}

/**
 * 文件访问控制：管理员，或该上传被当前公开配置的工具变体引用。
 * 不再对普通用户 / 旧 published / 归属本人开放。
 */
async function canRead(env, request, meta, ac) {
  if (ac) return true; // 管理员
  return isUploadReferenced(env, meta.id);
}

/** 上传 id 是否被当前公开配置 tools[].variants[].src 引用。 */
async function isUploadReferenced(env, id) {
  try {
    const cfg = await readConfig(env);
    const needle = "/api/asmr/uploads/" + id + "/file";
    for (const t of cfg.tools) {
      for (const v of (t.variants || [])) {
        if (v.src === needle) return true;
      }
    }
  } catch (_) { /* 配置读取失败时按未引用处理 */ }
  return false;
}

/* ══ HTTP 分发 ══════════════════════════════════════════════════ */

export async function handleAsmrMedia(request, env, ctx, url) {
  const p = url.pathname;
  if (p.indexOf("/api/asmr/") !== 0) return null;
  const method = request.method.toUpperCase();

  /* GET /api/asmr/library —— 公开库：非管理员不暴露任何上传 */
  if (p === "/api/asmr/library" && method === "GET") {
    const ac = await adminContext(env, request);
    if (!ac) return L.json({ ok: true, items: [] });
    const all = await readJsonArray(env, INDEX_KEY);
    const views = [];
    for (const id of all) {
      const meta = await readMeta(env, id);
      if (meta && meta.published) views.push(publicView(meta));
    }
    return L.json({ ok: true, items: views });
  }

  /* GET /api/asmr/uploads —— 上传列表：仅管理员 */
  if (p === "/api/asmr/uploads" && method === "GET") {
    const ac = await adminContext(env, request);
    if (!ac) return L.fail("仅管理员可访问上传列表", 403);
    const all = await readJsonArray(env, INDEX_KEY);
    const items = [];
    for (const id of all) {
      const meta = await readMeta(env, id);
      if (meta) items.push(ownerView(meta));
    }
    items.sort((a, b) => b.createdAt - a.createdAt);
    return L.json({ ok: true, items });
  }

  /* POST /api/asmr/uploads —— 普通用户上传一律 403（上传仅走管理员后台） */
  if (p === "/api/asmr/uploads" && method === "POST") {
    return L.fail("仅管理员可上传 ASMR 音频", 403);
  }

  /* GET /api/asmr/uploads/<id>/file —— 音频字节 */
  const fileMatch = /^\/api\/asmr\/uploads\/([^/]+)\/file$/.exec(p);
  if (fileMatch && method === "GET") {
    const meta = await readMeta(env, fileMatch[1]);
    if (!meta) return L.fail("音频不存在或已被删除", 404);
    const ac = await adminContext(env, request);
    if (!(await canRead(env, request, meta, ac))) return L.fail("没有该音频的访问权限", 403);
    let bytes = null;
    try { bytes = await env.MEDIA.get(FILE_PREFIX + meta.id, "arrayBuffer"); } catch (_) {}
    if (!bytes || !bytes.byteLength) return L.fail("音频文件缺失，请联系管理员", 404);
    return audioResponse(meta, bytes);
  }

  /* DELETE /api/asmr/uploads/<id> —— 仅管理员删除 */
  const delMatch = /^\/api\/asmr\/uploads\/([^/]+)$/.exec(p);
  if (delMatch && method === "DELETE") {
    const ac = await adminContext(env, request);
    if (!ac) return L.fail("仅管理员可删除上传音频", 403);
    const meta = await readMeta(env, delMatch[1]);
    if (!meta) return L.fail("音频不存在或已被删除", 404);
    await purgeRecord(env, meta);
    return L.json({ ok: true });
  }

  /* ── 以下为管理接口 ─────────────────────────────────────────── */

  /* GET /api/asmr/admin/uploads —— 全部上传 */
  if (p === "/api/asmr/admin/uploads" && method === "GET") {
    const ac = await adminContext(env, request);
    if (!ac) return L.fail("需要管理员权限", 403);
    const all = await readJsonArray(env, INDEX_KEY);
    const items = [];
    for (const id of all) {
      const meta = await readMeta(env, id);
      if (meta) items.push(ownerView(meta));
    }
    items.sort((a, b) => b.createdAt - a.createdAt);
    return L.json({ ok: true, items });
  }

  /* POST /api/asmr/admin/uploads —— 管理员直接上传音频 */
  if (p === "/api/asmr/admin/uploads" && method === "POST") {
    const ac = await adminContext(env, request);
    if (!ac) return L.fail("需要管理员权限", 403);

    const parsed = await parseUpload(request, url);
    if (parsed.error) return L.fail(parsed.error, parsed.status);

    const id = "a" + L.randomHex(12);
    const meta = {
      id,
      userId: "admin",
      userName: "管理员",
      name: parsed.name,
      mime: parsed.mime,
      size: parsed.bytes.length,
      category: "mine",
      toolId: null,
      toolName: null,
      variantName: null,
      published: false,
      loopStart: null,
      loopEnd: null,
      gain: 1,
      createdAt: Date.now()
    };
    // 可选表单字段：category / toolId / toolName / variantName / published
    const f = parsed.fields || {};
    await applyAdminPatch(env, meta, {
      category: f.category,
      toolId: f.toolId,
      toolName: f.toolName,
      variantName: f.variantName,
      published: f.published
    });

    try {
      await env.MEDIA.put(FILE_PREFIX + id, parsed.bytes, { httpMetadata: { contentType: parsed.mime } });
      await env.MEDIA.put(META_PREFIX + id, JSON.stringify(meta));
      await syncIndexes(env, meta);
    } catch (e) {
      console.error("[asmr-media] 写入失败: %s", e && e.message);
      return L.fail("音频保存失败，请稍后重试", 500);
    }
    return L.json({ ok: true, item: ownerView(meta) }, 201);
  }

  /* POST /api/asmr/admin/uploads/batch —— 批量归类 / 循环 / 增益 */
  if (p === "/api/asmr/admin/uploads/batch" && method === "POST") {
    const ac = await adminContext(env, request);
    if (!ac) return L.fail("需要管理员权限", 403);

    let body = null;
    try { body = await L.readJSON(request, 64 * 1024); } catch (_) {
      return L.fail("请求内容无效", 400);
    }
    if (!body || !Array.isArray(body.ids)) return L.fail("ids 必须是数组", 400);
    const ids = body.ids.filter((x) => typeof x === "string" && /^[a-z0-9_-]{6,64}$/i.test(x));
    if (!ids.length) return L.fail("没有可更新的音频", 400);
    if (ids.length > 100) return L.fail("单次最多更新 100 条", 400);

    const patch = body.patch && typeof body.patch === "object" ? body.patch : {};
    const failed = [];
    let updated = 0;
    for (const id of ids) {
      const meta = await readMeta(env, id);
      if (!meta) { failed.push({ id, error: "音频不存在" }); continue; }
      const err = await applyAdminPatch(env, meta, patch);
      if (err) { failed.push({ id, error: err.error }); continue; }
      try {
        await env.MEDIA.put(META_PREFIX + id, JSON.stringify(meta));
        updated++;
      } catch (_) {
        failed.push({ id, error: "写入失败" });
      }
    }
    return L.json({ ok: true, updated, failed });
  }

  const adminMatch = /^\/api\/asmr\/admin\/uploads\/([^/]+)(?:\/audio)?$/.exec(p);
  if (adminMatch) {
    const ac = await adminContext(env, request);
    if (!ac) return L.fail("需要管理员权限", 403);
    const meta = await readMeta(env, adminMatch[1]);
    if (!meta) return L.fail("音频不存在或已被删除", 404);

    /* GET /api/asmr/admin/uploads/<id>/audio —— 管理员试听 */
    if (method === "GET") {
      let bytes = null;
      try { bytes = await env.MEDIA.get(FILE_PREFIX + meta.id, "arrayBuffer"); } catch (_) {}
      if (!bytes || !bytes.byteLength) return L.fail("音频文件缺失", 404);
      return audioResponse(meta, bytes);
    }

    /* PATCH /api/asmr/admin/uploads/<id> —— 归类 / 映射工具 / 公开状态 / 循环 / 增益 */
    if (method === "PATCH") {
      let body = null;
      try { body = await L.readJSON(request, 64 * 1024); } catch (_) {
        return L.fail("请求内容无效", 400);
      }
      if (!body) return L.fail("请求内容无效", 400);

      const err = await applyAdminPatch(env, meta, body);
      if (err) return L.fail(err.error, err.status);
      await env.MEDIA.put(META_PREFIX + meta.id, JSON.stringify(meta));
      return L.json({ ok: true, item: ownerView(meta) });
    }

    /* DELETE /api/asmr/admin/uploads/<id> —— 管理员删除（清文件与索引） */
    if (method === "DELETE") {
      await purgeRecord(env, meta);
      return L.json({ ok: true });
    }
  }

  /* 未命中：交回 #7 路由处理 /api/asmr/me、/api/asmr/rooms* */
  return null;
}
