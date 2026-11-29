/* 真实链路验证：local-ai + 本机 Ollama，走完整「断言 → 建会话 → 流式对话」
 * 用法：node tools/dev/check_local_ai_ollama.mjs
 * 依赖：local-ai/config.json 已配置；Ollama 在 11434 上跑着 model 指定的模型。 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const cfg = JSON.parse(await readFile(path.join(ROOT, "local-ai/config.json"), "utf8"));
const BASE = process.argv[2] || ("http://" + cfg.host + ":" + cfg.port);
const REMOTE = !/^http:\/\/127\.0\.0\.1/.test(BASE);
const ORIGIN = cfg.siteOrigin;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? "✔ " : "✘ ") + name + (detail === undefined ? "" : "  — " + detail));
}

/* 如果 8787 上已经有服务在跑（正式用），直接复用，避免端口冲突 */
let reuse = REMOTE;
try { reuse = reuse || (await fetch(BASE + "/health", { signal: AbortSignal.timeout(2000) })).ok; } catch {}

const child = reuse ? null : spawn(process.execPath, [path.join(ROOT, "local-ai/server.mjs")], {
  env: { ...process.env, ZFSN_AI_CONFIG: path.join(ROOT, "local-ai/config.json") },
  stdio: ["ignore", "pipe", "pipe"]
});
let log = "";
if (child) { child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; }); }

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + "/health")).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error("服务未就绪：" + log.slice(-300));

  const health = await fetch(BASE + "/health").then((r) => r.json());
  check("服务健康检查通过", health.ok === true, JSON.stringify(health));

  const b64u = (v) => Buffer.from(v).toString("base64url");
  const payload = { aud: "zfsn-local-ai", sub: "u-local-check", name: "本机验证", role: "user",
    jti: crypto.randomBytes(8).toString("hex"), exp: Math.floor(Date.now() / 1000) + 90 };
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", cfg.bridgeSecret).update(head + "." + body).digest("base64url");
  const exchange = await fetch(BASE + "/auth/exchange", {
    method: "POST", headers: { "content-type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ assertion: head + "." + body + "." + sig })
  });
  const cookie = (exchange.headers.get("set-cookie") || "").split(";")[0];
  check("身份兑换通过", exchange.ok && cookie.startsWith("zfsn_ai_sid="), "HTTP " + exchange.status);

  const h = { Origin: ORIGIN, cookie, "content-type": "application/json" };
  const personas = await fetch(BASE + "/api/personas", { headers: h }).then((r) => r.json());
  const personaId = personas.personas && personas.personas[0] && personas.personas[0].id;
  check("能读到可用人格", typeof personaId === "string", (personas.personas || []).map((p) => p.name).join(","));

  const conv = await fetch(BASE + "/api/conversations", {
    method: "POST", headers: h, body: JSON.stringify({ persona_id: personaId })
  }).then((r) => r.json());
  const cid = conv.conversation && conv.conversation.id;
  check("能创建会话", typeof cid === "string", cid);

  /* 真跑一次模型：等到 done 或 90 秒超时 */
  const started = Date.now();
  const res = await fetch(BASE + "/api/conversations/" + cid + "/messages", {
    method: "POST", headers: { ...h, Accept: "text/event-stream" },
    body: JSON.stringify({ content: "你是什么模型？用一句话介绍自己，然后算一下 2+3 等于几。", persona_id: personaId })
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  const timedOut = await Promise.race([
    (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return false;
        raw += decoder.decode(value);
        if (raw.includes("event: done")) return false;
      }
    })(),
    sleep(90000).then(() => true)
  ]);
  const deltas = [...raw.matchAll(/event: delta\ndata: ({"content":.*?})\n/g)]
    .map((m) => { try { return JSON.parse(m[1]).content; } catch { return ""; } }).join("");
  const errEvent = [...raw.matchAll(/event: error\ndata: (.*)\n/g)].map((m) => m[1]).join("");
  check("模型真的返回了内容", deltas.trim().length > 0 && !errEvent,
    (errEvent || "空回答").slice(0, 120) + " · " + ((Date.now() - started) / 1000).toFixed(1) + "s");
  if (deltas.trim()) console.log("\n模型回答：\n" + deltas.trim().slice(0, 400) + "\n");

  /* 会话重排：发过消息的会话应该排到列表最前 */
  const list = await fetch(BASE + "/api/conversations", { headers: h }).then((r) => r.json());
  check("会话列表包含本次会话", list.conversations.some((c) => c.id === cid), list.conversations.length + " 条");

  await fetch(BASE + "/api/conversations/" + cid, { method: "DELETE", headers: h }).catch(() => {});
  const failed = results.filter((r) => !r.pass).length;
  console.log("\n结果：" + (results.length - failed) + "/" + results.length + " 通过");
  if (child) child.kill();
  process.exit(failed ? 1 : 0);
} catch (error) {
  console.error("验证异常：", error.message);
  console.error(log.slice(-600));
  if (child) child.kill();
  process.exit(1);
}


