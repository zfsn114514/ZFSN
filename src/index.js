/* ══════════════════════════════════════════════════════════════
   ZFSN 站点 —— Cloudflare Worker 入口
   ───────────────────────────────────────────────────────────────
   请求先到这里：
     /api/*    动态接口（留言 / 作品 / 点赞评论 / 上传 / 管理员）
     /media/*  KV 里的媒体（视频、下载文件、新上传的图片）
     其他      回落到静态资源 assets（Cloudflare Workers Assets）
   ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import {
  issueRemember, consumeRemember, revokeRemember, revokeAllRemember,
  rememberCookie, clearRememberCookie
} from "./admin-auth.js";
import * as M from "./media.js";
import { appearanceDefaults, validateAppearance } from "./appearance.js";
// AI 后端配置（管理员选 LLM / VLM，本地网关按桥接密钥读取）。
import { handleAISettings, readAISettings, handleAISiteAction } from "./ai-settings.js";
// ZF语音（阶段 2 起）。独立模块、独立路由前缀，未命中时返回 null，
// 不影响 handleAPI 的任何既有分支。
import { handleVoiceAPI, currentUser, verifyCaptchaChallenge } from "./voice-auth.js";
import { handleVoiceRealtime } from "./voice-realtime.js";
import { handleSyncAPI } from "./voice-sync.js";
import { handleLiveAPI } from "./voice-live.js";
import { verifyRoomTicket, publicUser, signRoomTicket } from "./voice-core.js";
import { userFromTrustJwt } from "./voice-trust.js";
import { handleGalleryAPI, photoAccessible } from "./gallery.js";
import { handleSiteAvatarsAPI } from "./site-avatars.js";
import { handleGameAPI } from "./games.js";
// ZF ASMR 多人房间（#7）：独立模块、独立路由前缀，未命中返回 null。
import { handleAsmrAPI } from "./asmr-room.js";
// ZF ASMR 音频上传与归类（#6）：未命中返回 null，交回 #7 路由。
import { handleAsmrMedia } from "./asmr-media.js";
// ZF ASMR 后台内容管理（CMS）：公开配置 / 场景图 + 管理员配置接口；未命中返回 null。
import { handleAsmrCms } from "./asmr-cms.js";
// Durable Object 必须由 Worker 入口模块导出，wrangler.toml 才能绑定 class_name。
export { VoiceRoomDO } from "./voice-room.js";
export { BoardDO } from "./board.js";
export { GameMatchDO } from "./game-match.js";
export { AsmrRoomDO } from "./asmr-room.js";

/* ── 常量（与旧后端保持一致，避免前端行为突变）───────────────── */
const MAX_NAME = 24;
const MAX_TEXT = 800;
const MSG_MAX_IMAGES = 4;
const MSG_MAX_VOICES = 1;
const MSG_IMG_LIMIT = 5 * 1024 * 1024;
const MSG_VOICE_LIMIT = 4 * 1024 * 1024;
const MSG_BODY_LIMIT = 22 * 1024 * 1024;
const MESSAGE_KEEP = 5000;

// 「关于我」自我介绍：纯文本 + 换行。4000 字够写一大段了，
// 再长首页也放不下；上限同时也限制了 config 表那一行的大小。
const ABOUT_MAX = 4000;

const ID_RE = "[a-f0-9]{8,32}";

/* ── 小工具 ──────────────────────────────────────────────────── */

function parseJSON(s, fallback) {
  if (!s) return fallback;
  try {
    const v = JSON.parse(s);
    return v === null || v === undefined ? fallback : v;
  } catch (_) {
    return fallback;
  }
}

function msgKey(id, file) {
  return "msg/" + id + "/" + file;
}

/** URL 路径 → KV key。同时挡住目录穿越。 */
function safeKey(p) {
  const s = String(p || "").replace(/^\/+/, "");
  if (!s || s.indexOf("..") >= 0 || s.indexOf("\\") >= 0) return null;
  return s;
}

/** 归一化媒体路径：只接受 media/works/... 与 assets/works/... 两类 */
function normalizeMediaPath(p) {
  const s = String(p || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!s || s.indexOf("..") >= 0) return "";
  if (/^https?:/i.test(s)) return "";
  return s;
}

function normPaths(arr, max) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const it of arr) {
    const p = normalizeMediaPath(typeof it === "string" ? it : (it && it.path));
    if (!p) continue;
    if (out.indexOf(p) >= 0) continue;
    out.push(p);
    if (out.length >= (max || 30)) break;
  }
  return out;
}

function normFileList(arr, max) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const it of arr) {
    if (!it) continue;
    const p = normalizeMediaPath(typeof it === "string" ? it : it.path);
    if (!p) continue;
    if (out.some((x) => x.path === p)) continue;
    const size = Number(typeof it === "object" ? it.size : 0) || 0;
    const name = L.clean(typeof it === "object" ? it.name : "", 120) || p.split("/").pop();
    out.push({ name, path: p, size, sizeText: size ? L.humanSize(size) : "" });
    if (out.length >= (max || 10)) break;
  }
  return out;
}

async function countTable(db, sql, args) {
  if (!db) return 0;
  const row = await db.prepare(sql).bind(...(args || [])).first();
  return row && typeof row.c === "number" ? row.c : 0;
}

async function sumColumn(db, table, column) {
  if (!db) return 0;
  const row = await db.prepare(`SELECT COALESCE(SUM(${column}), 0) AS s FROM ${table}`).first();
  return Number(row && row.s) || 0;
}

/**
 * 后台存储用量。
 * 作品/留言附件按 D1 JSON 中记录的 size 汇总；相册/头像按 D1 size 汇总；
 * KV 清单只做对象数核对，分片本体大小以 D1 元数据为准。
 */
async function storageSummary(env, tz) {
  const media = {
    works: { bytes: 0, files: 0 },
    gallery: { bytes: 0, files: 0 },
    avatars: { bytes: 0, files: 0 },
    messages: { bytes: 0, files: 0 },
    voice: { bytes: 0, files: 0 },
    other: { bytes: 0, files: 0 }
  };
  let kvKeys = 0;
  let kvListTruncated = false;

  if (env.DB) {
    const [workRows, galleryBytes, galleryFiles, avatarBytes, avatarFiles] = await Promise.all([
      env.DB.prepare("SELECT images, video, files FROM works").all(),
      sumColumn(env.DB, "gallery_photos", "size"),
      countTable(env.DB, "SELECT COUNT(*) AS c FROM gallery_photos"),
      sumColumn(env.DB, "site_avatars", "size"),
      countTable(env.DB, "SELECT COUNT(*) AS c FROM site_avatars")
    ]);

    const workSet = new Map();
    for (const w of workRows.results || []) {
      for (const f of normFileList(parseJSON(w.images, []), 30)) workSet.set(f.path, f.size);
      const videoRaw = typeof w.video === "string" ? { path: w.video, size: 0 } : (w.video || {});
      const video = normalizeMediaPath(videoRaw.path);
      if (video) workSet.set(video, Number(videoRaw.size) || 0);
      for (const f of normFileList(parseJSON(w.files, []), 10)) workSet.set(f.path, f.size);
    }
    media.works.bytes = [...workSet.values()].reduce((a, b) => a + (Number(b) || 0), 0);
    media.works.files = workSet.size;
    media.gallery.bytes = galleryBytes;
    media.gallery.files = galleryFiles;
    media.avatars.bytes = avatarBytes;
    media.avatars.files = avatarFiles;
    media.messages.bytes = 0;
    media.messages.files = 0;

  }

  if (env.MEDIA && typeof env.MEDIA.list === "function") {
    const prefixes = [
      ["works", "media/works/"],
      ["gallery", "media/gallery/"],
      ["avatars", "media/site-avatars/"],
      ["messages", "msg/"],
      ["voice", "voice/"]
    ];
    let cursor = undefined;
    let pages = 0;
    do {
      let r;
      try {
        r = await env.MEDIA.list({ prefix: "", cursor, limit: 1000 });
      } catch (_) {
        kvListTruncated = true;
        break;
      }
      for (const k of r.keys || []) {
        kvKeys += 1;
        const name = String(k.name || "");
        let bucket = "other";
        for (const [label, prefix] of prefixes) {
          if (name.indexOf(prefix) === 0) { bucket = label; break; }
        }
        media[bucket].files += 1;
      }
      cursor = r.list_complete ? undefined : r.cursor;
      pages += 1;
      if (cursor && pages >= 10) kvListTruncated = true;
    } while (cursor && pages < 10);
  }

  // D1 没有完整的表大小 API；这里的 KV 字节是可统计媒体文件的元数据大小。
  const kvBytes = Object.values(media).reduce((sum, v) => sum + (v && v.bytes ? v.bytes : 0), 0);
  const d1 = env.DB ? {
    works: await countTable(env.DB, "SELECT COUNT(*) AS c FROM works"),
    messages: await countTable(env.DB, "SELECT COUNT(*) AS c FROM messages WHERE deleted = 0"),
    gallery: await countTable(env.DB, "SELECT COUNT(*) AS c FROM gallery_photos"),
    avatars: await countTable(env.DB, "SELECT COUNT(*) AS c FROM site_avatars"),
    comments: await countTable(env.DB, "SELECT COUNT(*) AS c FROM comments"),
    likes: await countTable(env.DB, "SELECT COUNT(*) AS c FROM likes"),
    sessions: await countTable(env.DB, "SELECT COUNT(*) AS c FROM sessions WHERE exp > ?", [L.now()])
  } : { works: 0, messages: 0, gallery: 0, avatars: 0, comments: 0, likes: 0, sessions: 0 };

  return {
    kv: {
      bytes: kvBytes,
      sizeText: L.humanSize(kvBytes),
      keys: kvKeys,
      truncated: kvListTruncated,
      categories: Object.fromEntries(Object.entries(media).map(([k, v]) => [k, {
        bytes: v.bytes || 0,
        sizeText: L.humanSize(v.bytes || 0),
        files: v.files || 0
      }]))
    },
    d1,
    updated: L.stamp(L.now(), tz || 8)
  };
}

/* ── 行 → 前端期望的对象 ─────────────────────────────────────── */

function rowToMessage(r) {
  return {
    id: r.id,
    name: r.name,
    text: r.text,
    ts: Number(r.ts),
    time: r.time,
    ip: r.ip || "",
    geo: parseJSON(r.geo, {}),
    ua: r.ua || "",
    avatar: r.avatar || "",
    images: parseJSON(r.images, []),
    voices: parseJSON(r.voices, []),
    deleted: !!r.deleted
  };
}

function rowToWork(r) {
  return {
    id: r.id,
    title: r.title,
    desc: r.descr || "",
    link: r.link || "",
    cover: r.cover || "",
    tag: r.tag || "",
    images: parseJSON(r.images, []),
    video: r.video || "",
    files: parseJSON(r.files, []),
    order: Number(r.ord) || 0,
    ts: Number(r.ts),
    time: r.time || "",
    updatedAt: r.updated_at || "",
    private: Number(r.private) ? 1 : 0,
    likes: Number(r.like_count) || 0,
    comments: Number(r.comment_count) || 0
  };
}

/* ══════════════════════════════════════════════════════════════
   私密作品文件夹（4 / 6 / 8 位 PIN）
   ───────────────────────────────────────────────────────────────
   设计要点，改之前先读：

   1) **PIN 只在服务端校验**。前端不能硬编码 1145，否则任何人
      F12 就能看到并直接调接口拿作品。

   2) **私密作品在公开接口里必须被彻底过滤**，不是"前端隐藏"。
      GET /api/works 的 SQL 里带 private = 0，详情/点赞/评论/下载
      也逐个校验，否则改个 URL 就能绕过 PIN。

   3) 校验通过后发一张 HMAC 签名的票（token），2 小时有效。
      票绑定 private_pin.ver，改 PIN 会让所有旧票立刻失效。
      密钥存在 config 表里自动生成 —— 不依赖 wrangler secret，
      部署即可用；想更强可以用环境变量覆盖（见 PIN_SECRET_ENV）。

   4) 4 位 PIN 只有 1 万种组合，哈希再强也挡不住离线爆破。
      真正的防线是**在线限流**：按 IP 每 15 分钟最多 6 次。
      这个数字改小会让正常用户频繁被锁，改大则爆破变容易。
      默认 4 位，后台可改 6 / 8 位；位数写入 private_pin.len。
   ══════════════════════════════════════════════════════════════ */

const PIN_DEFAULT = "1145";          // 首次初始化用的 PIN，之后可在后台改
const PIN_DEFAULT_LENGTH = 4;
const PIN_LENGTHS = [4, 6, 8];
const PIN_TTL = 2 * 60 * 60 * 1000;  // 解锁票有效期 2 小时
const PIN_TRY_LIMIT = 6;             // 窗口内最多尝试次数
const PIN_TRY_WINDOW = 15 * 60 * 1000;
const PIN_SECRET_ENV = "PRIVATE_PIN_SECRET"; // 可选：用 secret 覆盖自动生成的密钥

/** 旧记录没有 len 字段时按 4 位处理，保持向后兼容 */
function pinLengthOf(rec) {
  const n = Number(rec && rec.len);
  return PIN_LENGTHS.indexOf(n) >= 0 ? n : PIN_DEFAULT_LENGTH;
}

/** 读 PIN 记录；不存在就用默认 PIN 初始化一条（惰性建表，免手工迁移数据） */
async function getPinRecord(env) {
  const row = await env.DB.prepare("SELECT v FROM config WHERE k = 'private_pin'").first();
  if (row && row.v) {
    try {
      const rec = JSON.parse(row.v);
      if (rec && rec.salt && rec.hash) return rec;
    } catch (_) { /* 坏数据当没设置，下面重建 */ }
  }
  const rec = await L.hashPassword(PIN_DEFAULT);
  rec.ver = L.randomHex(4);
  rec.len = PIN_DEFAULT_LENGTH;
  await env.DB.prepare(
    "INSERT INTO config (k, v) VALUES ('private_pin', ?) " +
    "ON CONFLICT(k) DO UPDATE SET v = excluded.v"
  ).bind(JSON.stringify(rec)).run();
  return rec;
}

