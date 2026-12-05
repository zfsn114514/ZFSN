/* ══════════════════════════════════════════════════════════════
   相册：分类 / 文件夹 / 照片
   公开读由 Worker 转发；写操作必须带管理员会话。
   私密文件夹复用私密作品 PIN 解锁票。
   ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import * as M from "./media.js";

const GALLERY_IMAGE_LIMIT = 12 * 1024 * 1024;
const COMPRESS_THRESHOLD = 2 * 1024 * 1024;
/* 不再限制单次张数，改按整包字节数兜底：Workers 请求体上限 100MB（免费版），
   留 20MB 余量给 multipart 头和压缩误差，超过就提示分批。 */
const MAX_UPLOAD_BYTES = 80 * 1024 * 1024;

const normalizeName = (v, max) => L.clean(v, max || 60);
const normalizeDescription = (v) => L.clean(v, 500);

function rowToCategory(r) {
  return {
    id: r.id,
    name: r.name || "",
    order: Number(r.ord) || 0,
    ts: Number(r.ts),
    time: r.time || ""
  };
}

function rowToFolder(r, counts) {
  const c = counts && counts.get(r.id);
  return {
    id: r.id,
    name: r.name || "",
    descr: r.descr || "",
    categoryId: r.category_id || "",
    private: Number(r.private) ? 1 : 0,
    cover: r.cover || (c && c.cover) || "",
    photos: c ? Number(c.photos) || 0 : 0,
    order: Number(r.ord) || 0,
    ts: Number(r.ts),
    time: r.time || ""
  };
}

function rowToPhoto(r) {
  return {
    id: r.id,
    folderId: r.folder_id,
    categoryId: r.category_id || "",
    title: r.title || "",
    url: "/" + String(r.path || "").replace(/^\/+/, ""),
    thumb: r.thumb ? "/" + String(r.thumb).replace(/^\/+/, "") : "",
    mime: r.mime || "",
    size: Number(r.size) || 0,
    width: r.width ? Number(r.width) : null,
    height: r.height ? Number(r.height) : null,
    compressed: Number(r.compressed) ? 1 : 0,
    originName: r.origin_name || "",
    likes: Number(r.likes) || 0,
    order: Number(r.ord) || 0,
    ts: Number(r.ts),
    time: r.time || ""
  };
}

async function requireAdmin(env, request) {
  return await L.checkToken(env, L.adminTokenOf(request));
}

async function getCategory(env, id) {
  if (!/^[A-Za-z0-9]{8,32}$/.test(String(id || ""))) return null;
  return await env.DB.prepare("SELECT * FROM gallery_categories WHERE id = ?").bind(id).first();
}

async function getFolder(env, id) {
  if (!/^[A-Za-z0-9]{8,32}$/.test(String(id || ""))) return null;
  return await env.DB.prepare("SELECT * FROM gallery_folders WHERE id = ?").bind(id).first();
}

async function getPhoto(env, id) {
  if (!/^[A-Za-z0-9]{8,32}$/.test(String(id || ""))) return null;
  return await env.DB.prepare("SELECT * FROM gallery_photos WHERE id = ?").bind(id).first();
}

async function folderAccessible(env, request, folderId, canSeePrivate) {
  const folder = await getFolder(env, folderId);
  if (!folder) return false;
  if (!Number(folder.private)) return true;
  return await canSeePrivate(env, request);
}

async function photoAccessible(env, request, photoId, canSeePrivate) {
  const photo = await getPhoto(env, photoId);
  if (!photo) return false;
  return await folderAccessible(env, request, photo.folder_id, canSeePrivate);
}

