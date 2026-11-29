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
   ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";

const CONFIG_KEY = "ai_api";
const MAX_URL = 400;
const MAX_MODEL = 120;
const MAX_KEY = 300;
const BRIDGE_HEADER = "x-ai-bridge-secret";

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

  if (p !== "/api/admin/ai-settings" && p !== "/api/admin/ai-settings/models") return null;
  if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("未登录或会话已过期", 401);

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

  return null;
}
