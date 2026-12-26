import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readJSON, rateAllow } from "../src/lib.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(path.join(root, "schema/0001_init.sql"), "utf8"));
const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    const wrap = (args) => ({
      async first() { return stmt.get(...args) ?? null; },
      async run() { const r = stmt.run(...args); return { meta: { changes: Number(r.changes) || 0 } }; }
    });
    return Object.assign(wrap([]), { bind(...args) { return wrap(args); } });
  }
};

const outcomes = await Promise.all(Array.from({ length: 50 }, () => rateAllow({ DB }, "parallel-test", 5, 60000)));
assert.equal(outcomes.filter(Boolean).length, 5, "并发请求只能有 5 个通过");

const noLengthBody = new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode('{"data":"this is too long"}'));
    controller.close();
  }
});
const tooLargeRequest = new Request("https://site.test/api", {
  method: "POST", body: noLengthBody, duplex: "half"
});
await assert.rejects(() => readJSON(tooLargeRequest, 8), (e) => e && e.tooBig === true);

const validRequest = new Request("https://site.test/api", {
  method: "POST", headers: { "content-type": "application/json" }, body: '{"ok":true}'
});
assert.deepEqual(await readJSON(validRequest, 32), { ok: true });

console.log("lib-security.test: ok");