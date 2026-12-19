/* ══════════════════════════════════════════════════════════════
   AI 后端配置：管理员在后台选择 LLM / VLM 模型与接口地址
   ───────────────────────────────────────────────────────────────
   数据存 D1 的 config 表（k = 'ai_api' 一行 JSON），只有管理员会话
   能写；本地 AI 网关用 AI_BRIDGE_SECRET 读同一条配置，浏览器永远
   拿不到明文 Key。

   路由：
     GET  /api/admin/ai-settings          管理员读取（Key 打码）
     POST /api/admin/ai-settings          管理员保存
     POST /api/admin/ai-settings/models   拉取可用模型列表 / 测试连通
     GET  /api/ai/settings                本地网关只读（桥接密钥）
     GET  /api/admin/ai-personas          管理员读取人格列表（转发到本地网关）
     POST /api/admin/ai-personas          新建人格（转发）
     PATCH/DELETE /api/admin/ai-personas/:id  修改 / 删除人格（转发）
   ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";

const CONFIG_KEY = "ai_api";
const MAX_URL = 400;
const MAX_MODEL = 120;
const MAX_KEY = 300;
const BRIDGE_HEADER = "x-ai-bridge-secret";
const AI_ACTION_HEADER = "x-ai-action";
const MAX_AI_COMMENT_NAME = 24;
const MAX_AI_COMMENT_TEXT = 300;

export function aiDefaults() {
  return { provider: "off", baseUrl: "", llmModel: "", vlmModel: "", apiKey: "", hubUrl: "", updated: "" };
}

/* 本机 / 内网地址允许 http；公网必须 https（Key 会在请求头里明文传输）。 */
function isLocalHost(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" || h === "::1" ||
    /^127(\.\d{1,3}){3}$/.test(h) ||
    /^10(\.\d{1,3}){3}$/.test(h) ||
    /^192\.168(\.\d{1,3}){2}$/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}$/.test(h) ||
    /^169\.254(\.\d{1,3}){2}$/.test(h) ||
    h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")
  );
}