/** 存新 PIN（管理后台改 PIN 用）。ver 换新值 = 所有已签发的票立即作废。 */
async function setPinRecord(env, pin, tz) {
  if (PIN_LENGTHS.indexOf(String(pin).length) === -1) {
    throw new Error("PIN 位数必须是 4、6 或 8 位");
  }
  const rec = await L.hashPassword(pin);
  rec.ver = L.randomHex(4);
  rec.len = String(pin).length;
  rec.at = L.stamp(L.now(), tz);
  await env.DB.prepare(
    "INSERT INTO config (k, v) VALUES ('private_pin', ?) " +
    "ON CONFLICT(k) DO UPDATE SET v = excluded.v"
  ).bind(JSON.stringify(rec)).run();
  return rec;
}

/** HMAC 签名密钥：优先用 secret，没有就用 config 里自动生成的随机串 */
async function pinSecret(env) {
  const fromEnv = env && env[PIN_SECRET_ENV];
  if (fromEnv) return String(fromEnv);
  const row = await env.DB.prepare("SELECT v FROM config WHERE k = 'pin_secret'").first();
  if (row && row.v) return row.v;
  const s = L.randomHex(32);
  await env.DB.prepare(
    "INSERT INTO config (k, v) VALUES ('pin_secret', ?) " +
    "ON CONFLICT(k) DO UPDATE SET v = excluded.v"
  ).bind(s).run();
  return s;
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return L.bytesToHex(new Uint8Array(sig));
}

/** 发一张解锁票。格式 exp.ver.sig —— 自包含，不用落库。 */
async function issuePinToken(env, rec) {
  const exp = L.now() + PIN_TTL;
  const body = exp + "." + (rec.ver || "0");
  const sig = await hmacHex(await pinSecret(env), body);
  return { token: body + "." + sig, exp };
}

/** 校验请求头里的解锁票。任何一步不对都返回 false，不区分原因（别给猜的人信息）。 */
async function verifyPinToken(env, request) {
  let raw = String(request.headers.get("x-private-token") || "");
  /* <img>/<video> 这类标签没法自定义请求头，私密相册的缩略图、灯箱大图
   * 只能把同一张票放在 ?pt= 上。两种入口共用一套校验，票本身不变。 */
  if (!raw) {
    try { raw = String(new URL(request.url).searchParams.get("pt") || ""); } catch (_) { /* 坏 URL 当没票 */ }
  }
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const exp = Number(parts[0]);
  if (!exp || exp < L.now()) return false;
  let rec;
  try { rec = await getPinRecord(env); } catch (_) { return false; }
  if (String(rec.ver || "0") !== parts[1]) return false;
  const want = await hmacHex(await pinSecret(env), parts[0] + "." + parts[1]);
  return L.safeEqual(want, parts[2]);
}

/** 管理员或已解锁，二者之一即可看私密作品 */
async function canSeePrivate(env, request) {
  if (await L.checkToken(env, L.adminTokenOf(request))) return true;
  if (await verifyPinToken(env, request)) return true;
  /* <img> 带不了请求头：后台登录态可以用 ?at= 走一遍同样的校验。
   * 只对媒体直链有意义，其它接口仍然只认请求头。 */
  try {
    const at = new URL(request.url).searchParams.get("at");
    if (at && await L.checkToken(env, at)) return true;
  } catch (_) { /* 坏 URL 当没带 */ }
  return false;
}

/**
 * 单件作品的访问闸门。
 * 返回 true = 可以访问；false = 当它不存在（回 404，不泄露"这里有个私密作品"）。
 */
async function workAccessible(env, request, workId) {
  const row = await env.DB.prepare("SELECT private FROM works WHERE id = ?").bind(workId).first();
  if (!row) return false;
  if (!Number(row.private)) return true;
  return await canSeePrivate(env, request);
}

/* ══════════════════════════════════════════════════════════════
   入口
   ══════════════════════════════════════════════════════════════ */

/* 规范域名 —— 只保留 www 这一个入口。
   workers.dev 是 Cloudflare 自动分配的共享托管域名，搜索引擎也会抓它，
   结果同一份内容出现两个搜索结果、权重被分散
   （GSC 实测两个都已「已编入索引」）。
   全部 301 永久重定向到 www，权重集中、用户也只看到一个地址。

   ⚠ 必须是 301（永久）不是 302：302 是临时的，搜索引擎会继续把两个地址
      都当作有效入口，等于没做。
   ⚠ 改 hostname 时要保留 path 和 query，否则 /pvz/pvz-portable、
      /feed.xml 这类深层链接会全部 404。 */
const CANON_HOST = "www.zfsnnb.dpdns.org";
const WORKERS_HOST = "zfsn.zfsn114514.workers.dev";

/* ══════════════════════════════════════════════════════════════
   本地 AI 网关：同源代理
   ───────────────────────────────────────────────────────────────
   浏览器直连 ai.zfsmb.dpdns.org 时，网关写的 zfsn_ai_sid 属于第三方
   Cookie：手机 Safari / 微信内置浏览器不会存，也不会回传，登录后仍是
   “未认证”。这里把网关的所有接口映射到站点自己的 /api/ai/gw/*，
   由 Worker 服务端转发，Cookie 全程第一方，SSE 也原样流式透传。
   ══════════════════════════════════════════════════════════════ */
const AI_GW_PREFIX = "/api/ai/gw";
const AI_GW_COOKIE = "zfsn_ai_sid";

function pickCookie(raw) {
  const keep = String(raw || "").split(/;/).filter(function (part) {
    return part.trim().indexOf(AI_GW_COOKIE + "=") === 0;
  });
  return keep.join(";").trim();
}

async function proxyAiGateway(request, env, url, p) {
  let settings = null;
  try { settings = await readAISettings(env); } catch (_) { settings = null; }
  const hubUrl = settings && settings.hubUrl ? String(settings.hubUrl).trim() : "";
  if (!hubUrl) return L.fail("管理员还没有配置本地 AI 网关地址", 503);
  let base;
  try { base = new URL(hubUrl); } catch (_) { return L.fail("网关地址无效", 503); }
  const sub = p.slice(AI_GW_PREFIX.length) || "/";
  if (sub.indexOf("/") !== 0) return L.fail("网关路径无效", 400);
  const target = base.origin + base.pathname.replace(/\/+$/, "") + sub + url.search;

  const headers = new Headers();
  ["content-type", "accept", "range"].forEach(function (name) {
    const v = request.headers.get(name);
    if (v) headers.set(name, v);
  });
  const cookie = pickCookie(request.headers.get("cookie"));
  if (cookie) headers.set("cookie", cookie);
  // 网关按 Origin 判来源，服务端补上本站地址（浏览器代理请求同源，没有 Origin）
  headers.set("origin", url.origin);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

  let up;
  try {
    up = await fetch(target, {
      method: request.method,
      headers: headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });
  } catch (e) {
    return L.fail("连不上本地 AI 网关：" + ((e && e.message) || "网络错误"), 502);
  }

  const out = new Headers();
  ["content-type", "cache-control", "content-disposition", "location", "x-content-type-options", "accept-ranges", "content-range"].forEach(function (name) {
    const v = up.headers.get(name);
    if (v) out.set(name, v);
  });
  const cookies = up.headers.getSetCookie ? up.headers.getSetCookie() : [];
  if (!cookies.length) {
    const single = up.headers.get("set-cookie");
    if (single) cookies.push(single);
  }
  cookies.filter(function (c) { return c.indexOf(AI_GW_COOKIE + "=") === 0; }).forEach(function (c) {
    out.append("set-cookie", c);
  });
  return new Response(up.body, { status: up.status, statusText: up.statusText, headers: out });
}

const THEMES = ["classic", "cyberpunk", "nightcity", "deepdive", "eldenring", "blockcraft", "galaxy", "sakura"];
/* 首页要 302 到「后台当前主题」对应的页面。设置存在 D1 的 config 表，
   每次访问都查一次会白白多一次 D1 读 —— 实例内缓存 60 秒足够，
   管理后台改主题后最多 1 分钟生效。
   缓存挂在 DB 对象上（WeakMap）：同一实例本来就是同一个 DB，
   这样本地 dev 预置的假 DB 与真实 D1 也不会互相串味。 */
