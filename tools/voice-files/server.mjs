/* ZF语音聊天附件 · 本机文件服务（可选）
 *
 * 用途：把语音聊天里的图片 / 文件真正存到你的电脑磁盘，而不是 Cloudflare KV。
 * 浏览器不直接访问本服务：Worker 先校验登录态、频道权限、大小与文件魔数，
 * 再通过 Cloudflare Tunnel 的 /voice-files/* 路径把字节转发到这里。
 *
 * 启动：
 *   $env:VOICE_FILE_SECRET="和 Worker 里一样的随机串"
 *   node tools/voice-files/server.mjs
 *
 * 需要的隧道 ingress（放在 LiveKit 的 hostname 之前）：
 *   - hostname: voice.zfsnnb.dpdns.org
 *     path: /voice-files/*
 *     service: http://127.0.0.1:8791
 *
 * Worker secret：
 *   npx wrangler secret put VOICE_FILE_BASE     # https://voice.zfsnnb.dpdns.org/voice-files
 *   npx wrangler secret put VOICE_FILE_SECRET   # 与上面同一个随机串
 */
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.resolve(process.env.VOICE_FILE_DIR || path.join(ROOT, "data"));
const SECRET = String(process.env.VOICE_FILE_SECRET || "");
const PORT = Number(process.env.VOICE_FILE_PORT || 8791);
const MAX = 8 * 1024 * 1024;
const ID_RE = /^[a-f0-9]{16,64}$/i;

fs.mkdirSync(DATA, { recursive: true });

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

function authorized(req) {
  if (!SECRET) return false;
  const got = String(req.headers["x-voice-secret"] || "");
  if (got.length !== SECRET.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(SECRET)); } catch (_) { return false; }
}

function fileOf(id) { return path.join(DATA, id + ".bin"); }

function serveFile(req, res, id) {
  const file = fileOf(id);
  if (!fs.existsSync(file)) return json(res, 404, { ok: false, error: "not found" });
  const size = fs.statSync(file).size;
  const range = String(req.headers.range || "");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start = m[1] === "" ? Math.max(0, size - Number(m[2] || 0)) : Number(m[1]);
      let end = m[1] === "" ? size - 1 : (m[2] === "" ? size - 1 : Math.min(size - 1, Number(m[2])));
      if (start > end || start >= size) {
        res.writeHead(416, { "content-range": "bytes */" + size });
        return res.end();
      }
      res.writeHead(206, {
        "content-type": "application/octet-stream",
        "content-length": end - start + 1,
        "content-range": "bytes " + start + "-" + end + "/" + size,
        "accept-ranges": "bytes"
      });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
  }
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": size,
    "accept-ranges": "bytes"
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(function (req, res) {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname.replace(/^\/voice-files(?=\/|$)/, "") || "/";
  if (pathname === "/health") return json(res, 200, { ok: true, storage: DATA, size: MAX });
  if (!authorized(req)) return json(res, 401, { ok: false, error: "bad secret" });

  if (req.method === "POST" && pathname === "/upload") {
    const id = String(req.headers["x-voice-id"] || "");
    if (!ID_RE.test(id)) return json(res, 400, { ok: false, error: "bad id" });
    const chunks = [];
    let size = 0, failed = false;
    req.on("data", function (chunk) {
      if (failed) return;
      size += chunk.length;
      if (size > MAX) {
        failed = true;
        json(res, 413, { ok: false, error: "too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", function () {
      if (failed) return;
      try {
        const tmp = fileOf(id) + ".tmp";
        fs.writeFileSync(tmp, Buffer.concat(chunks));
        fs.renameSync(tmp, fileOf(id));
        json(res, 200, { ok: true, id, size });
      } catch (e) {
        json(res, 500, { ok: false, error: e.message || "write failed" });
      }
    });
    req.on("error", function () { if (!failed) { failed = true; json(res, 400, { ok: false }); } });
    return;
  }

  const m = /^\/file\/([a-f0-9]{16,64})$/i.exec(pathname);
  if (req.method === "GET" && m) return serveFile(req, res, m[1]);
  return json(res, 404, { ok: false, error: "not found" });
});

server.listen(PORT, "127.0.0.1", function () {
  console.log("[voice-files] listening http://127.0.0.1:" + PORT);
  console.log("[voice-files] data dir: " + DATA);
  if (!SECRET) console.warn("[voice-files] 警告：VOICE_FILE_SECRET 为空，所有请求都会被拒绝");
});