function sniffImageDimensions(u8) {
  if (!u8 || u8.length < 24) return { width: null, height: null };
  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at 16-23
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // JPEG: scan SOF markers for dimensions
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

async function compressImage(u8, ext) {
  if (u8.length <= COMPRESS_THRESHOLD) return { buf: u8, compressed: false, width: null, height: null };
  // Worker 运行时不保证 Canvas / ImageDecoder 可用；浏览器端先按 2MB 压缩，
  // 这里保留服务端阈值判断与元数据，避免在无图像解码 API 的环境崩溃。
  const dim = sniffImageDimensions(u8);
  return { buf: u8, compressed: false, width: dim.width, height: dim.height };
}

async function saveGalleryImage(env, tz, file, folderId, categoryId, title) {
  const label = file && file.name || "未命名";
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!buf.length) throw new Error("图片为空");
  if (buf.length > GALLERY_IMAGE_LIMIT) throw new Error("单张图片不能超过 12MB");

  const ext = M.sniffImage(buf);
  if (!ext) throw new Error("不是有效图片：" + label);

  const compressed = await compressImage(buf, ext);
  const name = M.uploadName(ext, tz);
  const rel = "media/gallery/" + name;
  await M.putObject(env, rel, compressed.buf, M.mimeOf(name));

  const id = L.randomHex(8);
  const ts = L.now();
  const category = await getCategory(env, categoryId);
  const finalCategoryId = category ? category.id : "";

  await env.DB.prepare(
    "INSERT INTO gallery_photos " +
    "(id, folder_id, category_id, title, path, thumb, mime, size, width, height, compressed, origin_name, ord, ts, time) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id, folderId, finalCategoryId, L.clean(title, 120), rel, "",
    M.mimeOf(name), compressed.buf.length, compressed.width, compressed.height,
    compressed.compressed ? 1 : 0, label, 0, ts, L.stamp(ts, tz)
  ).run();

  const folder = await getFolder(env, folderId);
  if (folder && !folder.cover) {
    await env.DB.prepare("UPDATE gallery_folders SET cover = ? WHERE id = ?").bind(rel, folderId).run();
  }
  return rowToPhoto((await getPhoto(env, id)));
}