const themeCache = new WeakMap();
async function siteTheme(env) {
  const now = Date.now();
  const hit = env.DB && themeCache.get(env.DB);
  if (hit && now - hit.ts < 60000) return hit.value;
  let theme = "classic";
  try {
    const row = await env.DB.prepare("SELECT v FROM config WHERE k = 'appearance'").first();
    if (row) {
      const saved = JSON.parse(row.v);
      const t = saved && saved.settings && saved.settings.theme;
      if (THEMES.includes(t)) theme = t;
    }
  } catch (_) { /* 读不到就用经典主题，首页永远有兜底 */ }
  if (env.DB) themeCache.set(env.DB, { value: theme, ts: now });
  return theme;
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;

    // 共享托管域名 → 规范域名，301。放在所有路由之前（连 /api/ 也一样）。
    if (url.hostname === WORKERS_HOST) {
      url.hostname = CANON_HOST;
      return Response.redirect(url.toString(), 301);
    }

    // ZFVoice 镜像控制平面反向代理：客户端登录/注册/游客走 /v1/*（镜像契约）。
    // 镜像的 workers.dev 域名在部分地区被 DNS 污染 + SNI 阻断，客户端直连
    // 会永远卡在登录页（表现是「发生未知错误」）；挂到本站域名后经服务
    // 绑定直达镜像 Worker，不再依赖 workers.dev 的解析结果。
    // 注意保持原始路径与请求体原样透传，镜像按自己的契约处理鉴权与限流。
    if (p.indexOf("/v1/") === 0) {
      if (!env.CONTROL_PLANE) return L.fail("控制平面代理尚未部署，请联系管理员", 503);
      return await env.CONTROL_PLANE.fetch(request);
    }

    try {
      /* 本地 AI 网关同源代理：/api/ai/gw/* → 管理员配置的网关地址。
         手机浏览器会把 ai.xxx 域上的会话 Cookie 当第三方 Cookie 拦掉，
         走到站点自己域名下后，网关会话就变成第一方 Cookie，登录状态才稳。 */
      if (p.indexOf("/api/ai/gw") === 0) return await proxyAiGateway(request, env, url, p);
      if (p.indexOf("/api/") === 0) {
        /* 游戏战绩 / PK：打字和扫雷共用一套身份与榜单；未命中返回 null。 */
        const gameRes = await handleGameAPI(request, env, ctx, url);
        if (gameRes) return gameRes;
        /* ZF ASMR 多人房间：目录 / 创建 / WebSocket 加入 / 踢人 / 关闭（#7）。 */
        const asmrRes = await handleAsmrAPI(request, env, ctx, url);
        if (asmrRes) return asmrRes;
        /* ZF ASMR 后台内容管理（CMS）：公开配置 / 场景图、管理员配置接口；未命中返回 null。 */
        const asmrCmsRes = await handleAsmrCms(request, env, ctx, url);
        if (asmrCmsRes) return asmrCmsRes;
        /* ZF ASMR 音频上传 / 归类（#6）：库、我的上传、文件、管理接口；未命中返回 null。 */
        const asmrMediaRes = await handleAsmrMedia(request, env, ctx, url);
        if (asmrMediaRes) return asmrMediaRes;
        /* 公共画板：一块板、所有人共享。WebSocket 升级后交给 BoardDO，
           增量补丁在那里合并并广播给其他在线的人。 */
        if (p === "/api/board/ws") {
          if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
            return L.fail("画板同步需要 WebSocket 连接", 426);
          }
          if (!env.BOARD) return L.fail("画板同步服务尚未部署，请先在 wrangler.toml 添加 BOARD 绑定与迁移", 503);
          const boardId = env.BOARD.idFromName("main");
          return await env.BOARD.get(boardId).fetch(request);
        }
        /* 画板健康检查：记录数、在线连接数、同步计数（排障用，不含内容） */
        if (p === "/api/board/stats") {
          if (!env.BOARD) return L.fail("画板同步服务尚未部署", 503);
          const boardId = env.BOARD.idFromName("main");
          return await env.BOARD.get(boardId).fetch(new Request("https://board.internal/stats"));
        }
        /* 清空公共画板：破坏性操作，必须带有效的管理员令牌 */
        if (p === "/api/admin/board/reset" && request.method === "POST") {
          if (!env.BOARD) return L.fail("画板同步服务尚未部署", 503);
          if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("需要管理员登录", 401);
          const boardId = env.BOARD.idFromName("main");
          const res = await env.BOARD.get(boardId).fetch(new Request("https://board.internal/reset", { method: "POST" }));
          const body = await res.json();
          return L.ok({ cleared: body.cleared || 0 });
        }
        // ZF语音房间 WebSocket：直接转给对应频道的 Durable Object。
        // 房间状态、成员广播、信令中继、踢人禁言全在 Worker 里，用户电脑无需跑服务。
        const roomMatch = p.match(/^\/api\/voice\/room\/([^/]+)\/ws$/);
        if (roomMatch && (request.headers.get("Upgrade") || "").toLowerCase() === "websocket") {
          if (!env.VOICE_ROOM) return L.fail("房间状态服务尚未部署，请先在 wrangler.toml 添加 Durable Object 绑定与迁移", 503);
          const channelId = decodeURIComponent(roomMatch[1]);
          // 原始票据字符串必须保留：verifyRoomTicket 返回的是声明对象，
          // 直接把对象塞回 URL 会序列化成 "[object Object]"，DO 校验必然 401。
          const rawTicket = url.searchParams.get("ticket") || "";
          console.log("[tkdbg][WK] ticketLen=", String(url.searchParams.get("ticket") || "").length,
            "channelId=", channelId, "rawUrl=", request.url.slice(0, 180));
          // 官方文档建议：升级请求先在 Worker 里校验，无效请求不要转发给 DO，
          // 否则会为攻击者连发垃圾 WebSocket 付费。DO 内部仍会再校验一次（纵深防御）。
          let ticket = await verifyRoomTicket(env, rawTicket, channelId);
          if (!ticket) {
            // 本地客户端可只带 Bearer 互信 JWT：在边缘换成短期房间票据再转发 DO，
            // DO 内的成员/消息信令逻辑保持不变。
            const jwtUser = await userFromTrustJwt(env, request);
            if (!jwtUser) return L.fail("房间票据无效或已过期，请重新进入频道", 401);
            ticket = await signRoomTicket(env, {
              /* c 必须带上：DO 侧 verifyRoomTicket(env, ticket, channel) 会校验
                 body.c === 频道号，缺这一项会被判成「票据不属于本频道」直接 4401。
                 浏览器走 /join 拿到的票据本来就带 c，所以只有本地客户端这条
                 Bearer 互信通道会踩到。 */
              c: channelId,
              u: jwtUser.id,
              n: jwtUser.display_name,
              r: jwtUser.role,
              color: jwtUser.avatar_color,
              avatarUrl: jwtUser.avatar_ref ? "/api/voice/avatars/" + encodeURIComponent(jwtUser.id) : null
            });
          }
          const doId = env.VOICE_ROOM.idFromName("zf-voice:" + channelId);
          const toDO = new URL(request.url);
          toDO.searchParams.set("channel", channelId);
          toDO.searchParams.set("ticket",
            typeof ticket === "string" ? ticket : rawTicket);
          return await env.VOICE_ROOM.get(doId).fetch(new Request(toDO.toString(), request));
        }
        // 内部同步端点（HMAC 鉴权），独立于 /api/voice/*。
        if (p.indexOf("/api/internal/sync/") === 0) {
          const syncRes = await handleSyncAPI(request, env, ctx, url);
          if (syncRes) return syncRes;
        }
        // 直播模块（开播 / 列表 / 观众令牌 / 结束）。
        if (p.indexOf("/api/voice/live") === 0) {
          const liveRes = await handleLiveAPI(request, env, ctx, url);
          if (liveRes) return liveRes;
        }
        if (p.indexOf("/api/voice/") === 0) {
          // 实时 / 频道 / 管理接口优先，未命中才回落到阶段 2 的账号接口。
          const rtRes = await handleVoiceRealtime(request, env, ctx, url);
          if (rtRes) return rtRes;
          const voiceRes = await handleVoiceAPI(request, env, ctx, url);
          if (voiceRes) return voiceRes;
        }
        const res = await handleAPI(request, env, ctx, url);
        if (res) return res;
        return L.fail("接口不存在", 404);
      }
      if (p.indexOf("/media/site-avatars/") === 0) {
    const avatarRow = await env.DB.prepare("SELECT * FROM site_avatars WHERE path = ?")
      .bind(decodeURIComponent(p.replace(/^\/+/, ""))).first();
    if (!avatarRow) return new Response("Not Found", { status: 404 });
  }
  if (p.indexOf("/media/gallery/") === 0) {
        const photoRow = await env.DB.prepare("SELECT * FROM gallery_photos WHERE path = ?")
          .bind(decodeURIComponent(p.replace(/^\/+/, ""))).first();
        if (photoRow && !(await photoAccessible(env, request, photoRow.id, canSeePrivate))) {
          return new Response("Not Found", { status: 404 });
        }
      }
      if (p.indexOf("/media/") === 0) return await handleMedia(request, env, url);
      // RSS 订阅源。放在 Worker 而不是静态文件：
      // 作品是存在 D1 里、可以随时在后台增删的，静态 feed 一发布就过期了。
      // 由 Worker 每次现读 D1 生成，新作品立刻能被订阅者看到。
      if (p === "/feed.xml" || p === "/rss.xml") return await serveFeed(request, env, url);
      // /voice/login：独立的登录页地址。复用同一份 voice/index.html
      // （前端按 location.pathname 切视图），好处是 /voice 只管应用本体，
      // 已登录时刷新 /voice 永远不会再闪一下登录页再跳回来。
      if (p === "/voice/login" || p === "/voice/login/") {
        const to = new URL(request.url);
        // ⚠ 取 `/voice/` 而不是 `/voice/index.html`：静态资源层对 index.html
        // 会 307 到目录地址，用后者会把用户又弹回 /voice，登录页路径就丢了。
        to.pathname = "/voice/";
        return await serveAsset(new Request(to.toString(), request), env, p);
      }
      return await serveAsset(request, env, p);
    } catch (e) {
      // 兜底：接口崩了也别把整站拖成 500，静态资源照常返回
      console.error("[worker] %s %s -> %s", request.method, p, e && e.stack ? e.stack : e);
      if (p.indexOf("/api/") === 0 || p.indexOf("/media/") === 0) {
        return L.fail("服务异常：" + ((e && e.message) || "unknown"), 500);
      }
      return notFound();
    }
  }
};

/* ══════════════════════════════════════════════════════════════
   静态资源
   ══════════════════════════════════════════════════════════════ */

function notFound() {
  return new Response("Not Found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

/**
 * 发静态资源。
 *
 * ⚠ 本函数**只在请求被 wrangler.toml 的 `assets.run_worker_first` 命中时
 *   才会被走到**（目前是那几个 HTML 页面）。其余路径由 CF 静态资源层
 *   直接返回，压根不进 Worker。
 *
 * 一件事：**缺失资源必须回 404，不能冒泡成 500。**
 *    旧代码在 catch 里又调了一次 env.ASSETS.fetch(request)，第二次照样抛，
 *    异常逃出 fetch()，客户端收到 500。PageSpeed 抓 /llms.txt 报的就是这个
 *    （HTTP 500），「智能体浏览器」这项直接被判不合格。对搜索引擎来说 500
 *    还会被当成站点有错误，比正常的 404 伤害大得多。
 *
 * 关于 ASSETS 绑定的 index.html 映射：
 *   `/` → index.html、无扩展名 → `x.html` 这类补全**由 CF 静态资源层负责**，
 *   即使请求改走 Worker 也照样生效（前提是 `[assets] binding = "ASSETS"`
 *   已配置，见 wrangler.toml）。**不要在这里手动补全** ——
 *   2026-10-05 曾为此写了 assetWithIndexHtml()，结果掩盖了真正的根因：
 *   当时缺的是 assets binding，env.ASSETS 是 undefined，补全代码无论怎么写
 *   都只会走进 catch。三次修补全部无效，根因就在配置里那一行。
 *
 * 关于图片长缓存：那个**不在这里做**。图片/CSS/JS 走静态层直出，
 * 在这里设 Cache-Control 是无效的；真正的规则写在仓库根目录的 `_headers`。
 * ⚠ 且**不要**为此把 run_worker_first 改成全局 true —— 实测全局开会让
 *   `_headers` 整体失效，图片缓存从 30 天退回 max-age=0（见 wrangler.toml 注释）。
 *
 * 关于图片格式协商：也**不在 Worker 做**。曾试过把 .jpg/.png 换成
 * 同名 .webp，但图片路径散落在 index.html、bili_videos.json、
 * xbox_games.json、steam_games.json 和 D1 的作品记录里（后台可编辑），
 * 换扩展名会让这些引用直接 404。现在改为离线「原地压缩、保留扩展名」。
 */
async function serveAsset(request, env, p) {
  try {
    return await env.ASSETS.fetch(request);
  } catch (e) {
    /* ASSETS 找不到文件时**可能抛异常，也可能返回 404 Response**
     * （两种行为都出现过，取决于运行版本）。抛了就转成 404，
     * 绝不冒泡成 500。 */
    console.warn("[assets] 未命中: %s (%s)", p, (e && e.message) || e);
    return notFound();
  }
}

/* ══════════════════════════════════════════════════════════════
   /feed.xml —— RSS 2.0 订阅源
   ══════════════════════════════════════════════════════════════ */

/** RSS 里所有文本都要转义（含引号，属性里要用） */
function xmlEsc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * 生成作品 RSS。
 *
 * 为什么值得做：站点是单页应用（hash 路由 `#work/<id>`），
 * 搜索引擎抓不到、也没有「新作品」的通知渠道。
 * RSS 给订阅者（人 + 部分聚合器）一个「有新作品了」的推送口。
 *
 * ⚠ 关于 hash 路由的取舍：
 *   RSS 的 <link> 必须是可被聚合器打开的完整 URL。这里给的是
 *   `https://<host>/#work/<id>` —— 浏览器打开能正确落到详情页。
 *   严格说 hash 后面的部分不会发给服务器，但对「人点开看」这个唯一用途
 *   来说没问题；真要 SEO 友好得改成 history 路由 + Worker 重写，
 *   那是更大的改动，不在本次范围。
 *
 * ⚠ <pubDate> 必须是 **RFC 822** 格式（`Wed, 02 Oct 2026 03:33:00 GMT`），
 *   不是 ISO 8601。用 toUTCString() 得到的就是 RFC 1123/822 兼容格式，
 *   别自己拼日期字符串。
 */
async function serveFeed(request, env, url) {
  const host = url.host;
  const origin = url.protocol + "//" + host;

  let items = [];
  try {
    const rs = await env.DB.prepare(
      "SELECT id, title, descr, cover, tag, ts, time FROM works " +
      // ⚠ 必须排除私密作品：RSS 是公开订阅源，把私密作品的标题
      //   和简介漏进去等于绕过 PIN。加字段时别忘了这里。
      "WHERE private = 0 ORDER BY ts DESC LIMIT 40"
    ).all();
    items = rs.results || [];
  } catch (e) {
    // D1 挂了也让 feed 可用（返回空列表），不要给订阅器一个 5xx
    console.error("[feed] 读库失败: %s", (e && e.message) || e);
  }

  const selfLink = origin + "/feed.xml";
  const now = new Date();

  // 频道级 pubDate 取最新一条作品的时间，没有就用当前时间
  const newest = items.length && Number(items[0].ts)
    ? new Date(Number(items[0].ts))
    : now;

  const lastBuild = (d) => {
    const t = Number(d.ts);
    if (t) return new Date(t).toUTCString();
    // ts 缺失时退回解析 time 字符串（"2026-10-02 03:33"）
    if (d.time) {
      const p = new Date(String(d.time).replace(" ", "T"));
      if (!isNaN(p.getTime())) return p.toUTCString();
    }
    return now.toUTCString();
  };

  const body = items.map(function (w) {
    const link = origin + "/#work/" + w.id;
    // 描述里带上封面图，聚合器（如 Feedly）能直接显示缩略图。
    // 宽度用 CSS 限制在 480，避免撑破阅读器版面。
    const descParts = [];
    if (w.cover) {
      descParts.push(
        '<p><img src="' + xmlEsc(origin + "/" + String(w.cover).replace(/^\/+/, "")) +
        '" alt="' + xmlEsc(w.title) + '" style="max-width:480px;height:auto"></p>'
      );
    }
    if (w.descr) descParts.push("<p>" + xmlEsc(w.descr) + "</p>");
    if (w.tag) descParts.push("<p>标签：" + xmlEsc(w.tag) + "</p>");
    descParts.push('<p><a href="' + xmlEsc(link) + '">查看作品详情 →</a></p>');

    return "    <item>\n" +
      "      <title>" + xmlEsc(w.title) + "</title>\n" +
      "      <link>" + xmlEsc(link) + "</link>\n" +
      // guid 用链接并标 isPermaLink=false：hash 路由下它不是"永久链接"的
      // 严格意义，但作为唯一标识是稳定的
      '      <guid isPermaLink="false">zfsn-work-' + xmlEsc(w.id) + "</guid>\n" +
      "      <pubDate>" + lastBuild(w) + "</pubDate>\n" +
      "      <description>" + xmlEsc(descParts.join("")) + "</description>\n" +
      "    </item>";
  }).join("\n");

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n' +
    "  <channel>\n" +
    "    <title>ZFSN 的作品</title>\n" +
    "    <link>" + xmlEsc(origin + "/") + "</link>\n" +
    "    <description>ZFSN 的作品更新 — 二次元插画 / 视觉创作</description>\n" +
    "    <language>zh-cn</language>\n" +
    "    <pubDate>" + newest.toUTCString() + "</pubDate>\n" +
    "    <lastBuildDate>" + now.toUTCString() + "</lastBuildDate>\n" +
    // atom:self 让聚合器知道 feed 的规范地址（很重要：站点有 www 和裸域两个入口）
    '    <atom:link href="' + xmlEsc(selfLink) + '" rel="self" type="application/rss+xml"/>\n' +
    "    <ttl>60</ttl>\n" +
    body + "\n" +
    "  </channel>\n" +
    "</rss>\n";

  return new Response(xml, {
    status: 200,
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      // 缓存 10 分钟：够新，又不会每次请求都打 D1。
      // 再加上 stale-while-revalidate，聚合器高频轮询时几乎零延迟。
      "cache-control": "public, max-age=600, stale-while-revalidate=1800",
      "x-content-type-options": "nosniff",
    },
  });
}

/* ══════════════════════════════════════════════════════════════
   /media/* —— KV 媒体
   ══════════════════════════════════════════════════════════════ */

async function handleMedia(request, env, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return L.fail("不支持的方法", 405);
  }
  const key = safeKey(url.pathname);
  if (!key) return L.fail("非法路径", 400);
  const res = await M.serveObject(request, env, key);
  if (!res) return new Response("Not Found", { status: 404 });
  return res;
}

