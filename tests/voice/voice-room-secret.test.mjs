import assert from "node:assert/strict";
import { roomSecret, signRoomTicket, verifyRoomTicket } from "../../src/voice-core.js";

assert.equal(roomSecret({}), null, "缺少独立房间密钥时不得回退到其他密钥");
assert.equal(roomSecret({ VOICE_CAPTCHA_SECRET: "captcha-secret" }), null);
await assert.rejects(
  () => signRoomTicket({}, { u: "user-1", c: "room-1", r: "admin" }),
  /VOICE_ROOM_SECRET/
);

const env = { VOICE_ROOM_SECRET: "room-secret-".padEnd(40, "x") };
const ticket = await signRoomTicket(env, { u: "user-1", c: "room-1", r: "user" });
assert.ok(await verifyRoomTicket(env, ticket, "room-1"));
assert.equal(await verifyRoomTicket({ VOICE_ROOM_SECRET: "another-secret".padEnd(40, "y") }, ticket, "room-1"), null);
assert.equal(await verifyRoomTicket(env, ticket, "different-room"), null);

console.log("voice-room-secret.test: ok");