/* ══════════════════════════════════════════════════════════════
   站点头像库：后台上传的裁剪结果归档留存，手动删除前一直可选。
   当前使用中的头像路径由 appearance 设置保存。
   ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import * as M from "./media.js";

const AVATAR_MEDIA_PREFIX = "media/site-avatars/";

const AVATAR_LIMIT = 8 * 1024 * 1024;

function rowToAvatar(r) {
  return {
    id: r.id,
    path: "/" + String(r.path || "").replace(/^\/+/, ""),
    mime: r.mime || "",
    size: Number(r.size) || 0,
    width: r.width ? Number(r.width) : null,
    height: r.height ? Number(r.height) : null,
    originName: r.origin_name || "",
    ts: Number(r.ts),
    time: r.time || ""
  };
}

async function requireAdmin(env, request) {
  return await L.checkToken(env, L.adminTokenOf(request));
}

function sniffDimensions(u8) {
  if (!u8 || u8.length < 24) return { width: null, height: null };
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (u8[0] === 0xff && u8[1] === 0xd8) {
    let i = 2;
    while (i + 9 < u8.length) {
      if (u8[i] !== 0xff) break;
      const marker = u8[i + 1];
      const len = (u8[i + 2] << 8) | u8[i + 3];
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) };
      }
      i += 2 + len;
    }
  }
  return { width: null, height: null };
}

async function getAvatar(env, id) {
  if (!/^[A-Za-z0-9]{8,32}$/.test(String(id || ""))) return null;
  return await env.DB.prepare("SELECT * FROM site_avatars WHERE id = ?").bind(id).first();
}

export async function handleSiteAvatarsAPI(request, env, ctx, url) {
  const p = url.pathname;
  const method = request.method.toUpperCase();
  const tz = Number(env.TZ_OFFSET || 8);

  if (!p.match(/^\/api\/admin\/avatars(\/[A-Za-z0-9]{8,32})?$/)) return null;

  if (p === "/api/admin/avatars" && method === "GET") {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);
    const rs = await env.DB.prepare("SELECT * FROM site_avatars ORDER BY ts DESC").all();
    return L.ok({ avatars: (rs.results || []).map(rowToAvatar) });
  }

  if (p === "/api/admin/avatars" && method === "POST") {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);

    let form;
    try { form = await request.formData(); } catch (_) { return L.fail("上传数据格式错误", 400); }

    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") return L.fail("请选择头像图片");

    const buf = new Uint8Array(await file.arrayBuffer());
    if (!buf.length) return L.fail("图片为空");
    if (buf.length > AVATAR_LIMIT) return L.fail("头像不能超过 8MB");

    const ext = M.sniffImage(buf);
    if (!ext) return L.fail("只支持 PNG、JPEG、WebP、GIF、AVIF 图片");

    const dim = sniffDimensions(buf);
    const name = M.uploadName(ext, tz);
    const rel = AVATAR_MEDIA_PREFIX + name;
    await M.putObject(env, rel, buf, M.mimeOf(name));

    const id = L.randomHex(8);
    const ts = L.now();
    await env.DB.prepare(
      "INSERT INTO site_avatars (id, path, mime, size, width, height, origin_name, ts, time) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      id, rel, M.mimeOf(name), buf.length, dim.width, dim.height,
      L.clean(file.name || "未命名", 120), ts, L.stamp(ts, tz)
    ).run();

    return L.ok({ avatar: rowToAvatar(await getAvatar(env, id)) });
  }

  const m = /^\/api\/admin\/avatars\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && method === "DELETE") {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);
    const avatar = await getAvatar(env, m[1]);
    if (!avatar) return L.fail("头像不存在", 404);

    const mediaKey = String(avatar.path || "").replace(/^\/+/, "");
    if (mediaKey.indexOf(AVATAR_MEDIA_PREFIX) !== 0) return L.fail("头像路径无效", 400);
    await env.MEDIA.delete(mediaKey);
    await env.MEDIA.delete(mediaKey + "!0");
    await env.DB.prepare("DELETE FROM site_avatars WHERE id = ?").bind(avatar.id).run();
    return L.ok({ id: avatar.id });
  }

  return null;
}

