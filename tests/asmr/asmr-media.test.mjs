/* ZF ASMR 音频上传与归类（#6）：路由 / 鉴权 / KV 持久化单测。
 * 新权限模型：普通用户上传 / 列表 / 删除一律 403；音频仅管理员或被
 * 当前 CMS 配置的工具变体引用后公开可读；library 非管理员返回空列表。
 * 不依赖第三方库；用内存伪造 MEDIA KV 与 D1（sessions 管理员令牌），
 * 直接调用 src/asmr-media.js 与 src/asmr-cms.js。
 * 运行：node --no-warnings tests/asmr/asmr-media.test.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleAsmrMedia, ASMR_UPLOAD_MAX_BYTES } from "../../src/asmr-media.js";
import { handleAsmrCms } from "../../src/asmr-cms.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/* ── 伪造数据库（voice_sessions JOIN voice_users；sessions 管理员令牌）── */

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const USERS = [
  { id: "u1", username: "alice", display_name: "Alice", role: "user", status: "active" },
  { id: "u2", username: "bob", display_name: "Bob", role: "user", status: "active" }
];

const voiceSessions = [];
const adminSessions = { "admin-token": Date.now() + 3600_000 };

async function seedSession(token, userId) {
  voiceSessions.push({ token_hash: await sha256Hex(token), user_id: userId, exp: Date.now() + 3600_000 });
}

const DB = {
  prepare(sql) {
    const run = {
      async first() {
        if (/voice_sessions/.test(sql)) {
          const [th, now] = this._args;
          const s = voiceSessions.find((x) => x.token_hash === th && x.exp > now);
          return s ? USERS.find((u) => u.id === s.user_id) || null : null;
        }
        if (/FROM sessions/.test(sql)) {
          const exp = adminSessions[this._args[0]];
          return exp ? { exp } : null;
        }
        return null;
      },
      async all() { return { results: [] }; },
      async run() { return { success: true, meta: { changes: 1 } }; }
    };
    return {
      bind(...args) { run._args = args; return run; },
      first: run.first,
      all: run.all,
      run: run.run
    };
  }
};

/* ── 伪造 KV ──────────────────────────────────────────────────── */

const mediaStore = new Map();
const MEDIA = {
  async put(k, v) { mediaStore.set(k, v); },
  async get(k, type) {
    const v = mediaStore.get(k);
    if (v === undefined) return null;
    if (type === "arrayBuffer") return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    if (type === "json") {
      try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return null; }
    }
    return v;
  },
  async delete(k) { mediaStore.delete(k); },
  async list() { return { keys: [...mediaStore.keys()].map((name) => ({ name })) }; }
};

/* ── 伪造静态资源绑定：默认快照（供分类白名单读取）───────────────── */

const ASSETS = {
  async fetch(req) {
    const u = typeof req === "string" ? req : req.url;
    let pathname = u;
    try { pathname = new URL(u, "https://assets.internal").pathname; } catch (_) { pathname = u; }
    if (pathname === "/asmr/data/cms-defaults.json") {
      const body = fs.readFileSync(path.join(ROOT, "asmr/data/cms-defaults.json"), "utf8");
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 404 });
  }
};

const env = { DB, MEDIA, ASSETS };

/* ── 请求助手 ─────────────────────────────────────────────────── */

async function call(handler, method, path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (opts.token) headers.set("Cookie", `zf_voice_sid=${opts.token}`);
  if (opts.adminToken) headers.set("X-Admin-Token", opts.adminToken);
  const url = new URL("https://asmr.local" + path);
  const res = await handler(
    new Request(url.toString(), { method, headers, body: opts.body }),
    env, {}, url
  );
  assert.ok(res, "路由应返回 Response，而不是 null");
  let data = null;
  const ct = res.headers.get("content-type") || "";
  if (ct.indexOf("application/json") === 0) {
    try { data = await res.json(); } catch { data = null; }
  }
  return { status: res.status, data, res };
}

const callMedia = (method, path, opts) => call(handleAsmrMedia, method, path, opts);
const callCms = (method, path, opts) => call(handleAsmrCms, method, path, { adminToken: "admin-token", ...opts });

function mp3File(name, bytes) {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type: "audio/mpeg" }));
  return form;
}

const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x10, 0x20, 0x30]);

async function adminUpload(name) {
  const r = await callMedia("POST", "/api/asmr/admin/uploads", {
    adminToken: "admin-token",
    body: mp3File(name, MP3_BYTES)
  });
  assert.equal(r.status, 201, "管理员上传应返回 201");
  return r.data.item;
}

