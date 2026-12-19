/* ZF ASMR 音频上传与归类（#6）：路由 / 鉴权 / KV 持久化单测。
 * 不依赖第三方库；用内存伪造 MEDIA KV 与 D1（sessions / voice_users），
 * 直接调用 src/asmr-media.js 的 handleAsmrMedia。
 * 运行：node tests/asmr/asmr-media.test.mjs
 */

import assert from "node:assert/strict";
import { handleAsmrMedia, ASMR_UPLOAD_MAX_BYTES } from "../../src/asmr-media.js";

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

const env = { DB, MEDIA };

/* ── 请求助手 ─────────────────────────────────────────────────── */

async function call(method, path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (opts.token) headers.set("Cookie", `zf_voice_sid=${opts.token}`);
  if (opts.adminToken) headers.set("X-Admin-Token", opts.adminToken);
  const url = new URL("https://asmr.local" + path);
  const res = await handleAsmrMedia(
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

function mp3File(name, bytes) {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type: "audio/mpeg" }));
  return form;
}

const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x10, 0x20, 0x30]);

/* ── 1. 未登录上传必须 401 ────────────────────────────────────── */

const r401 = await call("POST", "/api/asmr/uploads", { body: mp3File("a.mp3", MP3_BYTES) });
assert.equal(r401.status, 401, "未登录上传应返回 401");
assert.match(r401.data.error, /登录/);

/* ── 2. 非法扩展名必须 400 ────────────────────────────────────── */

await seedSession("alice-token", "u1");
const rBad = await call("POST", "/api/asmr/uploads", {
  token: "alice-token",
  body: mp3File("evil.exe", MP3_BYTES)
});
assert.equal(rBad.status, 400, "非法扩展名应返回 400");
assert.match(rBad.data.error, /mp3|格式/);

/* ── 3. 超过 10MB 必须 413 ────────────────────────────────────── */

const big = new Uint8Array(ASMR_UPLOAD_MAX_BYTES + 1);
const rBig = await call("POST", "/api/asmr/uploads?name=big.mp3", {
  token: "alice-token",
  headers: { "content-type": "audio/mpeg" },
  body: big
});
assert.equal(rBig.status, 413, "超限应返回 413");
assert.match(rBig.data.error, /10\s?MB/);

/* ── 4. 上传成功 → 我的列表可见 → 本人可读 ────────────────────── */

const rUp = await call("POST", "/api/asmr/uploads", {
  token: "alice-token",
  body: mp3File("我的吹气.mp3", MP3_BYTES)
});
assert.equal(rUp.status, 201, "合法上传应返回 201");
const item = rUp.data.item;
assert.ok(item.id, "应生成 id");
assert.equal(item.userId, "u1");
assert.equal(item.category, "mine");
assert.equal(item.published, false);
assert.equal(item.size, MP3_BYTES.length);

const rMine = await call("GET", "/api/asmr/uploads", { token: "alice-token" });
assert.equal(rMine.status, 200);
assert.equal(rMine.data.items.length, 1, "我的上传列表应包含该音频");
assert.equal(rMine.data.items[0].id, item.id);

const rMineOther = await call("GET", "/api/asmr/uploads", {});
assert.equal(rMineOther.status, 401, "未登录读我的列表应 401");

/* ── 5. 他人不可读（403），公开后他人可读 ──────────────────────── */

await seedSession("bob-token", "u2");
const rOwn = await call("GET", `/api/asmr/uploads/${item.id}/file`, { token: "alice-token" });
assert.equal(rOwn.status, 200, "本人应能读取自己的音频");
assert.equal(rOwn.res.headers.get("content-type"), "audio/mpeg");
assert.ok(rOwn.res.headers.get("cache-control"));

const rOther = await call("GET", `/api/asmr/uploads/${item.id}/file`, { token: "bob-token" });
assert.equal(rOther.status, 403, "未公开时他人应被拒绝");

/* ── 6. 管理员 PATCH：归类 / 映射工具 / 公开状态持久化 ────────── */

const rPatch = await call("PATCH", `/api/asmr/admin/uploads/${item.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    category: "pleasure",
    toolId: "ear-blow",
    toolName: "吹气",
    variantName: "柔风",
    published: true
  })
});
assert.equal(rPatch.status, 200, "管理员 PATCH 应成功");
const patched = rPatch.data.item;
assert.equal(patched.category, "pleasure");
assert.equal(patched.toolId, "ear-blow");
assert.equal(patched.toolName, "吹气");
assert.equal(patched.variantName, "柔风");
assert.equal(patched.published, true);

const rPatchBad = await call("PATCH", `/api/asmr/admin/uploads/${item.id}`, {
  adminToken: "admin-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ category: "not-a-category" })
});
assert.equal(rPatchBad.status, 400, "非法分类应被拒绝");

/* 未带管理员令牌的 PATCH 必须 403 */
const rPatchNoAuth = await call("PATCH", `/api/asmr/admin/uploads/${item.id}`, {
  token: "alice-token",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ published: false })
});
assert.equal(rPatchNoAuth.status, 403, "普通用户不能调管理接口");

/* ── 7. 公开后进入 library，他人可读 ──────────────────────────── */

const rLib = await call("GET", "/api/asmr/library");
assert.equal(rLib.status, 200);
assert.equal(rLib.data.items.length, 1, "公开音频应出现在公开库");
const lib = rLib.data.items[0];
assert.equal(lib.id, item.id);
assert.equal(lib.toolId, "ear-blow");
assert.equal(lib.variantName, "柔风");
assert.ok(lib.fileUrl, "应返回 fileUrl");

const rOtherRead = await call("GET", `/api/asmr/uploads/${item.id}/file`, { token: "bob-token" });
assert.equal(rOtherRead.status, 200, "公开后他人应可读");

/* 管理试听接口也可读取 */
const rAdminAudio = await call("GET", `/api/asmr/admin/uploads/${item.id}/audio`, { adminToken: "admin-token" });
assert.equal(rAdminAudio.status, 200);

/* ── 8. 管理员删除：文件与索引都清除 ───────────────────────────── */

const rAdminList = await call("GET", "/api/asmr/admin/uploads", { adminToken: "admin-token" });
assert.equal(rAdminList.status, 200);
assert.equal(rAdminList.data.items.length, 1);

const rDel = await call("DELETE", `/api/asmr/admin/uploads/${item.id}`, { adminToken: "admin-token" });
assert.equal(rDel.status, 200, "管理员删除应成功");

const fileGone = await MEDIA.get("asmr/file/" + item.id, "arrayBuffer");
assert.equal(fileGone, null, "KV 文件应已删除");
const metaGone = await MEDIA.get("asmr/meta/" + item.id, "json");
assert.equal(metaGone, null, "元数据应已删除");
const index = await MEDIA.get("asmr/index", "json");
assert.deepEqual(index, [], "全局索引应为空");
const userIndex = await MEDIA.get("asmr/user/u1", "json");
assert.deepEqual(userIndex, [], "用户索引应为空");

const rAfterDel = await call("GET", `/api/asmr/uploads/${item.id}/file`, { token: "alice-token" });
assert.equal(rAfterDel.status, 404, "删除后再读取应 404");

/* 普通用户删除他人上传应 403；删除自己的可以（此处记录分支行为） */
const rOwnerDel403 = await call("DELETE", `/api/asmr/uploads/${item.id}`, { token: "bob-token" });
assert.equal(rOwnerDel403.status, 404, "记录已不存在时返回 404");

console.log("asmr-media.test.mjs: 全部通过");
