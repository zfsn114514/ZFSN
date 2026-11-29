/* AI Hub 登录凭据链路：Worker 签发短时断言 → 本地网关兑换会话。
   这里用真实 SQLite 调 handleVoiceAPI，再用测试本地网关校验签名、一次性使用、角色限制和会话返回。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import http from "node:http";
import { handleVoiceAPI } from "../../src/voice-auth.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const db = new DatabaseSync(":memory:");
db.exec(read("schema/0001_init.sql"));
db.exec(read("schema/0003_voice.sql"));

function toBind(v) {
  if (v === undefined) return null;
  if (v instanceof Uint8Array || ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  return v === null || typeof v === "string" || typeof v === "number" || typeof v === "bigint" ? v : String(v);
}
const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    function withArgs(args) {
      const b = args.map(toBind);
      return {
        async first() { const r = stmt.get(...b); return r === undefined ? null : r; },
        async all() { return { results: stmt.all(...b) }; },
        async run() { const r = stmt.run(...b); return { success: true, meta: { changes: Number(r.changes) || 0 } }; }
      };
    }
    return Object.assign(withArgs([]), { bind(...args) { return withArgs(args); } });
  }
};

const BRIDGE_SECRET = "bridge-" + "b".repeat(40);
const env = { DB, MEDIA: new Map(), AI_BRIDGE_SECRET: BRIDGE_SECRET, TZ_OFFSET: "8" };
const CTX = {};

function call(method, urlPath, body, headers) {
  const h = new Headers(Object.assign({ "content-type": "application/json", origin: "https://site.test" }, headers || {}));
  const r = new Request("https://site.test" + urlPath, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return handleVoiceAPI(r, env, CTX, new URL(r.url));
}
async function json(res) { assert.ok(res); return res.json(); }

async function seedUser(role, username, status = "active") {
  const id = "u_" + username;
  db.prepare("INSERT INTO voice_users (id,username,display_name,avatar_color,password_rec,role,status,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, username, "测试用户", "#123456", "{}", role, status, Date.now());
  const token = "token-" + username;
  const { createHash } = await import("node:crypto");
  const th = createHash("sha256").update(token).digest("hex");
  db.prepare("INSERT INTO voice_sessions (token_hash,user_id,exp,ip,ua,created_at) VALUES (?,?,?,?,?,?)")
    .run(th, id, Date.now() + 3600000, "127.0.0.1", "test", Date.now());
  return { id, token };
}

const temp = await mkdtemp(path.join(os.tmpdir(), "zfsn-ai-assertion-"));
const gatewayPort = 18000 + Math.floor(Math.random() * 10000);
const cfg = path.join(temp, "config.json");
const dataDir = path.join(temp, "data");
await fs.promises.writeFile(cfg, JSON.stringify({
  host: "127.0.0.1",
  port: gatewayPort,
  dataDir,
  bridgeSecret: BRIDGE_SECRET,
  siteOrigin: "https://site.test",
  ollamaUrl: "http://127.0.0.1:1",
  personas: [{ id: "helper", name: "Helper", model: "test-model", systemPrompt: "help", toolPermissions: [] }]
}));
const gateway = spawn(process.execPath, [path.join(ROOT, "local-ai/server.mjs")], {
  env: { ...process.env, ZFSN_AI_CONFIG: cfg },
  stdio: "ignore"
});
const base = `http://127.0.0.1:${gatewayPort}`;
async function waitGateway() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + "/health")).ok) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("gateway did not start");
}

try {
  await waitGateway();

  /* 未登录：不能换发断言。 */
  let res = await call("POST", "/api/voice/ai-assertion");
  assert.equal(res.status, 401);

  /* 游客：AI Hub 允许进入；兑换后网关会话保留 guest 角色。 */
  const guest = await seedUser("guest", "guest_user");
  res = await call("POST", "/api/voice/ai-assertion", undefined, { cookie: "zf_voice_sid=" + guest.token });
  assert.equal(res.status, 200);
  const guestAssertion = (await json(res)).assertion;
  let guestExchange = await fetch(base + "/auth/exchange", {
    method: "POST",
    headers: { origin: "https://site.test", "content-type": "application/json" },
    body: JSON.stringify({ assertion: guestAssertion })
  });
  assert.equal(guestExchange.status, 200);
  const guestCookie = guestExchange.headers.get("set-cookie").split(";")[0];
  let guestSession = await (await fetch(base + "/api/session", { headers: { cookie: guestCookie } })).json();
  assert.equal(guestSession.authenticated, true);
  assert.equal(guestSession.user.id, guest.id);
  assert.equal(guestSession.user.role, "guest");

  /* 禁用用户：拒绝。 */
  const disabled = await seedUser("user", "disabled_user", "disabled");
  res = await call("POST", "/api/voice/ai-assertion", undefined, { cookie: "zf_voice_sid=" + disabled.token });
  assert.equal(res.status, 401);

  /* 普通用户：拿到短时断言。 */
  const user = await seedUser("user", "alice");
  res = await call("POST", "/api/voice/ai-assertion", undefined, { cookie: "zf_voice_sid=" + user.token });
  assert.equal(res.status, 200);
  const assertion = (await json(res)).assertion;
  assert.match(assertion, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  /* 同一断言只能兑换一次；网关随后返回会话和用户信息。 */
  let exchange = await fetch(base + "/auth/exchange", {
    method: "POST",
    headers: { origin: "https://site.test", "content-type": "application/json" },
    body: JSON.stringify({ assertion })
  });
  assert.equal(exchange.status, 200);
  const cookie = exchange.headers.get("set-cookie").split(";")[0];
  let session = await (await fetch(base + "/api/session", { headers: { cookie } })).json();
  assert.equal(session.authenticated, true);
  assert.equal(session.user.id, user.id);
  assert.equal(session.user.name, "测试用户");
  assert.equal(session.user.role, "user");

  exchange = await fetch(base + "/auth/exchange", {
    method: "POST",
    headers: { origin: "https://site.test", "content-type": "application/json" },
    body: JSON.stringify({ assertion })
  });
  assert.equal(exchange.status, 401, "断言一次性使用");

  /* 非法 Origin 不能写网关；不带 Cookie 的会话接口返回 401。 */
  exchange = await fetch(base + "/auth/exchange", { method: "POST", headers: { origin: "https://evil.test" }, body: "{}" });
  assert.equal(exchange.status, 403);
  session = await fetch(base + "/api/session");
  assert.equal(session.status, 401);

  console.log("voice-ai-assertion.test.mjs: Worker 断言签发、网关兑换、一次性使用和角色限制通过。");
} finally {
  gateway.kill();
  await new Promise((r) => setTimeout(r, 120));
  await rm(temp, { recursive: true, force: true });
}