/* ── 1. 普通用户上传一律 403（未登录 / 已登录均拒绝）────────────── */

const rAnonUp = await callMedia("POST", "/api/asmr/uploads", { body: mp3File("a.mp3", MP3_BYTES) });
assert.equal(rAnonUp.status, 403, "未登录上传应 403");
assert.match(rAnonUp.data.error, /仅管理员/);

await seedSession("alice-token", "u1");
const rUserUp = await callMedia("POST", "/api/asmr/uploads", {
  token: "alice-token",
  body: mp3File("x.mp3", MP3_BYTES)
});
assert.equal(rUserUp.status, 403, "普通用户上传应 403");

/* ── 2. 列表 / 删除非管理员 403 ────────────────────────────────── */

const rListAnon = await callMedia("GET", "/api/asmr/uploads");
assert.equal(rListAnon.status, 403, "未登录读上传列表应 403");
const rListUser = await callMedia("GET", "/api/asmr/uploads", { token: "alice-token" });
assert.equal(rListUser.status, 403, "普通用户读上传列表应 403");

const rDelUser = await callMedia("DELETE", "/api/asmr/uploads/abcdef123456", { token: "alice-token" });
assert.equal(rDelUser.status, 403, "普通用户删除应 403");

/* ── 3. library 非管理员返回空列表 ────────────────────────────── */

const rLibAnon = await callMedia("GET", "/api/asmr/library");
assert.equal(rLibAnon.status, 200);
assert.deepEqual(rLibAnon.data.items, [], "非管理员 library 不暴露任何上传");

/* ── 4. 管理员上传：私有记录他人不可读，管理员可读 ──────────────── */

const priv = await adminUpload("私有后台.mp3");
await seedSession("bob-token", "u2");

const rPrivOther = await callMedia("GET", `/api/asmr/uploads/${priv.id}/file`, { token: "bob-token" });
assert.equal(rPrivOther.status, 403, "未被配置引用的他人上传不可读");
const rPrivAdmin = await callMedia("GET", `/api/asmr/uploads/${priv.id}/file`, { adminToken: "admin-token" });
assert.equal(rPrivAdmin.status, 200, "管理员可读");
assert.equal(rPrivAdmin.res.headers.get("content-type"), "audio/mpeg");

const rAdminList = await callMedia("GET", "/api/asmr/admin/uploads", { adminToken: "admin-token" });
assert.equal(rAdminList.status, 200);
assert.equal(rAdminList.data.items.length, 1);

/* ── 5. 被 CMS 工具变体引用后公开可读；未引用仍 403 ────────────── */

const linked = await adminUpload("待引用.mp3");
const unlinked = await adminUpload("未引用.mp3");

const rUnlinked = await callMedia("GET", `/api/asmr/uploads/${unlinked.id}/file`, { token: "bob-token" });
assert.equal(rUnlinked.status, 403, "未引用上传仍应 403");

const rLink = await callCms("POST", "/api/asmr/admin/cms/tools", {
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    name: "引用工具", category: "pleasure",
    variants: [{ uploadId: linked.id, name: "标准" }]
  })
});
assert.equal(rLink.status, 200, "挂接上传为工具变体应成功");

const rLinked = await callMedia("GET", `/api/asmr/uploads/${linked.id}/file`, { token: "bob-token" });
assert.equal(rLinked.status, 200, "被配置变体引用后非管理员可读");
const rLinkedAdmin = await callMedia("GET", `/api/asmr/uploads/${linked.id}/file`, { adminToken: "admin-token" });
assert.equal(rLinkedAdmin.status, 200);

/* ── 6. 管理员 PATCH：归类 / 循环 / 增益校验 ───────────────────── */

const rPatch = await callMedia("PATCH", `/api/asmr/admin/uploads/${linked.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    category: "pleasure", toolId: "ear-blow", toolName: "吹气",
    variantName: "柔风", loopStart: 1.25, loopEnd: 3.5, gain: 1.5
  })
});
assert.equal(rPatch.status, 200, "合法归类 / 循环 / 增益应保存");
const patched = rPatch.data.item;
assert.equal(patched.category, "pleasure");
assert.equal(patched.toolId, "ear-blow");
assert.equal(patched.variantName, "柔风");
assert.equal(patched.loopStart, 1.25);
assert.equal(patched.loopEnd, 3.5);
assert.equal(patched.gain, 1.5);

// 非法分类 → 400
const rPatchBadCat = await callMedia("PATCH", `/api/asmr/admin/uploads/${linked.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ category: "not-a-category" })
});
assert.equal(rPatchBadCat.status, 400, "非法分类应被拒绝");