/** 把用户粘贴的地址规整成「接口根」，去掉常见的完整端点后缀。 */
export function normalizeBaseUrl(raw, provider) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  if (s.length > MAX_URL) throw new Error("接口地址过长（上限 " + MAX_URL + " 字符）");
  let u;
  try { u = new URL(s); } catch (_) { throw new Error("接口地址格式不正确，需要以 http:// 或 https:// 开头"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("接口地址只允许 http 或 https");
  if (u.username || u.password) throw new Error("接口地址里不能带账号密码");
  if (u.search || u.hash) throw new Error("接口地址不能带查询参数或 # 片段");
  if (u.protocol === "http:" && !isLocalHost(u.hostname)) throw new Error("公网接口必须使用 https；http 只允许本机或内网地址");
  let pathname = u.pathname.replace(/\/+$/, "");
  if (provider === "openai") pathname = pathname.replace(/\/chat\/completions$/i, "");
  if (provider === "ollama") pathname = pathname.replace(/\/api\/(chat|generate|tags|embeddings)$/i, "");
  return u.origin + pathname;
}

function normalizeHubUrl(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  if (s.length > MAX_URL) throw new Error("AI 网关地址过长（上限 " + MAX_URL + " 字符）");
  let u;
  try { u = new URL(s); } catch (_) { throw new Error("AI 网关地址格式不正确，需要以 http:// 或 https:// 开头"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("AI 网关地址只允许 http 或 https");
  if (u.username || u.password || u.search || u.hash) throw new Error("AI 网关地址不能包含账号、密码、查询参数或 # 片段");
  if (u.protocol === "http:" && !isLocalHost(u.hostname)) throw new Error("公网 AI 网关必须使用 https；http 只允许本机或内网地址");
  return u.origin + u.pathname.replace(/\/+$/, "");
}

function normalizeModel(value, label, required) {
  const s = String(value == null ? "" : value).trim();
  if (!s) {
    if (required) throw new Error(label + "必填");
    return "";
  }
  if (s.length > MAX_MODEL) throw new Error(label + "过长（上限 " + MAX_MODEL + " 字符）");
  if (/[\u0000-\u001f\u007f<>"'`\\]/.test(s)) throw new Error(label + "包含非法字符");
  return s;
}

/**
 * 校验并合并配置。input 里没给的字段沿用 prev，这样「只改模型不改 Key」
 * 或者「关掉再打开」都不会把已存的 Key 弄丢。
 */
export function normalizeAISettings(input, prev) {
  const base = Object.assign(aiDefaults(), prev || {});
  const raw = input && typeof input === "object" ? input : {};

  const provider = String(raw.provider !== undefined ? raw.provider : (base.provider || "off"));
  if (provider !== "off" && provider !== "openai" && provider !== "ollama") {
    throw new Error("后端类型只能是关闭、openai（OpenAI 兼容）或 ollama（本机）");
  }

  /* clearKey= true 显式清空；apiKey 留空视为「不修改」。 */
  let apiKey = base.apiKey || "";
  if (raw.clearKey === true) apiKey = "";
  else if (typeof raw.apiKey === "string" && raw.apiKey.trim()) apiKey = raw.apiKey.trim().slice(0, MAX_KEY);

  /* 关闭状态下也保留地址与模型，方便重新启用；按原来那套协议规整。 */
  const proto = provider === "off" ? (base.provider === "ollama" ? "ollama" : "openai") : provider;
  const baseUrl = normalizeBaseUrl(raw.baseUrl !== undefined ? raw.baseUrl : base.baseUrl, proto);
  const hubUrl = normalizeHubUrl(raw.hubUrl !== undefined ? raw.hubUrl : base.hubUrl);
  const llmModel = normalizeModel(raw.llmModel !== undefined ? raw.llmModel : base.llmModel, "LLM 模型", false);
  const vlmModel = normalizeModel(raw.vlmModel !== undefined ? raw.vlmModel : base.vlmModel, "VLM 模型", false);

  if (provider !== "off") {
    if (!baseUrl) throw new Error("后端接口地址必填");
    if (!llmModel) throw new Error("LLM 模型必填");
  }

  return { provider, baseUrl, hubUrl, llmModel, vlmModel, apiKey, updated: String(base.updated || "") };
}

export async function readAISettings(env) {
  const row = await env.DB.prepare("SELECT v FROM config WHERE k = ?").bind(CONFIG_KEY).first();
  if (!row) return aiDefaults();
  try {
    return Object.assign(aiDefaults(), JSON.parse(row.v));
  } catch (_) {
    return aiDefaults();
  }
}

function publicView(settings, env) {
  const key = String(settings.apiKey || "");
  return {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    hubUrl: settings.hubUrl || "",
    llmModel: settings.llmModel,
    vlmModel: settings.vlmModel,
    hasKey: !!key,
    keyHint: key ? key.slice(-4) : "",
    keyLength: key.length,
    updated: settings.updated || "",
    bridgeConfigured: !!(env.AI_BRIDGE_SECRET && String(env.AI_BRIDGE_SECRET).length >= 32)
  };
}

/* ── 人格管理：Cloudflare 侧只做转发 ─────────────────────────────
   人格数据在本地网关的 SQLite 里。浏览器既拿不到网关的管理员 Cookie，
   也不该拿到桥接密钥，所以这里用 AI_BRIDGE_SECRET 做一次服务端调用，
   页面只认管理员 Token。 */
const PERSONA_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** AI 网关经桥接密钥请求站内写接口；动作白名单在站点侧再次校验。 */
export async function handleAISiteAction(request, env, url) {
  const p = url.pathname;
  /* ⚠ 先按路径放行：这个函数挂在 handleAPI 最前面，若先校密钥，
     所有公开接口（/api/works、/api/health…）都会被打成 401。 */
  if (p.indexOf("/api/ai-action/") !== 0) return null;
  const secret = String(env.AI_BRIDGE_SECRET || "");
  if (secret.length < 32) return L.fail("AI 桥接密钥尚未配置", 503);
  if (!L.safeEqual(request.headers.get(BRIDGE_HEADER) || "", secret)) return L.fail("AI 桥接密钥无效", 401);
  const action = String(request.headers.get(AI_ACTION_HEADER) || "");
  const mLike = p.match(/^\/api\/ai-action\/works\/([A-Za-z0-9]{8,32})\/like$/);
  const mComment = p.match(/^\/api\/ai-action\/works\/([A-Za-z0-9]{8,32})\/comments$/);
  const mCategory = p.match(/^\/api\/ai-action\/works\/([A-Za-z0-9]{8,32})\/category$/);
  const mList = p === "/api/ai-action/works/list";
  if (!(mLike || mComment || mCategory || mList)) return null;

  /* 管理员 AI 工具用：列出全部作品（含私密）供分类前查看真实 ID 与已有分类。 */
  if (mList) {
    if (request.method.toUpperCase() !== "POST") return L.fail("不支持的方法", 405);
    const rs = await env.DB.prepare(
      "SELECT w.*, " +
      "  (SELECT COUNT(*) FROM likes l WHERE l.work_id = w.id) AS like_count, " +
      "  (SELECT COUNT(*) FROM comments c WHERE c.work_id = w.id) AS comment_count " +
      "FROM works w ORDER BY w.ord ASC, w.ts DESC"
    ).all();
    const parseList = (raw) => {
      try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v : []; } catch (_) { return []; }
    };
    const items = (rs.results || []).map((r) => ({
      id: r.id, title: r.title, desc: r.descr || "", link: r.link || "", cover: r.cover || "",
      tag: r.tag || "", images: parseList(r.images), video: r.video || "", files: parseList(r.files),
      order: Number(r.ord) || 0, ts: Number(r.ts), time: r.time || "",
      private: Number(r.private) ? 1 : 0,
      likes: Number(r.like_count) || 0, comments: Number(r.comment_count) || 0
    }));
    return L.ok({ count: items.length, items });
  }

  if (request.method.toUpperCase() !== "POST") return L.fail("不支持的方法", 405);
  let body;
  try { body = await L.readJSON(request, 4096); } catch (_) { return L.fail("请求体格式错误", 400); }
  const workId = (mLike || mComment || mCategory)[1];

  /* 管理员 AI 对话给作品分类：只改单个「分类标签」tag，其他字段不动。 */
  if (mCategory) {
    const rawTag = body.tag !== undefined ? body.tag : body.category;
    const tag = L.clean(rawTag, 24);
    if (!tag) return L.fail("分类标签不能为空（最多 24 字）", 400);
    const row = await env.DB.prepare("SELECT id, tag FROM works WHERE id = ?").bind(workId).first();
    if (!row) return L.fail("作品不存在", 404);
    await env.DB.prepare("UPDATE works SET tag = ?, updated_at = ? WHERE id = ?")
      .bind(tag, L.stamp(L.now(), env.TZ_OFFSET), workId).run();
    return L.ok({ item: { id: workId, tag, previousTag: row.tag || "" } });
  }

  const aiIp = "ai:" + String(env.AI_BRIDGE_SECRET).slice(-8);
  if (mLike) {
    const existing = await env.DB.prepare("SELECT work_id FROM likes WHERE work_id = ? AND ip = ?").bind(workId, aiIp).first();
    let liked = true, already = false;
    if (existing) {
      /* AI 点赞是“确保已点赞”，重复调用不会取消，避免 AI 二次点赞把赞点掉。 */
      already = true;
    } else {
      await env.DB.prepare(
        "INSERT INTO likes (work_id, ip, geo, ua, ts, time) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(workId, aiIp, JSON.stringify(L.geoFields({})), "ai-gateway", L.now(), L.stamp(L.now(), "0")).run();
    }
    const cnt = await env.DB.prepare("SELECT COUNT(*) AS c FROM likes WHERE work_id = ?").bind(workId).first();
    return L.ok({ liked, already, likes: cnt ? cnt.c : 0, source: "ai" });
  }

  const name = L.clean(body.name, MAX_AI_COMMENT_NAME);
  const text = L.clean(body.text, MAX_AI_COMMENT_TEXT);
  if (!name) return L.fail("AI 评论署名不能为空", 400);
  if (!text) return L.fail("AI 评论内容不能为空", 400);
  const work = await env.DB.prepare("SELECT id FROM works WHERE id = ?").bind(workId).first();
  if (!work) return L.fail("作品不存在", 404);
  /* ua 里记下人格 ID：人格改名后，旧评论的署名能精确改成新名字（见改人格那段）。 */
  const pid = PERSONA_ID.test(String(body.persona_id || "")) ? String(body.persona_id) : "";
  const ua = pid ? "ai-gateway:" + pid : "ai-gateway";
  /* 人格头像：只收站内路径或 HTTPS，前端渲染时还会再校验一次。 */
  let avatar = String(body.avatar || "").trim().slice(0, 300);
  if (avatar && !/^(https?:|\/)/i.test(avatar) && /^[\w\-./%]+$/.test(avatar)) avatar = "/" + avatar.replace(/^\/+/, "");
  if (/^data:|^javascript:|^vbscript:|^file:/i.test(avatar) || /\.svg($|\?)/i.test(avatar)) avatar = "";
  if (avatar && !/^\/[\w\-./%]+$/.test(avatar) && !/^https:\/\//i.test(avatar)) avatar = "";
  const id = L.randomHex(8);
  const ts = L.now();
  await env.DB.prepare(
    "INSERT INTO comments (id, work_id, name, text, avatar, ip, geo, ua, ts, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, workId, name, text, avatar, aiIp, JSON.stringify(L.geoFields({})), ua, ts, L.stamp(ts, "0")).run();
  return L.ok({ item: { id, workId, name, text, avatar, source: "ai", time: L.stamp(ts, "0") } });
}

async function gatewayCall(env, settings, pathname, method, body, timeoutMs) {
  const hub = normalizeHubUrl(settings.hubUrl || "");
  if (!hub) throw new Error("还没填「本地 AI 网关地址」，先保存地址再来管理人格");
  const secret = String(env.AI_BRIDGE_SECRET || "");
  if (secret.length < 32) throw new Error("Cloudflare 还没配置 AI_BRIDGE_SECRET（至少 32 位），无法和网关通信");

  const headers = { accept: "application/json", "x-ai-bridge-secret": secret };
  if (body !== undefined) headers["content-type"] = "application/json";

  let res;
  try {
    res = await fetch(hub + pathname, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Number(timeoutMs) || 12000)
    });
  } catch (e) {
    const hint = /^http:\/\/(127\.|localhost|\[::1\])/i.test(hub)
      ? "网关填的是本机回环地址，Cloudflare 打不到，请换成公网 HTTPS 的 Tunnel 地址"
      : "请确认网关进程已启动、地址可公网访问";
    throw new Error("连不上本地 AI 网关（" + hub + "）：" + ((e && e.message) || "网络错误") + "；" + hint);
  }
  const data = await res.json().catch(function () { return null; });
  if (!res.ok || !data || data.ok === false) {
    throw new Error((data && data.error) || ("网关返回 HTTP " + res.status));
  }
  return data;
}

/** 人格字段的入口校验；partial=true 时只校验传了的字段（PATCH 用）。 */
function personaInput(raw, partial) {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  function text(value, max, label) {
    const s = String(value == null ? "" : value).trim();
    if (s.length > max) throw new Error(label + "过长（上限 " + max + " 字符）");
    return s;
  }
  if (!partial || body.name !== undefined) {
    const name = text(body.name, 80, "人格名称");
    if (!name) throw new Error("人格名称必填");
    out.name = name;
  }
  if (!partial || body.description !== undefined) out.description = text(body.description, 500, "简介");
  if (!partial || body.avatar !== undefined) {
    let avatar = text(body.avatar, 300, "头像");
    /* 上传接口返回的是 media/works/... 这种相对路径，这里补上前导斜杠，
       免得管理员每张头像都被「必须是站内路径」挡回去。 */
    if (avatar && !/^(https?:|\/)/i.test(avatar) && /^[\w\-./%]+$/.test(avatar)) avatar = "/" + avatar.replace(/^\/+/, "");
    if (/^data:|^javascript:|^vbscript:|^file:/i.test(avatar)) throw new Error("头像不支持内嵌 data URL");
    if (/\.svg($|\?)/i.test(avatar)) throw new Error("头像不支持 SVG，请使用 PNG/JPEG/WebP");
    if (avatar && !/^\/[\w\-./%]+$/.test(avatar) && !/^https:\/\//i.test(avatar)) throw new Error("头像必须是站内路径或 HTTPS 图片地址");
    out.avatar = avatar;
  }
  if (!partial || body.system_prompt !== undefined) {
    const prompt = String(body.system_prompt == null ? "" : body.system_prompt).trim();
    if (!prompt) throw new Error("System Prompt 必填");
    if (prompt.length > 20000) throw new Error("System Prompt 过长（上限 20000 字符）");
    out.system_prompt = prompt;
  }
  if (!partial || body.model !== undefined) out.model = normalizeModel(body.model, "人格模型", false);
  if (!partial || body.public !== undefined) out.public = body.public !== false;
  if (!partial || body.enabled !== undefined) out.enabled = body.enabled !== false;
  if (body.tool_permissions !== undefined) {
    if (!Array.isArray(body.tool_permissions)) throw new Error("工具权限格式不正确");
    out.tool_permissions = body.tool_permissions
      .filter(function (x) { return typeof x === "string" && x; })
      .slice(0, 20);
  }
  return out;
}

/** 上游模型列表：OpenAI 兼容 GET /models，Ollama GET /api/tags。 */
async function listModels(settings) {
  if (settings.provider === "off") throw new Error("尚未启用 AI 后端，先在后台保存一套配置");
  const url = settings.provider === "ollama"
    ? settings.baseUrl + "/api/tags"
    : settings.baseUrl + "/models";
  const headers = { accept: "application/json" };
  if (settings.apiKey) headers.authorization = "Bearer " + settings.apiKey;

  const started = Date.now();
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError");
    if (timedOut) throw new Error("连接超时（15 秒）：" + url);
    if (!settings.baseUrl || settings.baseUrl.indexOf("127.0.0.1") >= 0 || settings.baseUrl.indexOf("localhost") >= 0) {
      throw new Error("Cloudflare 无法直连本机地址；Ollama 请确认已启动，并在 AI Hub 页面实测对话");
    }
    throw new Error("无法连接接口：" + ((e && e.message) || "网络错误"));
  }
  if (!res.ok) {
    const text = await res.text().catch(function () { return ""; });
    const brief = String(text || "").replace(/\s+/g, " ").slice(0, 160);
    throw new Error("上游返回 HTTP " + res.status + (brief ? "：" + brief : ""));
  }
  const data = await res.json().catch(function () { throw new Error("上游返回的不是 JSON，接口地址可能少了 /v1"); });
  const list = settings.provider === "ollama"
    ? (data.models || []).map(function (m) { return m && m.name; })
    : (data.data || []).map(function (m) { return m && m.id; });
  const models = list.filter(function (x) { return typeof x === "string" && x; }).slice(0, 300);
  return { models: models, latencyMs: Date.now() - started };
}

export async function handleAISettings(request, env, ctx, url) {
  const p = url.pathname;
  const m = request.method.toUpperCase();
  const ip = L.clientIP(request);
  const personaOne = p.match(/^\/api\/admin\/ai-personas\/([^/]+)$/);
  const chatOne = p.match(/^\/api\/admin\/ai-conversations\/([a-f0-9]{16,32})$/);
  const improveWork = p === "/api/admin/works/improve";

  /* ── 公开只读：AI Hub 前端获取管理员配置的网关入口，不返回 Key ── */
  if (p === "/api/ai/hub-config" && m === "GET") {
    const s = await readAISettings(env);
    return L.ok({ hubUrl: normalizeHubUrl(s.hubUrl || ""), provider: s.provider, configured: s.provider !== "off" && !!s.llmModel });
  }

  /* ── 本地 AI 网关只读：拿到含 Key 的完整配置 ───────────────── */
  if (p === "/api/ai/settings" && m === "GET") {
    const secret = String(env.AI_BRIDGE_SECRET || "");
    if (secret.length < 32) return L.fail("AI 网关密钥尚未配置（AI_BRIDGE_SECRET 至少 32 位）", 503);
    if (!L.safeEqual(request.headers.get(BRIDGE_HEADER) || "", secret)) return L.fail("AI 网关密钥无效", 401);
    /* 网关每分钟拉一次，正常流量很小；这里只是防止有人拿它做密钥爆破放大器。 */
    if (!(await L.rateAllow(env, "ai-bridge:" + ip, 60, 60 * 1000))) return L.fail("请求过于频繁", 429);
    const s = await readAISettings(env);
    return L.json({
      ok: true,
      settings: {
        provider: s.provider, baseUrl: s.baseUrl, hubUrl: s.hubUrl || "",
        llmModel: s.llmModel, vlmModel: s.vlmModel,
        apiKey: s.apiKey, updated: s.updated
      }
    });
  }

  if (p !== "/api/admin/ai-settings" && p !== "/api/admin/ai-settings/models" && p !== "/api/admin/ai-personas" && p !== "/api/admin/ai-conversations" && !personaOne && !chatOne && !improveWork) return null;
  if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("未登录或会话已过期", 401);

  /* ── 后台作品编辑：AI 改进标题/分类/Markdown 正文（转发到本地网关） ── */
  if (improveWork) {
    if (m !== "POST") return L.fail("不支持的方法", 405);
    let body;
    try { body = await L.readJSON(request, 900 * 1024); } catch (_) { return L.fail("请求体格式错误", 400); }
    const input = body && typeof body === "object" ? body : {};
    const rawImageData = Array.isArray(input.imageData)
      ? input.imageData.filter((x) => typeof x === "string" && /^data:image\/(?:jpeg|png|webp);base64,/i.test(x))
      : [];
    const imageData = [];
    let imageChars = 0;
    for (const s of rawImageData) {
      if (imageData.length >= 3) break;
      if (s.length > 180000 || imageChars + s.length > 450000) continue;
      imageChars += s.length;
      imageData.push(s);
    }
    const promptText = typeof input.prompt === "string" ? L.clean(input.prompt, 1000) : "";
    const payload = {
      title: L.clean(input.title, 60),
      tag: L.clean(input.tag, 24),
      desc: L.clean(input.desc, 50000),
      images: Array.isArray(input.images)
        ? input.images.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 500)).slice(0, 12)
        : [],
      imageData
    };
    if (promptText) payload.prompt = promptText;
    if (!payload.title && !payload.desc && !payload.images.length && !payload.imageData.length) {
      return L.fail("请先填写标题、正文或上传图片，再让 AI 改进", 400);
    }
    const settings = await readAISettings(env);
    try {
      const data = await gatewayCall(env, settings, "/api/admin/works/improve", "POST", payload, 150000);
      return L.ok({ item: data && data.item ? data.item : data });
    } catch (e) {
      return L.fail((e && e.message) || "AI 改进失败", 502);
    }
  }

  if (p === "/api/admin/ai-settings" && m === "GET") {
    const s = await readAISettings(env);
    return L.ok(publicView(s, env));
  }

  if (p === "/api/admin/ai-settings" && m === "POST") {
    let body;
    try { body = await L.readJSON(request, 8 * 1024); } catch (_) { return L.fail("请求体格式错误"); }
    const prev = await readAISettings(env);
    let next;
    try { next = normalizeAISettings(body, prev); }
    catch (e) { return L.fail(e.message || "配置格式错误"); }
    next.updated = L.stamp(L.now(), env.TZ_OFFSET);
    await env.DB.prepare(
      "INSERT INTO config (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"
    ).bind(CONFIG_KEY, JSON.stringify(next)).run();
    return L.ok(publicView(next, env));
  }

  if (p === "/api/admin/ai-settings/models" && m === "POST") {
    let body;
    try { body = await L.readJSON(request, 8 * 1024); } catch (_) { return L.fail("请求体格式错误"); }
    const saved = await readAISettings(env);
    /* 允许先用表单里未保存的值试连；空值回落到已保存配置。 */
    let probe;
    try { probe = normalizeAISettings(body || {}, saved); }
    catch (e) { return L.fail(e.message || "配置格式错误"); }
    try {
      const result = await listModels(probe);
      return L.ok(result);
    } catch (e) {
      return L.fail((e && e.message) || "连接失败");
    }
  }

  /* ── 人格管理：转发到本地网关 ────────────────────────────────── */
  if (p === "/api/admin/ai-personas") {
    if (m !== "GET" && m !== "POST") return L.fail("不支持的方法", 405);
    const settings = await readAISettings(env);
    if (m === "GET") {
      try {
        const data = await gatewayCall(env, settings, "/api/admin/personas", "GET");
        return L.ok({
          personas: Array.isArray(data.personas) ? data.personas : [],
          tools: Array.isArray(data.tools) ? data.tools : []
        });
      } catch (e) {
        return L.fail((e && e.message) || "人格服务不可用", 502);
      }
    }
    let body;
    try { body = await L.readJSON(request, 64 * 1024); } catch (_) { return L.fail("请求体格式错误"); }
    let input;
    try { input = personaInput(body, false); } catch (e) { return L.fail(e.message || "人格格式不正确"); }
    try {
      const data = await gatewayCall(env, settings, "/api/admin/personas", "POST", input);
      return L.ok(data);
    } catch (e) {
      return L.fail((e && e.message) || "人格保存失败", 502);
    }
  }

  if (personaOne) {
    const id = personaOne[1];
    if (!PERSONA_ID.test(id)) return L.fail("人格 ID 不合法", 400);
    if (m !== "PATCH" && m !== "DELETE") return L.fail("不支持的方法", 405);
    const settings = await readAISettings(env);
    let input = {};
    if (m === "PATCH") {
      let body;
      try { body = await L.readJSON(request, 64 * 1024); } catch (_) { return L.fail("请求体格式错误"); }
      try { input = personaInput(body, true); } catch (e) { return L.fail(e.message || "人格格式不正确"); }
    }
    /* 改名前后要对比：先把旧名取到手（网关改完就查不回来了）。 */
    let oldName = "";
    if (m === "PATCH" && input.name) {
      try {
        const list = await gatewayCall(env, settings, "/api/admin/personas", "GET");
        const found = (Array.isArray(list.personas) ? list.personas : []).find((x) => String(x.id) === id);
        if (found) oldName = String(found.name || "").trim();
      } catch (_) { /* 取不到旧名就不做历史评论修正，改名本身照常 */ }
    }
    try {
      const data = await gatewayCall(env, settings, "/api/admin/personas/" + encodeURIComponent(id), m, m === "PATCH" ? input : undefined);
      /* 人格改名后，把他此前以 AI 身份留在作品下的评论署名一并换成新名字，
         免得页面上旧评论还挂着旧名。-ua- 里存了人格 ID 精确匹配；
         更早的数据没有 ID，按「AI 身份 + 旧名」兜底。 */
      if (m === "PATCH" && input.name && oldName && oldName !== String(input.name).trim()) {
        try {
          const newName = String(input.name).trim().slice(0, MAX_AI_COMMENT_NAME);
          await env.DB.prepare("UPDATE comments SET name = ? WHERE ua = ?").bind(newName, "ai-gateway:" + id).run();
          await env.DB.prepare("UPDATE comments SET name = ? WHERE name = ? AND ua = ?").bind(newName, oldName, "ai-gateway").run();
        } catch (_) { /* 署名修正失败不影响改名结果 */ }
      }
      /* 换头像后，页面上该人格的历史评论头像也一起换成新头像。 */
      if (m === "PATCH" && input.avatar !== undefined) {
        try {
          await env.DB.prepare("UPDATE comments SET avatar = ? WHERE ua = ?").bind(String(input.avatar || ""), "ai-gateway:" + id).run();
        } catch (_) { /* 头像回写失败不影响保存结果 */ }
      }
      return L.ok(data);
    } catch (e) {
      return L.fail((e && e.message) || "人格服务不可用", 502);
    }
  }

  /* ── AI 会话浏览：只读，转发到本地网关 ─────────────────────── */
  if (p === "/api/admin/ai-conversations" && m === "GET") {
    const settings = await readAISettings(env);
    try {
      const data = await gatewayCall(env, settings, "/api/admin/conversations", "GET");
      return L.ok({ conversations: Array.isArray(data.conversations) ? data.conversations : [] });
    } catch (e) {
      return L.fail((e && e.message) || "会话服务不可用", 502);
    }
  }

  if (chatOne) {
    if (m !== "GET") return L.fail("不支持的方法", 405);
    const settings = await readAISettings(env);
    try {
      const data = await gatewayCall(env, settings, "/api/admin/conversations/" + chatOne[1], "GET");
      return L.ok({
        conversation: data.conversation || null,
        persona: data.persona || null,
        messages: Array.isArray(data.messages) ? data.messages : []
      });
    } catch (e) {
      return L.fail((e && e.message) || "会话服务不可用", 502);
    }
  }

  return null;
}
