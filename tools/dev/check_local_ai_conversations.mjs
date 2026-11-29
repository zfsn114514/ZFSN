/* 本地 AI 服务后端回归：会话改名/删除 + SSE 心跳 + 写操作 Origin 校验
 * 用法：node tools/dev/check_local_ai_conversations.mjs
 * 自己起假上游（/api/chat 延迟 18 秒）和 local-ai/server.mjs，跑完自动清理。 */
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PORT = 8899;
const UPSTREAM_PORT = 8898;
const ORIGIN = "http://127.0.0.1:8913";
const SECRET = "e2e-secret-" + crypto.randomBytes(4).toString("hex");

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? "✔ " : "✘ ") + name + (detail === undefined ? "" : "  — " + detail));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 假上游：/api/chat 拖 18 秒才给结果，用来触发服务端 15 秒心跳 */
const upstream = http.createServer((req, res) => {
  if (req.url.startsWith("/api/chat")) {
    req.resume();
    setTimeout(() => {
      if (res.writableEnded) return;
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.end(JSON.stringify({ message: { role: "assistant", content: "慢速回复" }, done: true }) + "\n");
    }, 18000);
    return;
  }
  res.writeHead(404).end("no");
});
await new Promise((r) => upstream.listen(UPSTREAM_PORT, "127.0.0.1", r));

const tmp = await mkdtemp(path.join(os.tmpdir(), "zfsn-aihub-"));
await writeFile(path.join(tmp, "config.json"), JSON.stringify({
  host: "127.0.0.1", port: PORT, dataDir: path.join(tmp, "data"),
  ollamaUrl: "http://127.0.0.1:" + UPSTREAM_PORT, model: "e2e-model",
  siteOrigin: ORIGIN, bridgeSecret: SECRET,
  personas: [{ id: "p1", name: "测试人格", systemPrompt: "你是测试助手。", model: "auto" }]
}, null, 2));

const child = spawn(process.execPath, [path.join(ROOT, "local-ai/server.mjs")], {
  env: { ...process.env, ZFSN_AI_CONFIG: path.join(tmp, "config.json") },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverLog = "";
child.stdout.on("data", (d) => { serverLog += d; });
child.stderr.on("data", (d) => { serverLog += d; });

async function cleanup() {
  child.kill();
  upstream.close();
  await sleep(200);
  await rm(tmp, { recursive: true, force: true });
}

try {
  const BASE = "http://127.0.0.1:" + PORT;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + "/health"); if (r.ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error("服务未就绪：" + serverLog.slice(-400));

  /* HS256 断言（aud=zfsn-local-ai，exp 在 120 秒内） */
  const b64u = (buf) => Buffer.from(buf).toString("base64url");
  const payload = { aud: "zfsn-local-ai", sub: "u-e2e", name: "测试用户", role: "admin",
    jti: crypto.randomBytes(8).toString("hex"), exp: Math.floor(Date.now() / 1000) + 90 };
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", SECRET).update(head + "." + body).digest("base64url");
  const assertion = head + "." + body + "." + sig;

  const exchange = await fetch(BASE + "/auth/exchange", {
    method: "POST", headers: { "content-type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ assertion })
  });
  const cookie = (exchange.headers.get("set-cookie") || "").split(";")[0];
  check("断言兑换成功并下发会话 cookie", exchange.ok && /^zfsn_ai_sid=/.test(cookie), "HTTP " + exchange.status + " " + cookie.slice(0, 18));

  const h = (extra) => ({ Origin: ORIGIN, cookie, "content-type": "application/json", ...extra });

  /* 建会话 */
  const created = await fetch(BASE + "/api/conversations", {
    method: "POST", headers: h(), body: JSON.stringify({ persona_id: "p1" })
  }).then((r) => r.json());
  const cid = created && created.conversation && created.conversation.id;
  check("创建会话返回 id", typeof cid === "string" && /^[a-f0-9]{32}$/.test(cid), cid);

  /* PATCH 改名：首尾空格 + 连续空格应被归一 */
  const renamed = await fetch(BASE + "/api/conversations/" + cid, {
    method: "PATCH", headers: h(), body: JSON.stringify({ title: "  重命名   会话  " })
  });
  const renamedBody = await renamed.json();
  check("PATCH 改名成功", renamed.ok && renamedBody.conversation.title === "重命名 会话", JSON.stringify(renamedBody));

  const list = await fetch(BASE + "/api/conversations", { headers: h() }).then((r) => r.json());
  check("列表读到新标题", list.conversations.some((c) => c.id === cid && c.title === "重命名 会话"), JSON.stringify(list.conversations[0]));

  /* 边界：空标题 / 61 字标题都应 400 */
  const emptyTitle = await fetch(BASE + "/api/conversations/" + cid, {
    method: "PATCH", headers: h(), body: JSON.stringify({ title: "   " })
  });
  check("空标题被拒（400）", emptyTitle.status === 400, emptyTitle.status);
  const longTitle = await fetch(BASE + "/api/conversations/" + cid, {
    method: "PATCH", headers: h(), body: JSON.stringify({ title: "标".repeat(61) })
  });
  check("超长标题被拒（400）", longTitle.status === 400, longTitle.status);

  /* Origin 校验：PATCH 不带 Origin 必须 403 */
  const noOrigin = await fetch(BASE + "/api/conversations/" + cid, {
    method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ title: "无 Origin" })
  });
  check("PATCH 缺 Origin 被拒（403）", noOrigin.status === 403, noOrigin.status);

  /* 心跳：长连接里应在 15 秒左右出现 event: ping */
  const pingStarted = Date.now();
  const controller = new AbortController();
  const streamRes = await fetch(BASE + "/api/conversations/" + cid + "/messages", {
    method: "POST", headers: { ...h(), Accept: "text/event-stream" },
    body: JSON.stringify({ content: "心跳测试", persona_id: "p1" }), signal: controller.signal
  });
  let seen = "";
  const reader = streamRes.body.getReader();
  const pingOk = await Promise.race([
    (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        seen += new TextDecoder().decode(value);
        if (seen.includes("event: ping")) return true;
      }
      return false;
    })(),
    sleep(20000).then(() => false)
  ]);
  controller.abort();
  check("长连接出现 SSE 心跳", pingOk, "耗时 " + ((Date.now() - pingStarted) / 1000).toFixed(1) + "s");

  /* DELETE：先删消息再删会话 */
  await fetch(BASE + "/api/conversations/" + cid + "/messages", {
    method: "POST", headers: h(), body: JSON.stringify({ content: "留一条消息", persona_id: "p1" })
  }).then((r) => r.body.cancel()).catch(() => {});
  const del = await fetch(BASE + "/api/conversations/" + cid, { method: "DELETE", headers: h() });
  check("DELETE 会话成功", del.ok, del.status);
  const after = await fetch(BASE + "/api/conversations", { headers: h() }).then((r) => r.json());
  check("删除后列表不再包含该会话", !after.conversations.some((c) => c.id === cid), after.conversations.length + " 条");
  const gone = await fetch(BASE + "/api/conversations/" + cid + "/messages", { headers: h() });
  check("删除后读消息返回 404", gone.status === 404, gone.status);

  const failed = results.filter((r) => !r.pass).length;
  console.log("\n结果：" + (results.length - failed) + "/" + results.length + " 通过");
  await cleanup();
  process.exit(failed ? 1 : 0);
} catch (error) {
  console.error("测试异常：", error.message);
  console.error(serverLog.slice(-800));
  await cleanup();
  process.exit(1);
}