// 非管理员 PATCH → 403
const rPatchNoAuth = await callMedia("PATCH", `/api/asmr/admin/uploads/${linked.id}`, {
  token: "alice-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ published: false })
});
assert.equal(rPatchNoAuth.status, 403, "普通用户不能调管理接口");

// 循环区间与增益越界
const ss = await adminUpload("单边循环.mp3");
const rLoopBad2 = await callMedia("PATCH", `/api/asmr/admin/uploads/${ss.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ loopStart: 1 })
});
assert.equal(rLoopBad2.status, 400, "循环起点与终点需同时填写");

const rLoopBad1 = await callMedia("PATCH", `/api/asmr/admin/uploads/${linked.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ loopStart: 3, loopEnd: 3 })
});
assert.equal(rLoopBad1.status, 400, "起点等于终点应被拒绝");

const rGainBad1 = await callMedia("PATCH", `/api/asmr/admin/uploads/${linked.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ gain: 5 })
});
assert.equal(rGainBad1.status, 400, "增益 > 4 应被拒绝");
const rGainBad2 = await callMedia("PATCH", `/api/asmr/admin/uploads/${linked.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ gain: 0.1 })
});
assert.equal(rGainBad2.status, 400, "增益 < 0.25 应被拒绝");

/* ── 7. 批量归类 ───────────────────────────────────────────────── */

const b1 = await adminUpload("批量一.mp3");
const b2 = await adminUpload("批量二.mp3");
const rBatch = await callMedia("POST", "/api/asmr/admin/uploads/batch", {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    ids: [b1.id, b2.id],
    patch: { category: "fire", toolId: "stream", toolName: "溪流", variantName: "急湍",
      loopStart: 0, loopEnd: 2.4, gain: 0.8 }
  })
});
assert.equal(rBatch.status, 200);
assert.equal(rBatch.data.updated, 2, "两条都应更新");
assert.deepEqual(rBatch.data.failed, []);

const rAdminList2 = await callMedia("GET", "/api/asmr/admin/uploads", { adminToken: "admin-token" });
const byId = Object.fromEntries(rAdminList2.data.items.map((x) => [x.id, x]));
for (const id of [b1.id, b2.id]) {
  const m = byId[id];
  assert.equal(m.category, "fire");
  assert.equal(m.toolId, "stream");
  assert.equal(m.variantName, "急湍");
  assert.equal(m.loopStart, 0);
  assert.equal(m.loopEnd, 2.4);
  assert.equal(m.gain, 0.8);
}

// 批量：非法分类记入 failed；空 ids → 400；越权 → 403
const rBatchBad = await callMedia("POST", "/api/asmr/admin/uploads/batch", {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ids: [b1.id], patch: { category: "nope" } })
});
assert.equal(rBatchBad.status, 200);
assert.equal(rBatchBad.data.updated, 0);
assert.equal(rBatchBad.data.failed.length, 1, "非法分类应记入 failed");

const rBatchEmpty = await callMedia("POST", "/api/asmr/admin/uploads/batch", {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ids: [], patch: { category: "fire" } })
});
assert.equal(rBatchEmpty.status, 400, "空 ids 应被拒绝");

const rBatchNoAuth = await callMedia("POST", "/api/asmr/admin/uploads/batch", {
  token: "alice-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ids: [b1.id], patch: { category: "fire" } })
});
assert.equal(rBatchNoAuth.status, 403, "普通用户不能调批量接口");

/* ── 8. 管理员删除：文件 / 元数据 / 索引全部清除 ────────────────── */

const rDel = await callMedia("DELETE", `/api/asmr/admin/uploads/${priv.id}`, { adminToken: "admin-token" });
assert.equal(rDel.status, 200, "管理员删除应成功");

const fileGone = await MEDIA.get("asmr/file/" + priv.id, "arrayBuffer");
assert.equal(fileGone, null, "KV 文件应已删除");
const metaGone = await MEDIA.get("asmr/meta/" + priv.id, "json");
assert.equal(metaGone, null, "元数据应已删除");
const index = await MEDIA.get("asmr/index", "json");
assert.ok(Array.isArray(index) && !index.includes(priv.id), "全局索引应不含已删记录");

const rAfterDel = await callMedia("GET", `/api/asmr/uploads/${priv.id}/file`, { adminToken: "admin-token" });
assert.equal(rAfterDel.status, 404, "删除后再读取应 404");

console.log("asmr-media.test.mjs: 全部通过");
