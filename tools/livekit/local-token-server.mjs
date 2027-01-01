// ZFVoice 本机回环 LiveKit 令牌签发服务。
// 只监听 127.0.0.1:7882，密钥取自同目录 server.json（不进入客户端安装包）。
// 客户端登录后凭已认证身份直接向本机换取 LiveKit JWT，加入频道全程不经过 Cloudflare。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(HERE, "server.json");
const HOST = "127.0.0.1";
const PORT = Number(process.env.ZFSN_LOCAL_TOKEN_PORT || 7882);
const LIVEKIT_URL = "ws://127.0.0.1:7880";
const ROOM_RE = /^[A-Za-z0-9_-]{1,128}$/;

function loadKeys() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  if (!cfg.apiKey || !cfg.apiSecret) throw new Error("server.json 缺少 apiKey / apiSecret");
  return { apiKey: String(cfg.apiKey), apiSecret: String(cfg.apiSecret) };
}

let keys = loadKeys();
try {
  fs.watch(CONFIG, () => {
    try { keys = loadKeys(); } catch { /* 写入过程中忽略半截文件 */ }
  });
} catch { /* 不致命 */ }

const b64url = (data) => Buffer.from(data).toString("base64url");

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

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Length": Buffer.byteLength(body),
  });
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
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      send(res, 200, { ok: true, livekit: LIVEKIT_URL, key: keys.apiKey });
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const body = await readBody(req);
      const channelId = String(body.channelId || "");
      const userId = String(body.userId || "");
      const displayName = String(body.displayName || userId || "用户").slice(0, 80);
      const role = String(body.role || "user").slice(0, 20);
      if (!ROOM_RE.test(channelId)) {
        send(res, 400, { ok: false, error: "频道号不合法" });
        return;
      }
      if (!userId || userId.length > 128) {
        send(res, 400, { ok: false, error: "缺少有效的用户身份" });
        return;
      }
      const token = signLivekitToken({ userId, displayName, role, room: channelId });
      send(res, 200, {
        ok: true,
        url: LIVEKIT_URL,
        token,
        room: channelId,
        transport: "livekit",
        local: true,
      });
      return;
    }
    send(res, 404, { ok: false, error: "接口不存在" });
  } catch (err) {
    send(res, 400, { ok: false, error: String(err && err.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[ZFSN-LocalToken] listening on http://${HOST}:${PORT} -> ${LIVEKIT_URL}`);
});
