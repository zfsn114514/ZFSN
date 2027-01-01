// ZFVoice 本机回环 LiveKit 令牌签发服务（127.0.0.1:7882）。
// 只监听 loopback，密钥取自同目录 server.json（不进入客户端安装包）。
// 客户端登录后凭站点签发的 localSession 换取 LiveKit JWT，加入频道全程不经过 Cloudflare。
// localSession 是与站点共用 VOICE_TRUST_SECRET 签发的短时 JWT（iss=zfvoice-local,
// scope=local-token），本机服务只信任验签后的 claims，绝不接受请求体自称的身份/角色。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(HERE, "server.json");
const DEV_VARS = path.join(HERE, "..", "..", ".dev.vars");
const HOST = "127.0.0.1";
const PORT = Number(process.env.ZFSN_LOCAL_TOKEN_PORT || 7882);
const LIVEKIT_URL = "ws://127.0.0.1:7880";
const ROOM_RE = /^[A-Za-z0-9_-]{1,128}$/;
const LOCAL_ISSUER = "zfvoice-local";
const LOCAL_SCOPE = "local-token";
const SKEW_SECONDS = 60;
const SITE_ORIGIN = "https://www.zfsnnb.dpdns.org";

function loadKeys() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  if (!cfg.apiKey || !cfg.apiSecret) throw new Error("server.json 缺少 apiKey / apiSecret");
  return { apiKey: String(cfg.apiKey), apiSecret: String(cfg.apiSecret) };
}

function parseDotEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadTrustSecrets() {
  const file = parseDotEnv(DEV_VARS);
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8")); } catch { /* 忽略半截文件 */ }
  const secrets = [];
  const main = process.env.VOICE_TRUST_SECRET || cfg.voiceTrustSecret || file.VOICE_TRUST_SECRET;
  const prev = process.env.VOICE_TRUST_SECRET_PREV || cfg.voiceTrustSecretPrev || file.VOICE_TRUST_SECRET_PREV;
  if (main) secrets.push(String(main));
  if (prev) secrets.push(String(prev));
  return secrets;
}

let keys = loadKeys();
let trustSecrets = loadTrustSecrets();
try {
  fs.watch(CONFIG, () => {
    try { keys = loadKeys(); } catch { /* 写入过程中忽略半截文件 */ }
    trustSecrets = loadTrustSecrets();
  });
} catch { /* 不致命 */ }
try { fs.watch(DEV_VARS, () => { trustSecrets = loadTrustSecrets(); }); } catch { /* 不致命 */ }

const b64url = (data) => Buffer.from(data).toString("base64url");

/** 校验站点签发的 localSession；返回身份 claims 或 null。 */
function verifyLocalSession(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch { return null; }
  if (!header || !payload || header.alg !== "HS256") return null;
  const expected = Buffer.from(parts[2], "base64url");
  let good = false;
  for (const secret of trustSecrets) {
    const calc = crypto.createHmac("sha256", secret)
      .update(parts[0] + "." + parts[1]).digest();
    if (calc.length === expected.length && crypto.timingSafeEqual(calc, expected)) {
      good = true;
      break;
    }
  }
  if (!good) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== LOCAL_ISSUER || payload.scope !== LOCAL_SCOPE) return null;
  if (typeof payload.sub !== "string" || !payload.sub) return null;
  if (!payload.exp || Number(payload.exp) <= now) return null;
  if (payload.iat != null && Number(payload.iat) > now + SKEW_SECONDS) return null;
  return payload;
}

function signLivekitToken({ userId, displayName, role, room }) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({
    iss: keys.apiKey,
    sub: userId,
    nbf: now - 10,
    exp: now + 3600,
    name: displayName,
    video: {
      roomJoin: true,
      room,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: true,
    },
    metadata: JSON.stringify({ role: role || "user" }),
  }));
  const sig = crypto
    .createHmac("sha256", keys.apiSecret)
    .update(header + "." + payload)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

function allowedOrigin(origin) {
  if (!origin) return true; // 原生客户端无 Origin 头
  if (origin === SITE_ORIGIN) return true;
  try {
    const u = new URL(origin);
    if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
      return true;
    }
  } catch { /* 非法 Origin */ }
  return false;
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin || SITE_ORIGIN,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function send(res, status, obj, origin) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  }, corsHeaders(origin)));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 8192) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const origin = req.headers.origin || "";
  if (!allowedOrigin(origin)) {
    send(res, 403, { ok: false, error: "来源不在白名单" }, SITE_ORIGIN);
    return;
  }
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, Object.assign({ "Access-Control-Max-Age": "600" }, corsHeaders(origin)));
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      send(res, 200, { ok: true, livekit: LIVEKIT_URL, version: 1 }, origin);
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const body = await readBody(req);
      const channelId = String(body.channelId || "");
      if (!ROOM_RE.test(channelId)) {
        send(res, 400, { ok: false, error: "频道号不合法" }, origin);
        return;
      }
      // 身份只来自站点签名的 localSession，忽略请求体自称的 userId / displayName / role
      const claims = verifyLocalSession(body.localSession);
      if (!claims) {
        send(res, 403, { ok: false, error: "本机会话凭证无效或已过期，请重新登录" }, origin);
        return;
      }
      const displayName = String(claims.name || claims.sub || "用户").slice(0, 80);
      const role = String(claims.role || "user").slice(0, 20);
      const token = signLivekitToken({
        userId: claims.sub,
        displayName,
        role,
        room: channelId,
      });
      send(res, 200, {
        ok: true,
        url: LIVEKIT_URL,
        token,
        room: channelId,
        transport: "livekit",
        local: true,
      }, origin);
      return;
    }
    send(res, 404, { ok: false, error: "接口不存在" }, origin);
  } catch (err) {
    send(res, 400, { ok: false, error: String(err && err.message || err) }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[ZFSN-LocalToken] listening on http://${HOST}:${PORT} -> ${LIVEKIT_URL}`);
  console.log(`[ZFSN-LocalToken] trust secrets loaded: ${trustSecrets.length}`);
});