/* ══════════════════════════════════════════════════════════════
   /api/* —— 全部接口
   ══════════════════════════════════════════════════════════════ */

export async function handleAPI(request, env, ctx, url) {
  const p = url.pathname;
  const method = request.method.toUpperCase();
  const ip = L.clientIP(request);
  const ua = request.headers.get("user-agent") || "";
  const tz = env.TZ_OFFSET;
  // 只在记录里没存轮数时才用得上（老的 config.json 平移记录）。
  // ⚠ 别往上调：Workers 硬上限 100000，超了 PBKDF2 直接抛错。
  // 这里**故意不 clamp** —— 静默夹到上限只会让校验失败，
  // 用户看到"密码错误"却不知道是轮数问题。宁可让 L.verifyPassword
  // 抛出明确的错误信息，由登录接口转达。
  const ITER = Number(env.PBKDF2_ITERATIONS) || L.PBKDF2_DEFAULT_ITERATIONS;

  /* AI 后端配置（/api/admin/ai-settings、/api/ai/settings）。
     放在最前面：桥接接口没有管理员会话，必须走自己的密钥校验。 */
  const aiRes = await handleAISettings(request, env, ctx, url);
  if (aiRes) return aiRes;

  const galleryRes = await handleGalleryAPI(request, env, ctx, url, canSeePrivate);
  if (galleryRes) return galleryRes;
  const avatarRes = await handleSiteAvatarsAPI(request, env, ctx, url);
  if (avatarRes) return avatarRes;
  const aiActionRes = await handleAISiteAction(request, env, url);
  if (aiActionRes) return aiActionRes;

  /* ══ 访问统计（第一方，无 cookie、无第三方脚本）═══════════════
   *
   * 隐私取舍（写清楚，免得以后自己都怀疑）：
   *   · 不存原始 IP。存的是 SHA-256(ip + ua + 日期 + salt) 的前 32 位。
   *     它当天内能用来去重（算 UV），跨天无法把两条记录关联到同一个人，
   *     也无法逆推出原始 IP。
   *   · 不存 cookie、不存完整 UA。
   *   · 因此不需要 cookie 同意弹窗。
   *
   * path 由前端上报，但**必须白名单校验** —— 否则任何人可以往库里
   * 塞任意字符串，表会被撑爆，统计也会被污染。
   */
  if (p === "/api/pv" && method === "POST") {
    // 上报频率限制放很宽：正常用户一次会话只报几次，
    // 但被脚本刷时这层能挡住绝大多数无脑循环。
    if (!(await L.rateAllow(env, "pv:" + ip, 60, 60 * 1000))) {
      return L.ok({ counted: false });   // 静默丢弃，不报错打扰用户
    }

    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.ok({ counted: false }); }

    const ALLOWED = ["home", "works", "work", "gallery", "apps", "bili", "steam", "guest"];
    const view = ALLOWED.indexOf(String(body.view || "")) >= 0 ? String(body.view) : "home";

    // 作品页额外记 work_id（只接受合法 ID 格式，防止注入奇怪字符串）
    let workId = "";
    if (view === "work") {
      const wid = String(body.workId || "");
      if (/^[a-f0-9]{8,32}$/i.test(wid)) workId = wid;
    }

    const ts = L.now();
    const d = new Date(ts + (Number(tz) || 0) * 3600 * 1000);
    const day = d.toISOString().slice(0, 10);   // 按站点时区的 'YYYY-MM-DD'

    // 访客指纹。salt 复用 PBKDF2 的配置值没意义（那是密码用的），
    // 这里用固定串 + 站点标识即可 —— 目的只是"当天去重"，不是安全用途。
    const raw = ip + "|" + ua + "|" + day + "|zfsn-pv-v1";
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    const vhash = L.bytesToHex(new Uint8Array(buf)).slice(0, 32);

    // 注意：这几步放在 waitUntil 里，让上报请求尽快返回，
    // 不占用用户可感知的等待时间。统计迟到几百毫秒完全无所谓。
    const work = (async () => {
      try {
        // PV：upsert 递增
        await env.DB.prepare(
          "INSERT INTO pageviews (day, path, views, visitors) VALUES (?, ?, 1, 0) " +
          "ON CONFLICT(day, path) DO UPDATE SET views = views + 1"
        ).bind(day, view).run();

        // UV：当天该指纹第一次出现才 +1。
        // INSERT OR IGNORE 的 changes 为 0 就说明已存在 → 不是新访客。
        const ins = await env.DB.prepare(
          "INSERT OR IGNORE INTO pv_visitors (day, hash) VALUES (?, ?)"
        ).bind(day, vhash).run();
        const isNew = ins.meta && ins.meta.changes > 0;
        if (isNew) {
          await env.DB.prepare(
            "UPDATE pageviews SET visitors = visitors + 1 WHERE day = ? AND path = ?"
          ).bind(day, view).run();
        }

        // 作品累计浏览
        if (workId) {
          await env.DB.prepare(
            "INSERT INTO work_views (work_id, views) VALUES (?, 1) " +
            "ON CONFLICT(work_id) DO UPDATE SET views = views + 1"
          ).bind(workId).run();
        }
      } catch (e) {
        console.error("[pv] 写入失败: %s", (e && e.message) || e);
      }
    })();

    if (ctx && ctx.waitUntil) ctx.waitUntil(work);
    return L.ok({ counted: true });
  }

  /* 统计概览（仅管理员可见）—— 后台「访问统计」标签页用 */
  if (p === "/api/stats" && method === "GET") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }

    const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365);

    const total = await env.DB.prepare(
      "SELECT COALESCE(SUM(views),0) AS views, COALESCE(SUM(visitors),0) AS visitors FROM pageviews"
    ).first();

    const daily = await env.DB.prepare(
      "SELECT day, SUM(views) AS views, SUM(visitors) AS visitors " +
      "FROM pageviews GROUP BY day ORDER BY day DESC LIMIT ?"
    ).bind(days).all();

    const byPath = await env.DB.prepare(
      "SELECT path, SUM(views) AS views FROM pageviews GROUP BY path ORDER BY views DESC"
    ).all();

    // 作品排行：联表取标题，没有浏览记录的也要显示（LEFT JOIN，views 为 0）
    // ⚠ 排除私密作品：/api/stats 是公开接口，标题漏出来就等于绕过了 PIN
    const topWorks = await env.DB.prepare(
      "SELECT w.id, w.title, COALESCE(v.views,0) AS views " +
      "FROM works w LEFT JOIN work_views v ON v.work_id = w.id " +
      "WHERE w.private = 0 " +
      "ORDER BY views DESC, w.ts DESC LIMIT 20"
    ).all();

    return L.ok({
      total: { views: Number(total && total.views) || 0, visitors: Number(total && total.visitors) || 0 },
      daily: (daily.results || []).reverse(),   // 按时间正序给前端画图
      byPath: byPath.results || [],
      topWorks: topWorks.results || [],
    });
  }

  /* ══ 「关于我」══
   *
   * 存在 D1 的 config 表里（k='about'），跟密码记录同一张表 ——
   * 只有一条记录、没有查询需求，为它单开一张表不值得。
   *
   * 为什么不像留言那样存 IP/UA：这是一段由站长自己维护的静态文案，
   * 不是用户产出内容，没有溯源需求。
   *
   * 公开读不鉴权：它本来就要显示在首页给所有人看。
   */
  if (p === "/api/about" && method === "GET") {
    const row = await env.DB.prepare("SELECT v FROM config WHERE k = 'about'").first();
    let data = { text: "", updated: "" };
    if (row) {
      try { data = Object.assign(data, JSON.parse(row.v)); } catch (_) { /* 脏数据当空处理 */ }
    }
    return L.ok({
      text: String(data.text || ""),
      // 展示用：没填过就是空串，前端据此决定要不要显示这一块
      has_content: !!(data.text && String(data.text).trim()),
      updated: String(data.updated || "")
    });
  }

  if (p === "/api/admin/about" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let body;
    try { body = await L.readJSON(request, 64 * 1024); } catch (_) { return L.fail("请求体格式错误"); }

    // 保留换行（前端用 white-space:pre-wrap 渲染），所以不能走 L.clean ——
    // 它会把 \n \r 一起当控制字符清掉。这里只挡其它控制字符。
    const raw = String(body.text == null ? "" : body.text);
    const text = raw
      .replace(/\r\n?/g, "\n")                  // 统一换行符
      .replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F]/g, "")  // 除 \n 外的控制字符
      .slice(0, ABOUT_MAX);

    const updated = L.stamp(L.now(), tz);
    await env.DB.prepare(
      "INSERT INTO config (k, v) VALUES ('about', ?) " +
      "ON CONFLICT(k) DO UPDATE SET v = excluded.v"
    ).bind(JSON.stringify({ text, updated })).run();

    return L.ok({ text, has_content: !!text.trim(), updated });
  }

  if (p === "/api/appearance" && method === "GET") {
    const row = await env.DB.prepare("SELECT v FROM config WHERE k = 'appearance'").first();
    let settings = appearanceDefaults(), updated = "";
    if (row) {
      try {
        const saved = JSON.parse(row.v);
        settings = validateAppearance(saved.settings);
        updated = String(saved.updated || "");
      } catch (_) { /* Invalid saved settings fall back to the classic theme. */ }
    }
    return L.ok({ settings, updated });
  }

  if (p === "/api/admin/appearance" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("未登录或会话已过期", 401);
    let settings;
    /* 上限 32KB：按主题背景给七套主题各存图/视频地址，4096 已经不够用。 */
    try { settings = validateAppearance(await L.readJSON(request, 32768)); }
    catch (error) { return L.fail(error.tooBig ? "外观设置内容过大" : "外观设置格式错误，请检查主题、颜色和站点选项", error.tooBig ? 413 : 400); }
    const updated = L.stamp(L.now(), tz);
    await env.DB.prepare("INSERT INTO config (k, v) VALUES ('appearance', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v")
      .bind(JSON.stringify({ settings, updated })).run();
    return L.ok({ settings, updated });
  }

  /* ── 健康检查（前端靠它探测后端在不在）───────────────────── */
  if (p === "/api/health" && method === "GET") {
    return L.ok({
      service: "ZFSN site backend",
      runtime: "cloudflare-workers",
      time: L.stamp(L.now(), tz),
      uptime: "0s",
      node: "workers",
      colo: (request.cf && request.cf.colo) || ""
    });
  }

  /* ── 归属地 ──────────────────────────────────────────────── */
  if (p === "/api/geo" && method === "GET") {
    return L.json(await L.lookupGeo(request, env));
  }

  /* ── 当前身份：站点评论 / 留言表单据此锁定名字与头像 ──────────
     复用 ZF语音 的登录 Cookie（HttpOnly、同源），只回公开字段，
     没登录就返回 user: null，前端照旧让访客自己填名字。 */
  if (p === "/api/me" && method === "GET") {
    const row = await currentUser(env, request).catch(() => null);
    if (!row) return L.ok({ user: null });
    const u = publicUser(row);
    return L.ok({
      user: {
        id: u.id,
        name: u.displayName || u.username || "",
        username: u.username || "",
        role: u.role || "user",
        avatar: u.avatarUrl || "",
        avatarColor: u.avatarColor || ""
      }
    });
  }

  /* ══ 留言 ══ */

  // Turnstile sitekey 下发：前端据此决定是否渲染人机验证 widget。
  // 未配置 siteKey 时返回空串，前端整体跳过，零开销。
  if (p === "/api/turnstile" && method === "GET") {
    return L.ok({ siteKey: env.TURNSTILE_SITE_KEY || "" });
  }

  if (p === "/api/messages" && method === "GET") {
    const limit = Math.min(Number(url.searchParams.get("limit")) || 200, 500);
    const rs = await env.DB.prepare(
      "SELECT * FROM messages WHERE deleted = 0 ORDER BY ts DESC LIMIT ?"
    ).bind(limit).all();
    const cnt = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM messages WHERE deleted = 0"
    ).first();
    return L.ok({
      count: cnt ? cnt.c : 0,
      items: (rs.results || []).map(rowToMessage)
    });
  }

  if (p === "/api/messages" && method === "POST") {
    let body;
    try {
      body = await L.readJSON(request, MSG_BODY_LIMIT);
    } catch (e) {
      return L.fail(
        e.tooBig
          ? "留言+附件总大小超过上限（" + L.humanSize(MSG_BODY_LIMIT) + "），请压缩或减少图片"
          : "请求体格式错误",
        e.tooBig ? 413 : 400
      );
    }

    /* 已登录（ZF语音）的用户：名字和头像一律用账号身份，前端表单只展示不可编辑，
       这里再做一次兜底，避免有人绕过前端自己填别人的名字。 */
    const me = await currentUser(env, request).catch(() => null);
    const mePub = me ? publicUser(me) : null;
    let name = L.clean(body.name, MAX_NAME);
    let avatar = "";
    if (mePub) {
      name = L.clean(mePub.displayName || mePub.username || "", MAX_NAME) || name;
      avatar = mePub.avatarUrl || "";
    }
    const text = L.clean(body.text, MAX_TEXT);
    if (!name) return L.fail("请填写名字");
    if (!text) return L.fail("请填写留言内容");

    // Turnstile 人机校验：配置了 TURNSTILE_SECRET_KEY 才启用；
    // 本地开发 / 未配置时自动跳过，前端也拿不到 siteKey 不会渲染 widget。
    if (env.TURNSTILE_SECRET_KEY) {
      const human = await L.verifyTurnstile(env.TURNSTILE_SECRET_KEY, body.turnstile, ip);
      if (!human) return L.fail("人机验证未通过，请刷新验证后重新发布", 403);
    }

    // 每个 IP 每分钟最多 3 条
    if (!(await L.rateAllow(env, "msg:" + ip, 3, 60 * 1000))) {
      return L.fail("发言太快了，请稍等一分钟", 429);
    }

    const geo = await L.lookupGeo(request, env);
    const id = L.randomHex(8);
    const ts = L.now();

    const images = [];
    const voices = [];
    const inImg = Array.isArray(body.images) ? body.images : [];
    const inVoi = Array.isArray(body.voices) ? body.voices : [];

    for (let i = 0; i < Math.min(inImg.length, MSG_MAX_IMAGES); i++) {
      const dec = M.decodeDataUrl(inImg[i]);
      if (!dec || !dec.buf || dec.buf.length > MSG_IMG_LIMIT) continue;
      const ext = M.sniffImage(dec.buf);
      if (!ext) continue;
      const fname = String(i) + ext;
      try {
        await M.putObject(env, msgKey(id, fname), dec.buf, M.mimeOf(fname));
        images.push("/api/media/messages/" + id + "/" + fname);
      } catch (_) { /* 单张失败不影响其它 */ }
    }

    for (let i = 0; i < Math.min(inVoi.length, MSG_MAX_VOICES); i++) {
      const v = inVoi[i];
      // 兼容两种形态：字符串 dataURL，或 { dataUrl | data, duration }。
      // （前端以前发的是 dataUrl 字段，这里只读 data 会整条丢掉录音。）
      const raw = typeof v === "string"
        ? v
        : ((v && (v.dataUrl || v.data || v.src)) || "");
      const dec = M.decodeDataUrl(raw);
      if (!dec || !dec.buf || !dec.buf.length || dec.buf.length > MSG_VOICE_LIMIT) continue;
      const sniffed = M.sniffAudio(dec.buf);
      // 认不出容器时兜底：只有客户端自己声明的就是 audio/* 才放行。
      // 图片那边是认不出直接拒；录音这里留一点余地 —— 各家浏览器的
      // MediaRecorder 容器不同（Chrome/Firefox=webm|ogg，Safari=mp4），
      // 但都不能让任意字节冒充"录音"存进 KV。
      if (!sniffed && !/^audio\//i.test(dec.type || "")) continue;
      const ext = sniffed || ".webm";
      const fname = "v" + i + ext;
      const duration = (v && typeof v === "object" && Number(v.duration)) || 0;
      try {
        // 录音一律按音频 MIME 存（.webm 要 audio/webm 而不是 video/webm）
        await M.putObject(env, msgKey(id, fname), dec.buf, M.audioMimeOf(ext));
        voices.push({ url: "/api/media/messages/" + id + "/" + fname, duration });
      } catch (_) { /* 单条失败不影响其它 */ }
    }

    await env.DB.prepare(
      "INSERT INTO messages (id, name, text, avatar, ts, time, ip, geo, ua, images, voices, deleted) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
    ).bind(
      id, name, text, avatar, ts, L.stamp(ts, tz), ip,
      JSON.stringify(L.geoFields(geo)), L.clean(ua, 160),
      JSON.stringify(images), JSON.stringify(voices)
    ).run();

    // 安全上限：最多保留 5000 条
    await env.DB.prepare(
      "DELETE FROM messages WHERE id IN (" +
      "  SELECT id FROM messages ORDER BY ts DESC LIMIT -1 OFFSET ?" +
      ")"
    ).bind(MESSAGE_KEEP).run();

    if (ctx && ctx.waitUntil) ctx.waitUntil(L.rateClean(env));

    const item = {
      id, name, text, avatar, ts, time: L.stamp(ts, tz), ip,
      geo: L.geoFields(geo), ua: L.clean(ua, 160),
      images, voices, deleted: false
    };
    return L.ok({ item });
  }

  // 删除留言（管理员）
  let m = new RegExp("^/api/messages/(" + ID_RE + ")$").exec(p);
  if (m && (method === "DELETE" || method === "POST")) {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    const id = m[1];
    const row = await env.DB.prepare("SELECT id FROM messages WHERE id = ?").bind(id).first();
    if (!row) return L.fail("留言不存在", 404);
    await env.DB.prepare("DELETE FROM messages WHERE id = ?").bind(id).run();
    // 附件一并清掉，避免 KV 里留孤儿键。
    // 分片键 <key>!N 与清单键 <key> 同前缀，一次 list 就能全捞出来。
    if (ctx && ctx.waitUntil) {
      ctx.waitUntil(M.listMedia(env, "msg/" + id + "/").then((keys) => M.deleteMedia(env, keys)));
    }
    return L.ok({ id });
  }

  // 留言附件
  m = new RegExp("^/api/media/messages/(" + ID_RE + ")/([\\w.\\-]+)$").exec(p);
  if (m && (method === "GET" || method === "HEAD")) {
    const res = await M.serveObject(request, env, msgKey(m[1], m[2]));
    if (!res) return new Response("Not Found", { status: 404 });
    return res;
  }

  /* ══ 作品 ══ */

  if (p === "/api/works" && method === "GET") {
    /* ⚠ 访客只拿 private = 0。
     *   私密作品绝不能出现在这个公开列表里 —— 只靠前端隐藏的话，
     *   任何人打开 F12 就能读到全部标题和图片地址，PIN 形同虚设。
     *   管理员（带有效 x-admin-token）拿全量，后台才能编辑私密作品。 */
    const isAdmin = await L.checkToken(env, L.adminTokenOf(request));
    const rs = await env.DB.prepare(
      "SELECT w.*, " +
      "  (SELECT COUNT(*) FROM likes l WHERE l.work_id = w.id) AS like_count, " +
      "  (SELECT COUNT(*) FROM comments c WHERE c.work_id = w.id) AS comment_count " +
      "FROM works w " + (isAdmin ? "" : "WHERE w.private = 0 ") +
      "ORDER BY w.ord ASC, w.ts DESC"
    ).all();
    const items = (rs.results || []).map(rowToWork);
    return L.ok({ count: items.length, items, admin: isAdmin });
  }

  /* 私密作品的「存在性」查询：只回布尔，不泄露数量、标题、封面。
   * 前端据此决定要不要显示文件夹入口 —— 没有私密作品时不留个空文件夹。 */
  if (p === "/api/private/meta" && method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS c FROM works WHERE private = 1").first();
    const has = !!(row && Number(row.c) > 0);
    let unlocked = false;
    let length = PIN_DEFAULT_LENGTH;
    if (has) {
      try {
        const rec = await getPinRecord(env);
        length = pinLengthOf(rec);
        unlocked = await verifyPinToken(env, request);
      } catch (_) { unlocked = false; }
    }
    return L.ok({ has, unlocked, length });
  }

  /* 私密作品列表：必须带解锁票（或管理员身份）才能拿到 */
  if (p === "/api/private/works" && method === "GET") {
    if (!(await canSeePrivate(env, request))) {
      return L.fail("需要先输入 PIN 解锁", 401);
    }
    const rs = await env.DB.prepare(
      "SELECT w.*, " +
      "  (SELECT COUNT(*) FROM likes l WHERE l.work_id = w.id) AS like_count, " +
      "  (SELECT COUNT(*) FROM comments c WHERE c.work_id = w.id) AS comment_count " +
      "FROM works w WHERE w.private = 1 ORDER BY w.ord ASC, w.ts DESC"
    ).all();
    const items = (rs.results || []).map(rowToWork);
    return L.ok({ count: items.length, items });
  }

  /* 用 PIN 换解锁票。PIN 只在这里校验，前端永远拿不到正确值。 */
  if (p === "/api/private/unlock" && method === "POST") {
    if (!(await L.rateAllow(env, "pinguess:" + ip, PIN_TRY_LIMIT, PIN_TRY_WINDOW))) {
      if (ctx && ctx.waitUntil) ctx.waitUntil(L.rateClean(env));
      return L.fail("尝试次数过多，请 15 分钟后再试", 429);
    }
    let body;
    try { body = await L.readJSON(request, 2000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const pin = String((body && body.pin) || "").trim();

    const rec = await getPinRecord(env);
    const expectedLength = pinLengthOf(rec);
    if (!new RegExp("^\\d{" + expectedLength + "}$").test(pin)) {
      return L.fail("请输入 " + expectedLength + " 位数字 PIN", 400);
    }

    let pass = false;
    try {
      pass = await L.verifyPassword(pin, rec, env.PBKDF2_ITERATIONS);
    } catch (e) {
      return L.fail("PIN 校验异常，请联系站点管理员", 500);
    }
    if (!pass) return L.fail("PIN 不正确", 401);

    // 成功一次就把失败计数清掉，正常人不会因为之前手滑被继续惩罚
    await env.DB.prepare("DELETE FROM rate WHERE k = ?").bind("pinguess:" + ip).run();
    if (ctx && ctx.waitUntil) ctx.waitUntil(L.rateClean(env));
    const t = await issuePinToken(env, rec);
    return L.ok({ token: t.token, exp: t.exp, ttl: PIN_TTL });
  }

  /* 后台读 PIN 设置状态（只回「有没有设过」，绝不回 PIN 本身） */
  if (p === "/api/admin/private-pin" && method === "GET") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("未登录或会话已过期", 401);
    const rec = await getPinRecord(env);
    return L.ok({
      set: !!(rec && rec.hash),
      updatedAt: rec && rec.at ? rec.at : "",
      length: pinLengthOf(rec)
    });
  }

  /* 后台改 PIN：支持 4 / 6 / 8 位数字，改完所有已解锁的票立即失效 */
  if (p === "/api/admin/private-pin" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("未登录或会话已过期", 401);
    let body;
    try { body = await L.readJSON(request, 2000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const pin = String((body && body.pin) || "").trim();
    const requestedLength = Number(body && body.length) || pin.length;
    if (PIN_LENGTHS.indexOf(requestedLength) === -1) {
      return L.fail("PIN 位数只能是 4、6 或 8 位", 400);
    }
    if (!new RegExp("^\\d{" + requestedLength + "}$").test(pin)) {
      return L.fail("PIN 必须是 " + requestedLength + " 位数字", 400);
    }
    const rec = await setPinRecord(env, pin, tz);
    return L.ok({ updatedAt: rec.at, length: requestedLength });
  }

  if (p === "/api/admin/works/order" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) return L.fail("未登录或会话已过期", 401);
    let body;
    try { body = await L.readJSON(request, 50000); } catch (_) { return L.fail("排序请求格式错误", 400); }
    const ids = body && body.ids;
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{8,32}$/.test(id)) || new Set(ids).size !== ids.length) return L.fail("排序列表无效", 400);
    const rows = (await env.DB.prepare("SELECT id FROM works").all()).results || [];
    const current = new Set(rows.map(row => row.id));
    if (rows.length !== ids.length || ids.some(id => !current.has(id))) return L.fail("作品列表已变化，请刷新后重新排序", 409);
    if (ids.length) await env.DB.batch(ids.map((id, index) => env.DB.prepare("UPDATE works SET ord=? WHERE id=?").bind(index, id)));
    return L.ok({ count: ids.length });
  }

  if (p === "/api/works" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.fail("请求体格式错误"); }

    const title = L.clean(body.title, 60);
    if (!title) return L.fail("请填写作品标题");
    const images = normPaths(body.images, 30);
    const video = normPaths([body.video], 1)[0] || "";
    const files = normFileList(body.files, 10);
    let cover = L.clean(body.cover, 800);
    if (!cover && images.length) cover = images[0];
    if (!cover && video) cover = "";

    const id = L.randomHex(8);
    const ts = L.now();
    const isPrivate = (body.private === true || body.private === 1 || body.private === "1") ? 1 : 0;
    await env.DB.prepare(
      "INSERT INTO works (id, title, descr, link, cover, tag, images, video, files, ord, ts, time, private) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      id, title, L.clean(body.desc, 50000), L.clean(body.link, 500), cover,
      L.clean(body.tag, 24), JSON.stringify(images), video, JSON.stringify(files),
      Number(body.order) || 0, ts, L.stamp(ts, tz), isPrivate
    ).run();

    return L.ok({ item: rowToWork({
      id, title, descr: L.clean(body.desc, 50000), link: L.clean(body.link, 500),
      cover, tag: L.clean(body.tag, 24), images: JSON.stringify(images), video,
      files: JSON.stringify(files), ord: Number(body.order) || 0, ts,
      time: L.stamp(ts, tz), private: isPrivate, like_count: 0, comment_count: 0
    }) });
  }

  // 作品互动：点赞 / 评论 / 明细
  m = new RegExp("^/api/works/(" + ID_RE + ")/interactions$").exec(p);
  if (m && method === "GET") {
    const workId = m[1];
    if (!(await workAccessible(env, request, workId))) return L.fail("作品不存在", 404);
    const lk = await env.DB.prepare(
      "SELECT ip, geo, ua, ts, time FROM likes WHERE work_id = ? ORDER BY ts DESC"
    ).bind(workId).all();
    const cm = await env.DB.prepare(
      "SELECT id, name, text, avatar, ip, geo, ts, time FROM comments WHERE work_id = ? ORDER BY ts ASC"
    ).bind(workId).all();
    return L.ok({
      likes: (lk.results || []).map((r) => ({
        ip: r.ip, geo: parseJSON(r.geo, {}), ts: Number(r.ts), time: r.time
      })),
      comments: (cm.results || []).map((r) => ({
        id: r.id, name: r.name, text: r.text, avatar: r.avatar || "", ip: r.ip,
        geo: parseJSON(r.geo, {}), ts: Number(r.ts), time: r.time
      }))
    });
  }

  m = new RegExp("^/api/works/(" + ID_RE + ")/like$").exec(p);
  if (m && method === "POST") {
    const workId = m[1];
    const work = await env.DB.prepare("SELECT id, title, private FROM works WHERE id = ?").bind(workId).first();
    if (!work) return L.fail("作品不存在", 404);
    if (Number(work.private) && !(await canSeePrivate(env, request))) return L.fail("作品不存在", 404);

    if (!(await L.rateAllow(env, "like:" + ip, 20, 60 * 1000))) {
      return L.fail("操作太快了，请稍后再试", 429);
    }

    const exist = await env.DB.prepare(
      "SELECT ip FROM likes WHERE work_id = ? AND ip = ?"
    ).bind(workId, ip).first();

    let liked;
    if (exist) {
      await env.DB.prepare("DELETE FROM likes WHERE work_id = ? AND ip = ?").bind(workId, ip).run();
      liked = false;
    } else {
      const geo = await L.lookupGeo(request, env);
      await env.DB.prepare(
        "INSERT INTO likes (work_id, ip, geo, ua, ts, time) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(workId, ip, JSON.stringify(L.geoFields(geo)), L.clean(ua, 160), L.now(), L.stamp(L.now(), tz)).run();
      liked = true;
    }
    const cnt = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM likes WHERE work_id = ?"
    ).bind(workId).first();
    if (ctx && ctx.waitUntil) ctx.waitUntil(L.rateClean(env));
    return L.ok({ liked, likes: cnt ? cnt.c : 0 });
  }

  m = new RegExp("^/api/works/(" + ID_RE + ")/comments$").exec(p);
  if (m && method === "POST") {
    const workId = m[1];
    const work = await env.DB.prepare("SELECT id, private FROM works WHERE id = ?").bind(workId).first();
    if (!work) return L.fail("作品不存在", 404);
    if (Number(work.private) && !(await canSeePrivate(env, request))) return L.fail("作品不存在", 404);

    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.fail("请求体格式错误"); }
    /* 已登录用户：署名与头像强制取账号身份（前端把名字输入框锁成只读展示）。 */
    const me = await currentUser(env, request).catch(() => null);
    const mePub = me ? publicUser(me) : null;
    let name = L.clean(body.name, MAX_NAME);
    let avatar = "";
    if (mePub) {
      name = L.clean(mePub.displayName || mePub.username || "", MAX_NAME) || name;
      avatar = mePub.avatarUrl || "";
    }
    const text = L.clean(body.text, 300);
    if (!name) return L.fail("请填写名字");
    if (!text) return L.fail("请填写评论内容");

    if (!(await L.rateAllow(env, "cmt:" + ip, 10, 60 * 1000))) {
      return L.fail("评论太快了，请稍后再试", 429);
    }

    const geo = await L.lookupGeo(request, env);
    const id = L.randomHex(8);
    const ts = L.now();
    await env.DB.prepare(
      "INSERT INTO comments (id, work_id, name, text, avatar, ip, geo, ua, ts, time) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, workId, name, text, avatar, ip, JSON.stringify(L.geoFields(geo)),
      L.clean(ua, 160), ts, L.stamp(ts, tz)).run();

    if (ctx && ctx.waitUntil) ctx.waitUntil(L.rateClean(env));
    return L.ok({
      item: {
        id, workId, name, text, avatar, ip, geo: L.geoFields(geo),
        ts, time: L.stamp(ts, tz)
      }
    });
  }

  m = new RegExp("^/api/works/(" + ID_RE + ")/comments/(" + ID_RE + ")$").exec(p);
  if (m && (method === "DELETE" || method === "POST")) {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    const r = await env.DB.prepare("SELECT id FROM comments WHERE id = ? AND work_id = ?")
      .bind(m[2], m[1]).first();
    if (!r) return L.fail("评论不存在", 404);
    await env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(m[2]).run();
    return L.ok({ id: m[2] });
  }

  // 下载作品附件：保留上传时的原始文件名
  m = new RegExp("^/api/download/(" + ID_RE + ")/(\\d+)$").exec(p);
  if (m && (method === "GET" || method === "HEAD")) {
    const row = await env.DB.prepare("SELECT files, private FROM works WHERE id = ?").bind(m[1]).first();
    if (!row) return L.fail("作品不存在", 404);
    // 附件下载同样要过闸门，否则私密作品的附件可以直接按序号拖走
    if (Number(row.private) && !(await canSeePrivate(env, request))) return L.fail("作品不存在", 404);
    const files = parseJSON(row.files, []);
    const f = files[Number(m[2])];
    if (!f || !f.path) return L.fail("文件不存在", 404);
    const key = safeKey(f.path);
    if (!key) return L.fail("非法路径", 400);
    const res = await M.serveObject(request, env, key, { downloadName: f.name });
    if (!res) return new Response("Not Found", { status: 404 });
    return res;
  }

  // 单件作品详情（作品详情页用）。
  // 一次请求把详情页要的东西全给到：作品本身 + 点赞/评论明细 + 相邻作品，
  // 免得前端"先拉列表再 find"——列表接口不返回完整明细。
  // ⚠ 这个 GET 分支曾经漏掉，结果详情页一律报"接口不存在"，别删。
  m = new RegExp("^/api/works/(" + ID_RE + ")$").exec(p);
  if (m && method === "GET") {
    const workId = m[1];
    const row = await env.DB.prepare(
      "SELECT w.*, " +
      "  (SELECT COUNT(*) FROM likes l WHERE l.work_id = w.id) AS like_count, " +
      "  (SELECT COUNT(*) FROM comments c WHERE c.work_id = w.id) AS comment_count " +
      "FROM works w WHERE w.id = ?"
    ).bind(workId).first();
    if (!row) return L.fail("作品不存在", 404);
    // 私密作品：没解锁就当作不存在（404 而不是 403，别告诉猜的人这里有东西）
    if (Number(row.private) && !(await canSeePrivate(env, request))) {
      return L.fail("作品不存在", 404);
    }

    const lk = await env.DB.prepare(
      "SELECT ip FROM likes WHERE work_id = ?"
    ).bind(workId).all();
    const cm = await env.DB.prepare(
      "SELECT id, name, text, avatar, geo, ts, time FROM comments WHERE work_id = ? ORDER BY ts DESC"
    ).bind(workId).all();

    // 相邻作品：排序口径必须和 GET /api/works 完全一致
    // （ord 升序，同 ord 新的在前），否则详情页翻页顺序会跟列表对不上。
    // 公开作品只在公开池里翻，私密作品只在私密池里翻 —— 否则上一篇/下一篇
    // 的标题会把私密作品泄露出去。
    const all = await env.DB.prepare(
      "SELECT id, title, cover FROM works WHERE private = ? ORDER BY ord ASC, ts DESC"
    ).bind(Number(row.private) ? 1 : 0).all();
    const rows = all.results || [];
    const i = rows.findIndex((r) => r.id === workId);
    const nb = (j) => (i < 0 || j < 0 || j >= rows.length ? null : {
      id: rows[j].id, title: rows[j].title, cover: rows[j].cover || ""
    });

    return L.ok({
      item: rowToWork(row),
      liked: (lk.results || []).some((r) => r.ip === ip),
      commentList: (cm.results || []).map((r) => ({
        id: r.id, name: r.name, text: r.text, avatar: r.avatar || "",
        ts: Number(r.ts), time: r.time,
        geo: parseJSON(r.geo, { region: "", country: "", province: "", city: "", isp: "" })
      })),
      prev: nb(i - 1),
      next: nb(i + 1)
    });
  }

  // 修改 / 删除作品
  m = new RegExp("^/api/works/(" + ID_RE + ")$").exec(p);
  if (m && (method === "DELETE" || method === "PUT" || method === "POST")) {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    const id = m[1];
    const row = await env.DB.prepare("SELECT * FROM works WHERE id = ?").bind(id).first();
    if (!row) return L.fail("作品不存在", 404);

    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM works WHERE id = ?").bind(id).run();
      // 连带清掉点赞评论，不留孤儿数据
      await env.DB.prepare("DELETE FROM likes WHERE work_id = ?").bind(id).run();
      await env.DB.prepare("DELETE FROM comments WHERE work_id = ?").bind(id).run();
      return L.ok({ id });
    }

    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.fail("请求体格式错误"); }

    const title = body.title !== undefined ? L.clean(body.title, 60) : row.title;
    const descr = body.desc !== undefined ? L.clean(body.desc, 50000) : row.descr;
    const link = body.link !== undefined ? L.clean(body.link, 500) : row.link;
    const tag = body.tag !== undefined ? L.clean(body.tag, 24) : row.tag;
    const ord = body.order !== undefined ? (Number(body.order) || 0) : Number(row.ord) || 0;
    const images = body.images !== undefined ? normPaths(body.images, 30) : parseJSON(row.images, []);
    const video = body.video !== undefined ? (normPaths([body.video], 1)[0] || "") : (row.video || "");
    const files = body.files !== undefined ? normFileList(body.files, 10) : parseJSON(row.files, []);
    let cover = body.cover !== undefined ? L.clean(body.cover, 800) : (row.cover || "");
    if (!cover && images.length) cover = images[0];
    const isPrivate = body.private !== undefined
      ? ((body.private === true || body.private === 1 || body.private === "1") ? 1 : 0)
      : (Number(row.private) ? 1 : 0);

    const updatedAt = L.stamp(L.now(), tz);
    await env.DB.prepare(
      "UPDATE works SET title=?, descr=?, link=?, cover=?, tag=?, images=?, video=?, files=?, ord=?, updated_at=?, private=? " +
      "WHERE id=?"
    ).bind(title, descr, link, cover, tag, JSON.stringify(images), video,
      JSON.stringify(files), ord, updatedAt, isPrivate, id).run();

    return L.ok({ item: rowToWork({
      id, title, descr, link, cover, tag,
      images: JSON.stringify(images), video, files: JSON.stringify(files),
      ord, ts: row.ts, time: row.time, updated_at: updatedAt, private: isPrivate,
      like_count: 0, comment_count: 0
    }) });
  }

  /* ══ 上传（管理员）══ */

  if (p === "/api/upload" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }

    const kindOf = (k) => {
      const v = String(k || "").toLowerCase();
      return v === "video" || v === "file" ? v : "image";
    };
    const kind = kindOf(url.searchParams.get("kind"));
    const limit = M.UPLOAD_LIMITS[kind];

    let form;
    try {
      form = await request.formData();
    } catch (e) {
      return L.fail("上传数据格式错误：" + ((e && e.message) || ""), 400);
    }
    if (form.get("kind")) {
      // 表单里带了就以表单为准
      const k2 = kindOf(form.get("kind"));
      if (k2 !== kind) {
        return await doUpload(request, env, k2, form, tz);
      }
    }

    return await doUpload(request, env, kind, form, tz);
  }

  /* ══ 分片上传（大文件）══
     /api/upload 的 multipart 通道受 Worker「单次请求体 100MB + 实例内存 128MB」
     限制。要把文件大小彻底放开，就把大文件切 8MiB 逐片送进来：
       init     建会话，生成 key 与清单参数（元信息 24h 过期，半截上传不会永久占位）
       chunk    每片一次 KV 写，单请求内存恒定 8MiB，不再随文件变大
       complete 用 list 核对分片齐全、嗅探首片魔数，再写清单
     产物与 /api/upload 完全同构（清单 + 分片），播放/下载路径不用改。
     鉴权与其他管理接口一致：X-Admin-Token。 */
  const UPLOAD_KEY_RE = /^media\/works\/(?:image|video|file)\/w\d{8}-\d{6}-[0-9a-f]{8}\.[a-z0-9]{1,8}$/;
  const IMAGE_UPLOAD_EXTS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"];

  if (p === "/api/upload/init" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let body;
    try { body = await L.readJSON(request, 16 * 1024); }
    catch (_) { return L.fail("请求体过大或格式错误", 413); }

    const raw = String(body.kind || "").toLowerCase();
    const kind = raw === "video" || raw === "file" ? raw : "image";
    const size = Number(body.size) || 0;
    if (!size) return L.fail("缺少文件大小", 400);
    if (size > M.MAX_OBJECT_SIZE) {
      return L.fail("单个文件上限 " + Math.round(M.MAX_OBJECT_SIZE / 1024 / 1024 / 1024) + "GB", 413);
    }

    const origin = L.clean(body.name || "", 200) || "未命名";
    let ext = "";
    if (kind === "image") {
      const m = /(\.[a-z0-9]{1,8})$/i.exec(origin);
      ext = m ? m[1].toLowerCase() : "";
      if (IMAGE_UPLOAD_EXTS.indexOf(ext) < 0) return L.fail("不支持的图片格式（支持 JPG / PNG / WebP / GIF / AVIF）", 400);
      if (ext === ".jpeg") ext = ".jpg";
    } else if (kind === "video") {
      ext = M.extForVideo(origin);
      if (!ext) return L.fail("不支持的视频格式", 400);
    } else {
      ext = M.extForFile(origin);
      if (!ext) return L.fail("不支持的文件类型", 400);
    }

    const name = M.uploadName(ext, tz);
    const rel = kind === "image"
      ? "media/works/image/" + name
      : "media/works/" + (kind === "video" ? "video" : "file") + "/" + name;
    const totals = M.chunkTotals(size);
    await env.MEDIA.put("uploadmeta:" + rel, JSON.stringify({
      kind, size, n: totals.n, ct: M.mimeOf(name), origin
    }), { expirationTtl: 86400 });

    return L.ok({ key: rel, chunk: totals.chunk, n: totals.n });
  }

  if (p === "/api/upload/chunk" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    const key = String(url.searchParams.get("key") || "");
    const i = Number(url.searchParams.get("i"));
    if (!UPLOAD_KEY_RE.test(key)) return L.fail("上传标识无效", 400);
    if (!Number.isInteger(i) || i < 0) return L.fail("分片序号无效", 400);

    const meta = await env.MEDIA.get("uploadmeta:" + key, "json");
    if (!meta) return L.fail("上传会话不存在或已过期，请重新选择文件", 410);
    if (i >= Number(meta.n || 0)) return L.fail("分片序号越界", 400);

    // 先看声明的长度，避免把超大 body 读进内存
    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > M.UPLOAD_CHUNK + 64 * 1024) return L.fail("单片超过 8MB", 413);

    let buf;
    try { buf = new Uint8Array(await request.arrayBuffer()); }
    catch (_) { return L.fail("分片数据读取失败", 400); }
    if (!buf.length) return L.fail("空分片", 400);
    if (buf.length > M.UPLOAD_CHUNK) return L.fail("单片超过 8MB", 413);

    await M.putChunk(env, key, i, buf);
    return L.ok({ key, i, size: buf.length });
  }

  if (p === "/api/upload/complete" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let body;
    try { body = await L.readJSON(request, 16 * 1024); }
    catch (_) { return L.fail("请求体过大或格式错误", 413); }

    const key = String(body.key || "");
    if (!UPLOAD_KEY_RE.test(key)) return L.fail("上传标识无效", 400);

    const meta = await env.MEDIA.get("uploadmeta:" + key, "json");
    if (!meta) return L.fail("上传会话不存在或已过期，请重新选择文件", 410);

    const n = Math.max(1, Number(meta.n) || 1);
    // list 只回键名、不读内容：一次就能确认分片是否齐全，且不占内存
    const listed = await env.MEDIA.list({ prefix: key + "!", limit: 1000 });
    const have = new Set((listed.keys || []).map((k) => k.name));
    for (let i = 0; i < n; i++) {
      if (!have.has(key + "!" + i)) {
        return L.fail("第 " + (i + 1) + " 片缺失，请重新上传", 409);
      }
    }

    const head = await M.readChunkHead(env, key, 16);
    if (!head) return L.fail("分片内容为空，请重新上传", 409);
    if (meta.kind === "image" && !M.sniffImage(head)) {
      return L.fail("不是有效图片", 400);
    }

    await M.finishChunks(env, key, { ct: meta.ct, size: meta.size });
    await env.MEDIA.delete("uploadmeta:" + key);

    const saved = {
      field: "file",
      kind: meta.kind,
      path: key,
      url: "/" + key,
      size: Number(meta.size) || 0,
      sizeText: L.humanSize(Number(meta.size) || 0),
      name: key.split("/").pop(),
      origin: meta.origin || "",
      type: meta.ct || M.mimeOf(key)
    };
    return L.ok({
      kind: meta.kind,
      count: 1,
      files: [saved],
      skipped: [],
      path: saved.path,
      url: saved.url,
      size: saved.size,
      name: saved.name
    });
  }

  /* 管理员上传节拍护盾音频：走现有 MEDIA KV 分片，返回可直接写进谱面的 URL。
     音频二进制不进 D1；编辑器只保存引用。 */
  if (p === "/api/admin/rhythm/audio" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let form;
    try {
      form = await request.formData();
    } catch (e) {
      return L.fail("上传数据格式错误：" + ((e && e.message) || ""), 400);
    }
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") {
      return L.fail("缺少音频文件", 400);
    }
    const limit = 40 * 1024 * 1024;
    if (Number(file.size) > limit) {
      return L.fail("音频超过 40MB，请先压缩", 413);
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    if (!buf.length) return L.fail("音频为空", 400);
    const orig = /\.(mp3|wav|ogg|m4a|flac|webm|aac)$/i.exec(String(file.name || ""));
    const ext = M.sniffAudio(buf) || (orig ? "." + orig[1].toLowerCase() : ".mp3");
    const key = "media/rhythm/audio/" + M.uploadName(ext, tz);
    await M.putObject(env, key, buf, M.audioMimeOf(ext));
    return L.ok({
      path: key,
      url: "/" + key,
      size: buf.length,
      sizeText: L.humanSize(buf.length),
      type: M.audioMimeOf(ext)
    });
  }

  /* ── 节拍护盾：云端谱面（管理员保存 / 公开读取）────────────────────
     谱面 JSON 存 D1，图片/音频仍走 /media 或站点静态文件。
     这样编辑器不必把整首谱面塞进 localStorage，也能跨设备读取。 */
  if (p === "/api/rhythm/charts" && method === "GET") {
    if (!env.DB) return L.fail("D1 尚未绑定，云端谱面不可用", 503);
    try {
      const rows = await env.DB.prepare(
        "SELECT id, title, artist, bpm, difficulty, duration, description, audio, updated_at FROM rhythm_charts ORDER BY updated_at DESC LIMIT 100"
      ).all();
      const charts = (rows.results || []).map((row) => ({
        ...row,
        cloud: true,
        audio: (() => {
          try { return JSON.parse(row.audio || "null"); } catch (_) { return null; }
        })()
      }));
      return L.ok({ charts });
    } catch (e) {
      return L.fail("云端谱面表尚未迁移：" + ((e && e.message) || "请执行 schema/0013_rhythm.sql"), 503);
    }
  }

  if (p === "/api/rhythm/chart" && method === "GET") {
    if (!env.DB) return L.fail("D1 尚未绑定，云端谱面不可用", 503);
    const id = String(url.searchParams.get("id") || "").trim();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(id)) return L.fail("谱面 ID 无效", 400);
    try {
      const row = await env.DB.prepare("SELECT data FROM rhythm_charts WHERE id = ?").bind(id).first();
      if (!row) return L.fail("没有这个云端谱面", 404);
      return L.ok({ chart: JSON.parse(row.data) });
    } catch (e) {
      return L.fail("读取云端谱面失败：" + ((e && e.message) || ""), 503);
    }
  }

  if (p === "/api/admin/rhythm/charts" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    if (!env.DB) return L.fail("D1 尚未绑定", 503);
    let body;
    try { body = await L.readJSON(request, 1100 * 1024); }
    catch (_) { return L.fail("谱面请求体过大或格式错误", 413); }
    const chart = body && body.chart;
    if (!chart || typeof chart !== "object" || !chart.meta) return L.fail("缺少 chart 对象", 400);
    const id = String(chart.meta.id || body.id || "").trim();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(id)) return L.fail("谱面 ID 必须是 1~64 位小写字母/数字/-/_", 400);
    const meta = chart.meta;
    if (!String(meta.title || "").trim()) return L.fail("谱面标题不能为空", 400);
    if (!String(meta.artist || "").trim()) return L.fail("谱面作者不能为空", 400);
    const bpm = Number(meta.bpm);
    const difficulty = Number(meta.difficulty);
    const duration = Number(meta.duration);
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) return L.fail("BPM 必须在 20~400", 400);
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 10) return L.fail("难度必须是 1~10 的整数", 400);
    if (!Number.isFinite(duration) || duration < 1 || duration > 900) return L.fail("时长必须在 1~900 秒", 400);
    const data = JSON.stringify(chart);
    if (data.length > 1000 * 1024) return L.fail("谱面 JSON 超过 1MB，请把大素材上传到 /media 后引用 URL", 413);
    const now = L.now();
    try {
      await env.DB.prepare(
        `INSERT INTO rhythm_charts (id,title,artist,bpm,difficulty,duration,description,audio,data,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           title=excluded.title, artist=excluded.artist, bpm=excluded.bpm,
           difficulty=excluded.difficulty, duration=excluded.duration,
           description=excluded.description, audio=excluded.audio,
           data=excluded.data, updated_at=excluded.updated_at`
      ).bind(
        id, L.clean(meta.title, 120), L.clean(meta.artist, 80), Math.round(bpm), Math.round(difficulty), duration,
        L.clean(meta.description || "", 2000), JSON.stringify(meta.audio || null), data, now, now
      ).run();
      return L.ok({ id, updatedAt: now });
    } catch (e) {
      return L.fail("保存云端谱面失败：" + ((e && e.message) || ""), 503);
    }
  }

  if (p === "/api/admin/rhythm/charts" && method === "DELETE") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    if (!env.DB) return L.fail("D1 尚未绑定", 503);
    const id = String(url.searchParams.get("id") || "").trim();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(id)) return L.fail("谱面 ID 无效", 400);
    await env.DB.prepare("DELETE FROM rhythm_charts WHERE id = ?").bind(id).run();
    return L.ok({ deleted: id });
  }

  /* ── 节拍护盾：排行榜（公开读取 / 游客提交，基础限频）────────────
     明确限制：这是纯客户端游戏，服务端只能挡明显异常值与高频提交，
     无法证明成绩真实；不要把排行榜当作竞技排名。 */
  if (p === "/api/rhythm/scores" && method === "GET") {
    if (!env.DB) return L.fail("D1 尚未绑定", 503);
    const chart = String(url.searchParams.get("chart") || "").trim();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(chart)) return L.fail("谱面 ID 无效", 400);
    const limit = Math.max(1, Math.min(20, Number(url.searchParams.get("limit")) || 10));
    const legacySql = `SELECT name, rating, score, blocks, hits, max_combo, created_at
         FROM rhythm_scores WHERE chart_id = ?
         ORDER BY score DESC, created_at ASC LIMIT ?`;
    try {
      const rows = await env.DB.prepare(
        `SELECT name, rating, score, accuracy, parries, blocks, hits, max_combo, created_at
         FROM rhythm_scores WHERE chart_id = ?
         ORDER BY score DESC, created_at ASC LIMIT ?`
      ).bind(chart, limit).all();
      return L.ok({ scores: rows.results || [] });
    } catch (e) {
      // 还没执行 0014 迁移时退回旧列查询，前端把缺失的 ACC 显示成“—”。
      if (/no such column/i.test(String((e && e.message) || ""))) {
        try {
          const rows = await env.DB.prepare(legacySql).bind(chart, limit).all();
          return L.ok({ scores: rows.results || [], legacy: true });
        } catch (e2) {
          return L.fail("排行榜表尚未迁移：" + ((e2 && e2.message) || "请执行 schema/0013_rhythm.sql"), 503);
        }
      }
      return L.fail("排行榜表尚未迁移：" + ((e && e.message) || "请执行 schema/0013_rhythm.sql"), 503);
    }
  }

  if (p === "/api/rhythm/scores" && method === "POST") {
    if (!env.DB) return L.fail("D1 尚未绑定", 503);
    let body;
    try { body = await L.readJSON(request, 4096); } catch (_) { return L.fail("成绩请求体格式错误", 400); }
    const chart = String(body.chart || "").trim();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(chart)) return L.fail("谱面 ID 无效", 400);
    const rating = String(body.rating || "").toUpperCase();
    if (!/^[SABC]$/.test(rating)) return L.fail("评级必须是 S/A/B/C", 400);
    const mode = String(body.mode || "").trim();
    if (mode !== "standard") {
      return L.fail("只有标准模式（90° 盾、非自由旋转、精准格挡开启）可以上榜，请刷新页面后重试", 400);
    }
    const shieldWidth = Number(body.shieldWidth);
    if (shieldWidth !== 90 || body.free === true || body.parry === false) {
      return L.fail("自定义模式不计入排行榜，请切回标准模式再提交", 400);
    }
    const accuracy = Number(body.accuracy);
    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 1) {
      return L.fail("ACC 无效", 400);
    }
    const parries = Math.round(Number(body.parries) || 0);
    if (!Number.isInteger(parries) || parries < 0 || parries > 100000) {
      return L.fail("精准格挡数无效", 400);
    }
    const score = Math.round(Number(body.score));
    const blocks = Math.round(Number(body.blocks));
    const hits = Math.round(Number(body.hits));
    const maxCombo = Math.round(Number(body.maxCombo));
    const duration = Number(body.duration);
    if (!Number.isFinite(score) || score < 0 || score > 10000000) return L.fail("分数无效", 400);
    if (!Number.isInteger(blocks) || blocks < 0 || blocks > 100000) return L.fail("格挡数无效", 400);
    if (!Number.isInteger(hits) || hits < 0 || hits > 100000) return L.fail("受击数无效", 400);
    if (!Number.isInteger(maxCombo) || maxCombo < 0 || maxCombo > 100000) return L.fail("连击数无效", 400);
    if (!Number.isFinite(duration) || duration < 1 || duration > 900) return L.fail("时长无效", 400);
    // 评级和 ACC/受击数至少要对得上，挡住最粗糙的改包。
    if (rating === "S" && (hits !== 0 || accuracy < .9)) return L.fail("S 评级与成绩不一致", 400);
    if (rating === "A" && (hits > 2 || accuracy < .75)) return L.fail("A 评级与成绩不一致", 400);
    if (rating === "B" && (hits > 5 || accuracy < .55)) return L.fail("B 评级与成绩不一致", 400);
    const name = L.clean(body.name || "匿名护盾手", 24) || "匿名护盾手";
    const rawIp = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "local";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("zfsn-rhythm:" + rawIp));
    const ipHash = [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
    const now = L.now();
    try {
      const recent = await env.DB.prepare(
        "SELECT COUNT(*) AS c FROM rhythm_scores WHERE ip_hash = ? AND created_at > ?"
      ).bind(ipHash, now - 60).first();
      if (Number(recent?.c || 0) >= 8) return L.fail("提交太频繁，请稍后再试", 429);
      try {
        await env.DB.prepare(
          `INSERT INTO rhythm_scores (chart_id,name,rating,score,blocks,hits,max_combo,duration,ip_hash,created_at,accuracy,parries)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(chart, name, rating, score, blocks, hits, maxCombo, duration, ipHash, now, accuracy, parries).run();
      } catch (e3) {
        // 0014 还没迁移时用旧列落库，成绩不丢，只是没有 ACC 列。
        if (!/no such column/i.test(String((e3 && e3.message) || ""))) throw e3;
        await env.DB.prepare(
          `INSERT INTO rhythm_scores (chart_id,name,rating,score,blocks,hits,max_combo,duration,ip_hash,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`
        ).bind(chart, name, rating, score, blocks, hits, maxCombo, duration, ipHash, now).run();
      }
      return L.ok({ saved: true });
    } catch (e) {
      return L.fail("保存成绩失败：" + ((e && e.message) || ""), 503);
    }
  }


  /* 管理员删除作品媒体（转码替换旧文件后清理 KV，避免 8MB 分片长期占空间） */
  if (p === "/api/admin/media/delete" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.fail("请求体格式错误"); }
    const key = String((body && body.path) || "").replace(/^\/+/, "");
    if (!/^media\/works\/(video|image|file)\//.test(key)) {
      return L.fail("只能删除作品媒体目录下的文件", 400);
    }
    const keys = await M.listMedia(env, key);
    if (!keys.length) return L.ok({ deleted: 0 });
    await M.deleteMedia(env, keys);
    return L.ok({ deleted: keys.length });
  }

  /* ══ 管理员 ══ */

  if (p === "/api/admin/login" && method === "POST") {
    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.fail("请求体格式错误"); }

    // 与 ZF 语音共用图片验证码：一次性、答案只存哈希。
    const human = await verifyCaptchaChallenge(env, body && body.captchaId, body && body.captcha)
      .catch(function () { return { ok: false, error: "验证码校验失败，请刷新后重试" }; });
    if (!human.ok) return L.fail(human.error || "人机验证未通过", 400);

    // 防暴力破解：同 IP 5 分钟内失败 5 次就锁住
    if (!(await L.rateAllow(env, "login:" + ip, 5, 5 * 60 * 1000))) {
      return L.fail("尝试次数过多，请稍后再试", 429);
    }

    if (!body || body.username !== "ZFSN") {
      return L.fail("用户名或密码错误", 401);
    }

    let rec = await L.getPasswordRecord(env);
    if (!rec) {
      // 库里还没有密码记录（比如还没灌种子数据）——用默认值初始化一次
      rec = await L.hashPassword(env.DEFAULT_ADMIN_PASSWORD || "zfsn114514.", null, ITER);
      await L.setPasswordRecord(env, rec);
    }

    let pwdOK = false;
    try {
      pwdOK = await L.verifyPassword(String(body.password || ""), rec, ITER);
    } catch (e) {
      // 轮数超上限之类的配置问题不是"密码错"，得给出能照着做的提示
      return L.fail("密码校验配置异常：" + ((e && e.message) || e), 500);
    }
    if (!pwdOK) return L.fail("用户名或密码错误", 401);

    // 登录成功：把这几次失败计数清掉，免得正常登录后立刻被锁
    await env.DB.prepare("DELETE FROM rate WHERE k = ?").bind("login:" + ip).run();
    const t = await L.issueToken(env, ip, ua, tz);

    // 「记住登录 / 自动登录」只保存 30 天随机令牌，不保存密码。
    const wantRemember = !!(body.remember || body.autoLogin);
    let remembered = null;
    if (wantRemember) {
      remembered = await issueRemember(env, request, "ZFSN", ua).catch(function () { return null; });
    }
    const res = L.ok({
      token: t.token,
      expiresIn: t.expiresIn,
      remembered: !!remembered,
      rememberExpiresIn: remembered ? remembered.ttl : 0
    });
    res.headers.append("Set-Cookie", remembered
      ? rememberCookie(request, remembered.token, remembered.ttl)
      : clearRememberCookie(request));
    return res;
  }

  if (p === "/api/admin/remember" && method === "POST") {
    const remembered = await consumeRemember(env, request, ua).catch(function () { return null; });
    if (!remembered) {
      const res = L.fail("已记住的登录已过期，请重新登录", 401);
      res.headers.append("Set-Cookie", clearRememberCookie(request));
      return res;
    }
    const t = await L.issueToken(env, ip, ua, tz);
    const res = L.ok({
      token: t.token,
      expiresIn: t.expiresIn,
      remembered: true,
      username: remembered.username,
      rememberExpiresIn: remembered.ttl
    });
    res.headers.append("Set-Cookie", rememberCookie(request, remembered.token, remembered.ttl));
    return res;
  }

  if (p === "/api/admin/check" && method === "GET") {
    const valid = await L.checkToken(env, L.adminTokenOf(request));
    return L.ok({ valid });
  }

  if (p === "/api/admin/logout" && method === "POST") {
    await L.revokeToken(env, L.adminTokenOf(request));
    await revokeRemember(env, request);
    const res = L.ok();
    res.headers.append("Set-Cookie", clearRememberCookie(request));
    return res;
  }

  if (p === "/api/admin/password" && method === "POST") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    let body;
    try { body = await L.readJSON(request); } catch (_) { return L.fail("请求体格式错误"); }
    const oldPwd = String(body.old || "");
    const newPwd = String(body.new || "");
    if (newPwd.length < 6) return L.fail("新密码至少 6 位");
    if (newPwd.length > 128) return L.fail("新密码过长");

    const rec = await L.getPasswordRecord(env);
    try {
      if (!(await L.verifyPassword(oldPwd, rec, ITER))) return L.fail("原密码错误");
    } catch (e) {
      return L.fail("密码校验配置异常：" + ((e && e.message) || e), 500);
    }

    const next = await L.hashPassword(newPwd, null, ITER);
    await L.setPasswordRecord(env, next);
    // 改密后强制所有设备重新登录：短期会话 + 30 天记住登录全部作废。
    await L.revokeAllTokens(env);
    await revokeAllRemember(env);
    const res = L.ok({ message: "密码已修改，请重新登录" });
    res.headers.append("Set-Cookie", clearRememberCookie(request));
    return res;
  }

  if (p === "/api/admin/stats" && method === "GET") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    const mc = await env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE deleted = 0").first();
    const wc = await env.DB.prepare("SELECT COUNT(*) AS c FROM works").first();
    const sc = await env.DB.prepare("SELECT COUNT(*) AS c FROM sessions WHERE exp > ?").bind(L.now()).first();
    const rows = await env.DB.prepare("SELECT geo FROM messages WHERE deleted = 0").all();

    const dist = {};
    for (const r of rows.results || []) {
      const g = parseJSON(r.geo, {});
      const key = g.region || "未知";
      dist[key] = (dist[key] || 0) + 1;
    }
    const regions = Object.keys(dist)
      .map((k) => [k, dist[k]])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);

    const storage = await storageSummary(env, tz);

    return L.ok({
      messages: mc ? mc.c : 0,
      works: wc ? wc.c : 0,
      updated: L.stamp(L.now(), tz),
      sessions: sc ? sc.c : 0,
      regions,
      storage
    });
  }

  if (p === "/api/admin/work-interactions" && method === "GET") {
    if (!(await L.checkToken(env, L.adminTokenOf(request)))) {
      return L.fail("未登录或会话已过期", 401);
    }
    /* 以前每作品 2 条查询，20 个作品就是 40+ 次 D1 往返，管理页会明显卡。
       现在一次 batch 取回全部作品 / 点赞 / 评论，再在内存里按 work_id 分组。 */
    const [wsR, lkR, cmR] = await env.DB.batch([
      env.DB.prepare("SELECT id, title FROM works ORDER BY ord ASC, ts DESC"),
      env.DB.prepare("SELECT work_id, ip, geo, ua, ts, time FROM likes ORDER BY work_id, ts DESC"),
      env.DB.prepare("SELECT work_id, id, name, text, avatar, ip, geo, ts, time FROM comments ORDER BY work_id, ts DESC")
    ]);
    const likesBy = new Map();
    const commentsBy = new Map();
    for (const r of (lkR.results || [])) {
      if (!likesBy.has(r.work_id)) likesBy.set(r.work_id, []);
      likesBy.get(r.work_id).push({
        ip: r.ip, geo: parseJSON(r.geo, {}), ua: r.ua, ts: Number(r.ts), time: r.time
      });
    }
    for (const r of (cmR.results || [])) {
      if (!commentsBy.has(r.work_id)) commentsBy.set(r.work_id, []);
      commentsBy.get(r.work_id).push({
        id: r.id, name: r.name, text: r.text, avatar: r.avatar || "", ip: r.ip,
        geo: parseJSON(r.geo, {}), ts: Number(r.ts), time: r.time
      });
    }
    const items = (wsR.results || []).map((w) => {
      const likeList = likesBy.get(w.id) || [];
      const commentList = commentsBy.get(w.id) || [];
      return {
        id: w.id,
        title: w.title,
        likes: likeList.length,
        comments: commentList.length,
        likeList,
        commentList
      };
    });
    return L.ok({ items, updated: L.stamp(L.now(), tz) });
  }

  return null;
}

/* ══════════════════════════════════════════════════════════════
   上传落库
   ══════════════════════════════════════════════════════════════ */

async function doUpload(request, env, kind, form, tz) {
  const limit = M.UPLOAD_LIMITS[kind] || M.UPLOAD_LIMITS.image;
  const maxFiles = M.MAX_FILES[kind] || 1;

  // 收集表单里的文件（不关心字段名，跟旧后端一致）
  const files = [];
  for (const pair of form.entries()) {
    const v = pair[1];
    if (v && typeof v === "object" && typeof v.arrayBuffer === "function") {
      files.push({ field: pair[0], file: v });
    }
  }
  if (!files.length) return L.fail("没有收到文件");
  if (files.length > maxFiles) {
    return L.fail(
      kind === "video" ? "一次只能上传 1 个视频，请逐个上传"
        : "一次最多上传 " + maxFiles + (kind === "image" ? "张图片" : "个文件")
    );
  }

  const saved = [];
  const skipped = [];

  for (const { field, file } of files) {
    const label = file.name || "未命名";
    const buf = new Uint8Array(await file.arrayBuffer());

    if (buf.length > limit) {
      skipped.push(label + "（超过 " + L.humanSize(limit) + "）");
      continue;
    }

    let ext;
    if (kind === "image") {
      ext = M.sniffImage(buf);
      if (!ext) { skipped.push(label + "（不是有效图片）"); continue; }
    } else if (kind === "video") {
      const sn = M.sniffVideo(buf);
      const e = M.extForVideo(file.name);
      if (!e) { skipped.push(label + "（不支持的视频格式）"); continue; }
      ext = sn && sn !== "?" ? sn : e;
    } else {
      ext = M.extForFile(file.name);
      if (!ext) { skipped.push(label + "（不支持的文件类型）"); continue; }
    }

    const name = M.uploadName(ext, tz);
    // 图片也进 KV：不再依赖 git push 那一轮发布
    const rel = kind === "image"
      ? "media/works/image/" + name
      : "media/works/" + (kind === "video" ? "video" : "file") + "/" + name;

    await M.putObject(env, rel, buf, M.mimeOf(name));

    saved.push({
      field: field || "file",
      kind,
      path: rel,
      url: "/" + rel,
      size: buf.length,
      sizeText: L.humanSize(buf.length),
      name,
      origin: label,
      type: M.mimeOf(name)
    });
  }

  if (!saved.length) {
    return L.fail("全部文件都不符合要求" + (skipped.length ? "：" + skipped.join("；") : ""));
  }

  const first = saved[0];
  return L.ok({
    kind,
    count: saved.length,
    files: saved,
    skipped,
    path: first.path,
    url: first.url,
    size: first.size,
    name: first.name
  });
}


/* Local static previews may use the deployed API with explicit token auth.
 * Restrict browser access to loopback and the configured IIS origin; never enable cookie credentials.
 */
export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    const isAPI = path.startsWith("/api/") || path.startsWith("/media/");
    const origin = request.headers.get("Origin");
    let allowed = false;
    if (origin) {
      try {
        const url = new URL(origin);
        /* 本机 IIS 镜像用 apex 域名 + 8443 端口访问（https://zfsnnb.dpdns.org:8443），
           静态资源由 IIS 出，/api 直连线上 Worker，属于跨源请求，这里必须放行，
           否则留言板等接口会被预检 403 拦掉。apex 与 www 同属本站，放行无安全影响。 */
        allowed = origin === url.origin &&
          (url.protocol === "http:" || url.protocol === "https:") &&
          (["localhost", "127.0.0.1", "[::1]", CANON_HOST, "zfsnnb.dpdns.org", "games.zfsnnb.dpdns.org"].includes(url.hostname) ||
           origin === "http://192.168.0.100:88");
      } catch (_) { /* An opaque or invalid origin is not a local web preview. */ }
    }
    if (!isAPI) return worker.fetch(request, env, ctx);
    let response;
    if (request.method === "OPTIONS") {
      response = new Response(null, { status: allowed ? 204 : 403 });
    } else {
      response = await worker.fetch(request, env, ctx);
    }
    // ZF语音房间是 WebSocket 升级响应（101 / webSocket）。
    // Workers 运行时不允许用 new Response() 重建 101（只允许 200~599），
    // 所以这类响应必须原样透传，否则房间连接会整批变成 500。
    if (response.status === 101 || response.webSocket) return response;
    const headers = new Headers(response.headers);
    // ZF语音 登录 / 续期会一次下发两条 Set-Cookie（HttpOnly 主会话 +
    // 前端可读的「可能已登录」标记）。不同运行时对多值头的折叠行为不一致，
    // 这里显式拆开重放，避免被合成一行导致第二个 Cookie 被浏览器忽略。
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : (typeof response.headers.getAll === "function"
        ? response.headers.getAll("Set-Cookie") : null);
    if (setCookies && setCookies.length > 1) {
      headers.delete("Set-Cookie");
      setCookies.forEach(function (c) { headers.append("Set-Cookie", c); });
    }
    headers.append("Vary", "Origin");
    if (allowed) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Credentials", "true");
      headers.set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token, Range");
      headers.set("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Disposition");
      headers.set("Access-Control-Max-Age", "600");
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
};
