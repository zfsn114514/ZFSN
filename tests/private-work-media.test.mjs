import assert from "node:assert/strict";
import { handleMedia } from "../src/index.js";
import { putObject } from "../src/media.js";

const rows = [
  { private: 0, images: JSON.stringify(["media/works/image/public.png"]), video: "", files: "[]" },
  { private: 1, images: JSON.stringify(["media/works/image/private.png"]), video: "", files: "[]" }
];
const sessions = new Set(["admin-session-token"]);
const DB = {
  prepare(sql) {
    return {
      async all() { return { results: rows }; },
      async first() {
        if (sql.includes("SELECT exp FROM sessions")) {
          return sessions.has("admin-session-token") ? { exp: Date.now() + 60000 } : null;
        }
        return null;
      },
      bind() { return this; }
    };
  }
};
const store = new Map();
const MEDIA = {
  async put(key, value) { store.set(key, value); },
  async get(key, type) {
    if (!store.has(key)) return null;
    const value = store.get(key);
    if (type === "json") return JSON.parse(value);
    if (type === "arrayBuffer") return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    return value;
  }
};
const env = { DB, MEDIA };
await putObject(env, "media/works/image/public.png", new Uint8Array([1,2,3,4]), "image/png");
await putObject(env, "media/works/image/private.png", new Uint8Array([5,6,7,8]), "image/png");

const call = (path, headers = {}) => {
  const request = new Request("https://site.test/" + path, { headers });
  return handleMedia(request, env, new URL(request.url));
};

let response = await call("media/works/image/public.png");
assert.equal(response.status, 200, "公开作品媒体应可访问");
response = await call("media/works/image/private.png");
assert.equal(response.status, 404, "私密作品媒体未解锁必须隐藏");
response = await call("media/works/image/private.png", { "x-admin-token": "admin-session-token" });
assert.equal(response.status, 200, "管理员登录后可访问私密作品媒体");
assert.equal(response.headers.get("cache-control"), "private, no-store",
  "私密媒体即使授权访问也不得进入共享缓存");
response = await call("media/works/image/private.png", { range: "bytes=1-2" });
assert.equal(response.status, 404, "Range 请求也必须经过私密鉴权");
response = await call("media/works/image/orphan.png");
assert.equal(response.status, 404, "D1 未关联的孤儿媒体不得公开");

console.log("private-work-media.test: ok");