export async function handleGalleryAPI(request, env, ctx, url, canSeePrivate) {
  const p = url.pathname;
  const method = request.method;
  const tz = Number(env.TZ_OFFSET || 8);
  const ip = L.clientIP(request);

  /* 不是图库接口就立刻让路。
     ⚠ 这里必须先按路径分流：下面「非 GET 一律要求管理员」是图库自己的写保护，
     少了这一步会把站点其它所有 POST（留言 / 评论 / 点赞 / 统计）一起拦成 401。 */
  if (p.indexOf("/api/gallery/") !== 0 && p.indexOf("/api/admin/gallery") !== 0) return null;

  /* ── 公开读：分类 ── */
  if (p === "/api/gallery/categories" && method === "GET") {
    const rs = await env.DB.prepare("SELECT * FROM gallery_categories ORDER BY ord ASC, ts DESC").all();
    return L.ok({ categories: (rs.results || []).map(rowToCategory) });
  }

  /* ── 公开读：文件夹列表；私密文件夹未解锁时只返回隐藏占位 ── */
  if (p === "/api/gallery/folders" && method === "GET") {
    const unlocked = await canSeePrivate(env, request);
    const where = unlocked ? "" : "WHERE private = 0";
    const rs = await env.DB.prepare(
      "SELECT f.*, (SELECT COUNT(*) FROM gallery_photos ph WHERE ph.folder_id = f.id) AS c, " +
      "(SELECT MIN(ph.path) FROM gallery_photos ph WHERE ph.folder_id = f.id) AS cover " +
      "FROM gallery_folders f " + where + " ORDER BY f.ord ASC, f.ts DESC"
    ).all();
    const rows = rs.results || [];
    const counts = new Map(rows.map((r) => [r.id, { photos: Number(r.c) || 0, cover: r.cover || "" }]));
    const folders = rows.map((r) => rowToFolder(r, counts));

    const privateRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM gallery_folders WHERE private = 1").first();
    return L.ok({ folders, hasPrivate: !!(privateRow && Number(privateRow.c) > 0), unlocked });
  }

  /* ── 公开读：某文件夹照片 ── */
  let m = /^\/api\/gallery\/folders\/([A-Za-z0-9]{8,32})\/photos$/.exec(p);
  if (m && method === "GET") {
    const folderId = m[1];
    if (!(await folderAccessible(env, request, folderId, canSeePrivate))) return L.fail("文件夹不存在", 404);
    const rs = await env.DB.prepare("SELECT * FROM gallery_photos WHERE folder_id = ? ORDER BY ord ASC, ts DESC").bind(folderId).all();
    return L.ok({ photos: (rs.results || []).map(rowToPhoto) });
  }

  /* ── 公开读：单张照片 ── */
  m = /^\/api\/gallery\/photos\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && method === "GET") {
    const photo = await getPhoto(env, m[1]);
    if (!photo || !(await folderAccessible(env, request, photo.folder_id, canSeePrivate))) return L.fail("照片不存在", 404);
    return L.ok({ photo: rowToPhoto(photo) });
  }

  /* ── 公开写：照片点赞（同 IP 再点一次即取消）──
     必须放在下面「非 GET 一律要求管理员」那道闸门之前，
     不然访客根本点不动。 */
  m = /^\/api\/gallery\/photos\/([A-Za-z0-9]{8,32})\/like$/.exec(p);
  if (m && method === "POST") {
    const photo = await getPhoto(env, m[1]);
    if (!photo || !(await folderAccessible(env, request, photo.folder_id, canSeePrivate))) {
      return L.fail("照片不存在", 404);
    }
    const who = ip || "0.0.0.0";
    const liked = await env.DB.prepare(
      "SELECT photo_id FROM gallery_likes WHERE photo_id = ? AND ip = ?"
    ).bind(photo.id, who).first();

    if (liked) {
      await env.DB.prepare("DELETE FROM gallery_likes WHERE photo_id = ? AND ip = ?").bind(photo.id, who).run();
      await env.DB.prepare("UPDATE gallery_photos SET likes = MAX(0, likes - 1) WHERE id = ?").bind(photo.id).run();
    } else {
      await env.DB.prepare("INSERT INTO gallery_likes (photo_id, ip, ts) VALUES (?, ?, ?)")
        .bind(photo.id, who, L.now()).run();
      await env.DB.prepare("UPDATE gallery_photos SET likes = likes + 1 WHERE id = ?").bind(photo.id).run();
    }
    const fresh = await getPhoto(env, photo.id);
    return L.ok({ liked: !liked, likes: Number(fresh && fresh.likes) || 0 });
  }

  /* 以下均为管理员写操作。 */
  if (!["GET", "HEAD"].includes(method)) {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);
  }

  /* ── 管理员：分类 ── */
  if (p === "/api/admin/gallery/categories" && method === "POST") {
    let body;
    try { body = await L.readJSON(request, 4000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const name = normalizeName(body && body.name);
    if (!name) return L.fail("请填写分类名称");
    const exist = await env.DB.prepare("SELECT id FROM gallery_categories WHERE name = ?").bind(name).first();
    if (exist) return L.fail("分类已存在");
    const id = L.randomHex(8);
    const ts = L.now();
    await env.DB.prepare("INSERT INTO gallery_categories (id, name, ord, ts, time) VALUES (?, ?, ?, ?, ?)")
      .bind(id, name, Number(body && body.order) || 0, ts, L.stamp(ts, tz)).run();
    return L.ok({ category: rowToCategory(await getCategory(env, id)) });
  }

  m = /^\/api\/admin\/gallery\/categories\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && ["PUT", "POST", "DELETE"].includes(method)) {
    const category = await getCategory(env, m[1]);
    if (!category) return L.fail("分类不存在", 404);
    if (method === "DELETE") {
      await env.DB.prepare("UPDATE gallery_photos SET category_id = '' WHERE category_id = ?").bind(category.id).run();
      await env.DB.prepare("UPDATE gallery_folders SET category_id = '' WHERE category_id = ?").bind(category.id).run();
      await env.DB.prepare("DELETE FROM gallery_categories WHERE id = ?").bind(category.id).run();
      return L.ok({ id: category.id });
    }
    let body;
    try { body = await L.readJSON(request, 4000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const name = normalizeName(body && body.name);
    if (!name) return L.fail("请填写分类名称");
    await env.DB.prepare("UPDATE gallery_categories SET name = ?, ord = ? WHERE id = ?")
      .bind(name, Number(body && body.order) || 0, category.id).run();
    return L.ok({ category: rowToCategory(await getCategory(env, category.id)) });
  }

  /* ── 管理员：文件夹 ── */
  if (p === "/api/admin/gallery/folders" && method === "POST") {
    let body;
    try { body = await L.readJSON(request, 8000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const name = normalizeName(body && body.name);
    if (!name) return L.fail("请填写文件夹名称");
    // 同名相册只允许存在一个：前端「上传时自动建默认相册」一旦并发/先于列表返回就会重复建，
    // 这里命中同名直接复用，不再插新行。
    const same = await env.DB.prepare("SELECT id FROM gallery_folders WHERE name = ? ORDER BY ts ASC LIMIT 1").bind(name).first();
    if (same && same.id) {
      return L.ok({ folder: rowToFolder(await getFolder(env, same.id), new Map()), existed: true });
    }
    const category = await getCategory(env, body && body.categoryId);
    const id = L.randomHex(8);
    const ts = L.now();
    const isPrivate = (body && (body.private === true || body.private === 1 || body.private === "1")) ? 1 : 0;
    await env.DB.prepare(
      "INSERT INTO gallery_folders (id, name, descr, category_id, private, cover, ord, ts, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, name, normalizeDescription(body && body.descr), category ? category.id : "", isPrivate,
      L.clean(body && body.cover, 800), Number(body && body.order) || 0, ts, L.stamp(ts, tz)).run();
    return L.ok({ folder: rowToFolder(await getFolder(env, id), new Map()) });
  }

  m = /^\/api\/admin\/gallery\/folders\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && ["PUT", "POST", "DELETE"].includes(method)) {
    const folder = await getFolder(env, m[1]);
    if (!folder) return L.fail("文件夹不存在", 404);
    if (method === "DELETE") {
      const photos = (await env.DB.prepare("SELECT path, thumb FROM gallery_photos WHERE folder_id = ?").bind(folder.id).all()).results || [];
      await env.DB.prepare("DELETE FROM gallery_photos WHERE folder_id = ?").bind(folder.id).run();
      await env.DB.prepare("DELETE FROM gallery_folders WHERE id = ?").bind(folder.id).run();
      await M.deleteMedia(env, photos.flatMap((ph) => [ph.path, ph.thumb].filter(Boolean)));
      return L.ok({ id: folder.id });
    }
    let body;
    try { body = await L.readJSON(request, 8000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const name = normalizeName(body && body.name, folder.name);
    if (!name) return L.fail("请填写文件夹名称");
    // 改名也不能撞成两个同名相册
    const clash = await env.DB.prepare("SELECT id FROM gallery_folders WHERE name = ? AND id <> ? LIMIT 1").bind(name, folder.id).first();
    if (clash && clash.id) return L.fail("已有同名相册，换个名字吧", 409);
    const category = await getCategory(env, body && body.categoryId);
    const isPrivate = body && body.private !== undefined
      ? ((body.private === true || body.private === 1 || body.private === "1") ? 1 : 0)
      : Number(folder.private) ? 1 : 0;
    await env.DB.prepare(
      "UPDATE gallery_folders SET name = ?, descr = ?, category_id = ?, private = ?, cover = ?, ord = ? WHERE id = ?"
    ).bind(name, normalizeDescription(body && body.descr), category ? category.id : "", isPrivate,
      L.clean(body && body.cover, 800) || folder.cover || "", Number(body && body.order) || 0, folder.id).run();
    return L.ok({ folder: rowToFolder(await getFolder(env, folder.id), new Map()) });
  }

  /* ── 管理员：上传照片 ── */
  m = /^\/api\/admin\/gallery\/folders\/([A-Za-z0-9]{8,32})\/photos$/.exec(p);
  if (m && method === "POST") {
    const folder = await getFolder(env, m[1]);
    if (!folder) return L.fail("文件夹不存在", 404);
    let form;
    try { form = await request.formData(); } catch (_) { return L.fail("上传数据格式错误", 400); }
    const files = [];
    for (const pair of form.entries()) {
      const v = pair[1];
      if (v && typeof v === "object" && typeof v.arrayBuffer === "function") files.push(v);
    }
    if (!files.length) return L.fail("没有收到图片");
    const totalBytes = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    if (totalBytes > MAX_UPLOAD_BYTES) {
      return L.fail("单次上传总大小超过 " + Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) + "MB，请分批上传");
    }

    const category = await getCategory(form.get("categoryId") || "");
    const title = L.clean(form.get("title") || "", 120);
    const saved = [];
    const skipped = [];
    for (const file of files) {
      try {
        saved.push(await saveGalleryImage(env, tz, file, folder.id, category ? category.id : "", title));
      } catch (e) {
        skipped.push((file.name || "未命名") + "（" + ((e && e.message) || "上传失败") + "）");
      }
    }
    if (!saved.length) return L.fail("全部图片都不符合要求" + (skipped.length ? "：" + skipped.join("；") : ""));
    return L.ok({ photos: saved, skipped });
  }

  /* ── 管理员：照片更新 / 删除 / 移动 ── */
  m = /^\/api\/admin\/gallery\/photos\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && ["PUT", "POST", "DELETE"].includes(method)) {
    const photo = await getPhoto(env, m[1]);
    if (!photo) return L.fail("照片不存在", 404);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM gallery_photos WHERE id = ?").bind(photo.id).run();
      await M.deleteMedia(env, [photo.path, photo.thumb].filter(Boolean));
      return L.ok({ id: photo.id });
    }
    let body;
    try { body = await L.readJSON(request, 8000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const folder = body && body.folderId ? await getFolder(env, body.folderId) : await getFolder(env, photo.folder_id);
    if (!folder) return L.fail("目标文件夹不存在", 400);
    const category = await getCategory(env, body && body.categoryId);
    await env.DB.prepare(
      "UPDATE gallery_photos SET folder_id = ?, category_id = ?, title = ?, ord = ? WHERE id = ?"
    ).bind(folder.id, category ? category.id : "", L.clean(body && body.title, 120),
      Number(body && body.order) || 0, photo.id).run();
    return L.ok({ photo: rowToPhoto(await getPhoto(env, photo.id)) });
  }

  return null;
}

export { photoAccessible, GALLERY_IMAGE_LIMIT, COMPRESS_THRESHOLD };
