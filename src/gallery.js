/* ══════════════════════════════════════════════════════════════
   相册：分类 / 文件夹 / 照片
   公开读由 Worker 转发；写操作必须带管理员会话。
   私密文件夹复用私密作品 PIN 解锁票。
   ══════════════════════════════════════════════════════════════ */

import * as L from "./lib.js";
import * as M from "./media.js";

/* 单张图片上限：相册走 multipart，受 Worker 100MB 请求体与 128MB 内存约束，
   32MB 留足 formData + 压缩拷贝的余量（GIF 不压缩，按原字节落盘）。 */
const GALLERY_IMAGE_LIMIT = 32 * 1024 * 1024;
const COMPRESS_THRESHOLD = 2 * 1024 * 1024;
/* 不再限制单次张数，改按整包字节数兜底：整包 multipart 会整体进内存，
   48MB 加上单图的拷贝仍在 128MB 安全线内，超过就提示分批。 */
const MAX_UPLOAD_BYTES = 48 * 1024 * 1024;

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
    kind: "folder",
    id: r.id,
    name: r.name || "",
    descr: r.descr || "",
    categoryId: r.category_id || "",
    parentId: r.parent_id || "",
    private: Number(r.private) ? 1 : 0,
    /* effectivePrivate 由调用方按祖先链计算；后台需要区分「自己私密」和「继承私密」。 */
    effectivePrivate: c && c.effectivePrivate != null ? (c.effectivePrivate ? 1 : 0) : (Number(r.private) ? 1 : 0),
    cover: r.cover || (c && c.cover) || "",
    photos: c ? Number(c.photos) || 0 : 0,
    children: c ? Number(c.children) || 0 : 0,
    order: Number(r.ord) || 0,
    ts: Number(r.ts),
    time: r.time || "",
    /* 最近一次更新（取子文件夹里最新照片的时间，没有照片就用创建时间） */
    updated: (c && Number(c.updated)) || Number(r.ts) || 0
  };
}

function rowToPhoto(r) {
  return {
    kind: "photo",
    id: r.id,
    folderId: r.folder_id || "",
    parentId: r.folder_id || "",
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

/* 文件夹最多 8 层（根层级算第 1 层）。
   理由：面包屑和后台拖拽都还能在一屏内看清；再深递归校验、移动子树和
   D1 查询的复杂度都会明显上升。需求允许「合理上限」，这里统一在服务端卡死。 */
const MAX_FOLDER_DEPTH = 8;

function normalizeParentId(v) {
  const s = String(v == null ? "" : v).trim();
  return /^[A-Za-z0-9]{8,32}$/.test(s) ? s : "";
}

function folderMap(rows) {
  const map = new Map();
  (rows || []).forEach(function (r) { map.set(r.id, r); });
  return map;
}

async function allFolders(env) {
  const rs = await env.DB.prepare("SELECT * FROM gallery_folders ORDER BY ord ASC, ts ASC").all();
  return rs.results || [];
}

/** 自身或任意祖先 private=1 即视为私密；遇到坏数据循环时按私密处理，绝不泄露。 */
function effectivePrivate(folder, map) {
  let cur = folder;
  let guard = 0;
  while (cur) {
    if (Number(cur.private)) return true;
    if (!cur.parent_id) return false;
    cur = map.get(cur.parent_id);
    if (++guard > MAX_FOLDER_DEPTH + 2) return true;
  }
  return false;
}

function folderDepth(folder, map) {
  let depth = 0;
  let cur = folder;
  let guard = 0;
  while (cur && cur.parent_id) {
    cur = map.get(cur.parent_id);
    depth++;
    if (++guard > MAX_FOLDER_DEPTH + 2) return MAX_FOLDER_DEPTH + 1;
  }
  return depth;
}

function subtreeHeight(folderId, map) {
  const children = new Map();
  const seen = new Set();
  map.forEach(function (f) {
    const p = f.parent_id || "";
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(f);
  });
  function walk(id, depth) {
    if (seen.has(id)) return depth;
    seen.add(id);
    const kids = children.get(id) || [];
    let max = depth;
    kids.forEach(function (k) { max = Math.max(max, walk(k.id, depth + 1)); });
    return max;
  }
  return walk(folderId, 0);
}

function isDescendantOf(targetId, ancestorId, map) {
  let cur = map.get(targetId);
  let guard = 0;
  while (cur) {
    if (cur.id === ancestorId) return true;
    if (!cur.parent_id) return false;
    cur = map.get(cur.parent_id);
    if (++guard > MAX_FOLDER_DEPTH + 2) return true;
  }
  return false;
}

async function nextOrd(env, parentId) {
  const a = await env.DB.prepare("SELECT MAX(ord) AS m FROM gallery_folders WHERE parent_id = ?")
    .bind(parentId || "").first();
  const b = await env.DB.prepare("SELECT MAX(ord) AS m FROM gallery_photos WHERE folder_id = ?")
    .bind(parentId || "").first();
  return Math.max(Number(a && a.m) || 0, Number(b && b.m) || 0) + 1;
}

function breadcrumbFor(folder, map) {
  const out = [{ id: "", name: "相册" }];
  if (!folder) return out;
  const trail = [];
  let cur = folder;
  let guard = 0;
  while (cur && guard++ < MAX_FOLDER_DEPTH + 3) {
    trail.unshift({ id: cur.id, name: cur.name || "" });
    cur = cur.parent_id ? map.get(cur.parent_id) : null;
  }
  return out.concat(trail);
}

function folderCounts(env, rows) {
  /* 一次 GROUP BY 取直接照片数、封面和最近一张的时间，避免逐文件夹 N+1。 */
  return env.DB.prepare(
    "SELECT folder_id, COUNT(*) AS c, MIN(path) AS cover, MAX(ts) AS upd FROM gallery_photos GROUP BY folder_id"
  ).all().then(function (rs) {
    const counts = new Map();
    (rows || []).forEach(function (r) {
      counts.set(r.id, { photos: 0, children: 0, cover: "", updated: 0 });
    });
    (rs.results || []).forEach(function (r) {
      const c = counts.get(r.folder_id);
      if (!c) return;
      c.photos = Number(r.c) || 0;
      c.cover = r.cover || "";
      c.updated = Number(r.upd) || 0;
    });
    (rows || []).forEach(function (r) {
      const c = counts.get(r.parent_id || "");
      if (c) c.children = (c.children || 0) + 1;
    });
    return counts;
  });
}

/* 相册总览：给页面顶部那排统计用（总相册 / 照片数 / 存储 / 最后更新 / 各分类计数）。
   未解锁时把私密子树整个排除，不然「照片数」会变成泄漏私密内容的侧信道。 */
async function galleryStats(env, rows, map, hidePrivate) {
  const visible = (rows || []).filter(function (f) {
    return !hidePrivate || !effectivePrivate(f, map);
  });

  const rs = await env.DB.prepare(
    "SELECT folder_id, COUNT(*) AS c, SUM(size) AS bytes, MAX(ts) AS upd " +
    "FROM gallery_photos GROUP BY folder_id"
  ).all();
  const perFolder = new Map();
  (rs.results || []).forEach(function (r) { perFolder.set(r.folder_id, r); });

  /* 照片归到「它所在文件夹的分类」：照片行自己的 category_id 常常是空的，
     按它汇总会让分类计数全是 0、总数全挂在未分类上。 */
  let photos = 0, bytes = 0, lastTs = 0;
  const byCat = new Map();
  visible.forEach(function (f) {
    const key = f.category_id || "";
    const c = perFolder.get(f.id);
    const n = c ? (Number(c.c) || 0) : 0;
    photos += n;
    bytes += c ? (Number(c.bytes) || 0) : 0;
    if (c) lastTs = Math.max(lastTs, Number(c.upd) || 0);
    byCat.set(key, (byCat.get(key) || 0) + n);
  });

  const foldersByCat = new Map();
  visible.forEach(function (f) {
    const key = f.category_id || "";
    foldersByCat.set(key, (foldersByCat.get(key) || 0) + 1);
    lastTs = Math.max(lastTs, Number(f.ts) || 0);
  });

  const ids = Array.from(new Set(Array.from(byCat.keys()).concat(Array.from(foldersByCat.keys()))));
  return {
    albums: visible.length,
    photos: photos,
    bytes: bytes,
    lastTs: lastTs,
    categories: ids.map(function (id) {
      return { id: id, folders: foldersByCat.get(id) || 0, photos: byCat.get(id) || 0 };
    })
  };
}

async function buildBrowseLevel(env, parentId, categoryId, hidePrivate) {
  const rows = await allFolders(env);
  const map = folderMap(rows);
  const parent = parentId ? map.get(parentId) : null;
  if (parentId && !parent) return { status: 404, message: "文件夹不存在" };

  const counts = await folderCounts(env, rows);
  const photoRs = await env.DB.prepare(
    "SELECT * FROM gallery_photos WHERE folder_id = ? ORDER BY ord ASC, ts DESC"
  ).bind(parentId || "").all();

  const folders = rows
    .filter(function (r) { return (r.parent_id || "") === (parentId || ""); })
    .filter(function (r) { return !hidePrivate || !effectivePrivate(r, map); })
    .filter(function (r) { return !categoryId || (r.category_id || "") === categoryId; })
    .map(function (r) {
      const c = Object.assign({}, counts.get(r.id) || {});
      c.effectivePrivate = effectivePrivate(r, map);
      /* 私密子文件夹未解锁时连“有几个子文件夹”也不暴露。 */
      c.children = rows.filter(function (child) {
        return (child.parent_id || "") === r.id && (!hidePrivate || !effectivePrivate(child, map));
      }).length;
      return rowToFolder(r, new Map([[r.id, c]]));
    });
  const photos = (photoRs.results || [])
    .filter(function (r) { return !categoryId || (r.category_id || "") === categoryId; })
    .map(rowToPhoto);

  /* 同一层级里文件夹与照片共用 ord，并允许 ord 相等时按时间/id 稳定排序。 */
  const items = folders.concat(photos).sort(function (a, b) {
    if (a.order !== b.order) return a.order - b.order;
    if (a.ts !== b.ts) return a.ts - b.ts;
    return String(a.id).localeCompare(String(b.id));
  });

  return {
    parent: parent
      ? { id: parent.id, name: parent.name || "", parentId: parent.parent_id || "", private: Number(parent.private) ? 1 : 0 }
      : { id: "", name: "相册", parentId: "", private: 0, root: true },
    breadcrumb: breadcrumbFor(parent, map),
    items: items,
    folders: folders,
    photos: photos,
    /* 只提示当前层级是否藏着私密子相册，避免在无关层级弹“私密相册”卡片。 */
    hasPrivate: rows.some(function (r) {
      return (r.parent_id || "") === (parentId || "") && effectivePrivate(r, map);
    })
  };
}

async function publicBrowse(env, request, parentId, categoryId, canSeePrivate) {
  const unlocked = await canSeePrivate(env, request);
  const rows = await allFolders(env);
  const map = folderMap(rows);
  if (parentId) {
    const parent = map.get(parentId);
    if (!parent) return { status: 404, message: "文件夹不存在" };
    if (effectivePrivate(parent, map) && !unlocked) return { status: 404, message: "文件夹不存在" };
  }
  const data = await buildBrowseLevel(env, parentId, categoryId, !unlocked);
  if (data.status) return data;
  data.unlocked = unlocked;
  /* 顶部统计是整站口径（不受当前分类筛选影响），但同样遵守私密锁。 */
  data.stats = await galleryStats(env, rows, map, !unlocked);
  return data;
}

async function moveEntry(env, kind, id, parentId) {
  const rows = await allFolders(env);
  const map = folderMap(rows);
  const target = parentId ? map.get(parentId) : null;
  if (parentId && !target) return { status: 400, message: "目标文件夹不存在" };

  if (kind === "folder") {
    const folder = map.get(id);
    if (!folder) return { status: 404, message: "文件夹不存在" };
    if (parentId === folder.id) return { status: 400, message: "不能把文件夹移动到它自己里面" };
    if (parentId && isDescendantOf(parentId, folder.id, map)) {
      return { status: 400, message: "不能把文件夹移动到它的子文件夹里" };
    }
    const targetDepth = target ? folderDepth(target, map) : 0;
    const movedLevel = target ? targetDepth + 2 : 1;
    if (movedLevel + subtreeHeight(folder.id, map) > MAX_FOLDER_DEPTH) {
      return { status: 400, message: "文件夹层级超过 " + MAX_FOLDER_DEPTH + " 层上限" };
    }
    const ord = await nextOrd(env, parentId);
    await env.DB.prepare("UPDATE gallery_folders SET parent_id = ?, ord = ? WHERE id = ?")
      .bind(parentId, ord, folder.id).run();
    return { ok: true, kind: "folder", id: folder.id, parentId: parentId, order: ord };
  }

  if (kind === "photo") {
    const photo = await getPhoto(env, id);
    if (!photo) return { status: 404, message: "照片不存在" };
    const from = photo.folder_id || "";
    const ord = await nextOrd(env, parentId);
    await env.DB.prepare("UPDATE gallery_photos SET folder_id = ?, ord = ? WHERE id = ?")
      .bind(parentId, ord, photo.id).run();
    await repairFolderCover(env, from);
    await repairFolderCover(env, parentId);
    return { ok: true, kind: "photo", id: photo.id, parentId: parentId, order: ord };
  }

  return { status: 400, message: "未知条目类型" };
}

/* 相册封面是 cover 字段里的一个路径快照：照片被删掉或挪走之后它就悬空了，
   前端只能显示裂图（用户看到的就是「图片加载失败」）。
   这里把失效的封面换成该相册里还剩的一张照片，没照片就清空，前端会显示「还没有照片」。 */
async function repairFolderCover(env, folderId) {
  const id = folderId || "";
  try {
    if (!id) return;
    await env.DB.prepare(
      "UPDATE gallery_folders SET cover = COALESCE((SELECT MIN(path) FROM gallery_photos WHERE folder_id = gallery_folders.id), '') " +
      "WHERE id = ? AND cover <> '' AND cover NOT IN (SELECT path FROM gallery_photos WHERE folder_id = gallery_folders.id)"
    ).bind(id).run();
  } catch (_) { /* 修封面失败不影响主流程 */ }
}

async function reorderParent(env, parentId, items) {
  const rows = await allFolders(env);
  const map = folderMap(rows);
  if (parentId && !map.get(parentId)) return { status: 400, message: "目标文件夹不存在" };

  const currentFolders = rows.filter(function (r) { return (r.parent_id || "") === (parentId || ""); });
  const currentPhotos = ((await env.DB.prepare("SELECT id FROM gallery_photos WHERE folder_id = ?").bind(parentId || "").all()).results || []);
  const expected = new Set();
  currentFolders.forEach(function (r) { expected.add("folder:" + r.id); });
  currentPhotos.forEach(function (r) { expected.add("photo:" + r.id); });

  const seen = new Set();
  const list = Array.isArray(items) ? items : [];
  for (const item of list) {
    const kind = item && item.kind;
    const id = item && item.id;
    const key = kind + ":" + id;
    if (!expected.has(key) || seen.has(key)) {
      return { status: 409, message: "列表已变化，请刷新后重试" };
    }
    seen.add(key);
  }
  if (seen.size !== expected.size) return { status: 409, message: "排序列表必须包含当前层级的全部条目" };

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item.kind === "folder") {
      await env.DB.prepare("UPDATE gallery_folders SET ord = ? WHERE id = ?").bind(i, item.id).run();
    } else {
      await env.DB.prepare("UPDATE gallery_photos SET ord = ? WHERE id = ?").bind(i, item.id).run();
    }
  }
  return { ok: true, parentId: parentId, count: list.length };
}

async function deleteFolderTree(env, folder, mode) {
  const rows = await allFolders(env);
  const map = folderMap(rows);
  const targetParentId = folder.parent_id || "";

  if (mode === "move") {
    const childFolders = rows.filter(function (r) { return (r.parent_id || "") === folder.id; });
    const childPhotos = ((await env.DB.prepare("SELECT * FROM gallery_photos WHERE folder_id = ?").bind(folder.id).all()).results || []);
    const ordered = childFolders.map(function (f) {
      return { kind: "folder", id: f.id, order: Number(f.ord) || 0, ts: Number(f.ts) || 0 };
    }).concat(childPhotos.map(function (p) {
      return { kind: "photo", id: p.id, order: Number(p.ord) || 0, ts: Number(p.ts) || 0 };
    })).sort(function (a, b) { return (a.order - b.order) || (a.ts - b.ts); });

    let ord = await nextOrd(env, targetParentId);
    for (const item of ordered) {
      if (item.kind === "folder") {
        await env.DB.prepare("UPDATE gallery_folders SET parent_id = ?, ord = ? WHERE id = ?")
          .bind(targetParentId, ord++, item.id).run();
      } else {
        await env.DB.prepare("UPDATE gallery_photos SET folder_id = ?, ord = ? WHERE id = ?")
          .bind(targetParentId, ord++, item.id).run();
      }
    }
    await env.DB.prepare("DELETE FROM gallery_folders WHERE id = ?").bind(folder.id).run();
    return { ok: true, mode: "move", movedFolders: childFolders.length, movedPhotos: childPhotos.length };
  }

  /* cascade：收集整棵子树，连同照片、点赞和媒体一起清掉。 */
  const ids = [];
  const queue = [folder.id];
  while (queue.length) {
    const id = queue.shift();
    ids.push(id);
    rows.forEach(function (r) { if ((r.parent_id || "") === id) queue.push(r.id); });
  }
  const allPhotos = ((await env.DB.prepare("SELECT * FROM gallery_photos").all()).results || []);
  const photos = allPhotos.filter(function (p) { return ids.includes(p.folder_id || ""); });

  for (let i = 0; i < photos.length; i += 400) {
    const chunk = photos.slice(i, i + 400);
    const marks = chunk.map(function () { return "?"; }).join(",");
    await env.DB.prepare("DELETE FROM gallery_likes WHERE photo_id IN (" + marks + ")")
      .bind(...chunk.map(function (p) { return p.id; })).run();
    await env.DB.prepare("DELETE FROM gallery_photos WHERE id IN (" + marks + ")")
      .bind(...chunk.map(function (p) { return p.id; })).run();
  }
  for (const id of ids) {
    await env.DB.prepare("DELETE FROM gallery_folders WHERE id = ?").bind(id).run();
  }
  await M.deleteMedia(env, photos.flatMap(function (p) { return [p.path, p.thumb].filter(Boolean); }));

  return {
    ok: true,
    mode: "cascade",
    deletedFolders: ids.length,
    deletedPhotos: photos.length
  };
}

async function uploadGalleryPhotos(request, env, tz, folderId) {
  let parentId = normalizeParentId(folderId || "");
  if (folderId && !parentId) return L.fail("目标文件夹不存在", 400);
  if (parentId && !(await getFolder(env, parentId))) return L.fail("目标文件夹不存在", 404);

  let form;
  try { form = await request.formData(); } catch (_) { return L.fail("上传数据格式错误", 400); }
  if (!parentId) {
    /* 新入口允许把 folderId 放在表单里；空字符串表示相册根层级。 */
    const formFolder = form.get("folderId");
    if (formFolder) {
      if (!normalizeParentId(formFolder)) return L.fail("目标文件夹不存在", 400);
      parentId = normalizeParentId(formFolder);
      if (!(await getFolder(env, parentId))) return L.fail("目标文件夹不存在", 404);
    }
  }

  const files = [];
  const thumbs = [];
  for (const pair of form.entries()) {
    const v = pair[1];
    if (!v || typeof v !== "object" || typeof v.arrayBuffer !== "function") continue;
    /* 前端按「原图、缩略图」成对 append，两条队列各自保序，靠下标配对 */
    if (pair[0] === "thumb") thumbs.push(v);
    else files.push(v);
  }
  if (!files.length) return L.fail("没有收到图片");
  const totalBytes = files.reduce(function (sum, f) { return sum + (Number(f.size) || 0); }, 0);
  if (totalBytes > MAX_UPLOAD_BYTES) {
    return L.fail("单次上传总大小超过 " + Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) + "MB，请分批上传");
  }

  const category = await getCategory(form.get("categoryId") || "");
  const title = L.clean(form.get("title") || "", 120);
  const saved = [];
  const skipped = [];
  const pairedThumbs = thumbs.length === files.length ? thumbs : [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    try {
      saved.push(await saveGalleryImage(env, tz, file, parentId || "", category ? category.id : "", title, pairedThumbs[i] || null));
    } catch (e) {
      skipped.push((file.name || "未命名") + "（" + ((e && e.message) || "上传失败") + "）");
    }
  }
  if (!saved.length) return L.fail("全部图片都不符合要求" + (skipped.length ? "：" + skipped.join("；") : ""));
  return L.ok({ photos: saved, skipped, folderId: parentId || "" });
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
  if (!folderId) return true; /* 根层级没有私密标记 */
  const folder = await getFolder(env, folderId);
  if (!folder) return false;
  const rows = await allFolders(env);
  const map = folderMap(rows);
  if (!effectivePrivate(folder, map)) return true;
  return await canSeePrivate(env, request);
}

async function photoAccessible(env, request, photoId, canSeePrivate) {
  const photo = await getPhoto(env, photoId);
  if (!photo) return false;
  return await folderAccessible(env, request, photo.folder_id, canSeePrivate);
}

/* 与语音模块保持同一套 CSRF 语义：无 Origin 的 curl/同源表单放行；
   同主域的 apex / www 互换放行；其它站点拒绝。 */
const SITE_APEX = "zfsnnb.dpdns.org";
function sameSiteHost(hostname) {
  return hostname === SITE_APEX || hostname === "www." + SITE_APEX;
}
function originOK(request) {
  const o = request.headers.get("origin");
  if (!o) return true;
  try {
    const a = new URL(o);
    const b = new URL(request.url);
    if (a.host === b.host) return true;
    return a.protocol === b.protocol &&
      sameSiteHost(a.hostname) && sameSiteHost(b.hostname);
  } catch (_) { return false; }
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

async function saveGalleryImage(env, tz, file, folderId, categoryId, title, thumbBlob) {
  const label = file && file.name || "未命名";
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!buf.length) throw new Error("图片为空");
  if (buf.length > GALLERY_IMAGE_LIMIT) throw new Error("单张图片不能超过 " + Math.round(GALLERY_IMAGE_LIMIT / 1024 / 1024) + "MB");

  const ext = M.sniffImage(buf);
  if (!ext) throw new Error("不是有效图片：" + label);

  const compressed = await compressImage(buf, ext);
  const name = M.uploadName(ext, tz);
  const rel = "media/gallery/" + name;
  await M.putObject(env, rel, compressed.buf, M.mimeOf(name));

  /* 缩略图由浏览器生成（Worker 里没有 Canvas）：480 宽、几十 KB，
     网格和相册封面用它，避免首屏去拉几十 MB 原图。 */
  const thumbRel = await storeThumb(env, thumbBlob, name);

  const id = L.randomHex(8);
  const ts = L.now();
  const category = await getCategory(env, categoryId);
  const finalCategoryId = category ? category.id : "";
  const ord = await nextOrd(env, folderId || "");

  await env.DB.prepare(
    "INSERT INTO gallery_photos " +
    "(id, folder_id, category_id, title, path, thumb, mime, size, width, height, compressed, origin_name, ord, ts, time) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id, folderId || "", finalCategoryId, L.clean(title, 120), rel, thumbRel || "",
    M.mimeOf(name), compressed.buf.length, compressed.width, compressed.height,
    compressed.compressed ? 1 : 0, label, ord, ts, L.stamp(ts, tz)
  ).run();

  const folder = folderId ? await getFolder(env, folderId) : null;
  if (folder && !folder.cover) {
    await env.DB.prepare("UPDATE gallery_folders SET cover = ? WHERE id = ?").bind(rel, folderId).run();
  }
  return rowToPhoto((await getPhoto(env, id)));
}

/* 保存缩略图：校验是真图片、体积可控，落到 media/gallery/t-<原名>.<ext> */
const THUMB_LIMIT = 400 * 1024;
async function storeThumb(env, blob, baseName) {
  if (!blob || typeof blob.arrayBuffer !== "function") return "";
  try {
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (!buf.length || buf.length > THUMB_LIMIT) return "";
    const ext = M.sniffImage(buf);
    if (!ext) return "";
    const rel = "media/gallery/t-" + String(baseName || "thumb").replace(/^media\/gallery\//, "").replace(/\.[^.]+$/, "") + ext;
    await M.putObject(env, rel, buf, M.mimeOf(rel));
    return rel;
  } catch (_) {
    return "";
  }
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

  /* ── 公开读：混合层级（文件夹 + 照片并列，按 ord 排序）── */
  if (p === "/api/gallery/browse" && method === "GET") {
    const rawParent = url.searchParams.get("parent") || "";
    const parentId = normalizeParentId(rawParent);
    if (rawParent && !parentId) return L.fail("文件夹不存在", 404);
    const categoryId = String(url.searchParams.get("category") || "");
    const data = await publicBrowse(env, request, parentId, categoryId, canSeePrivate);
    if (data.status) return L.fail(data.message || "文件夹不存在", data.status);
    return L.ok(data);
  }

  /* ── 公开读：文件夹列表；私密文件夹未解锁时只返回隐藏占位 ── */
  if (p === "/api/gallery/folders" && method === "GET") {
    const unlocked = await canSeePrivate(env, request);
    const rows = await allFolders(env);
    const map = folderMap(rows);
    const counts = await folderCounts(env, rows);
    const folders = rows
      .filter(function (r) { return unlocked || !effectivePrivate(r, map); })
      .map(function (r) {
        const c = Object.assign({}, counts.get(r.id) || { photos: 0, children: 0, cover: "" });
        c.effectivePrivate = effectivePrivate(r, map);
        c.children = rows.filter(function (child) {
          return (child.parent_id || "") === r.id && (unlocked || !effectivePrivate(child, map));
        }).length;
        return rowToFolder(r, new Map([[r.id, c]]));
      });
    const hasPrivate = rows.some(function (r) { return Number(r.private); });
    return L.ok({ folders, hasPrivate, unlocked });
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

  /* ── 管理员：混合层级读取（包含私密条目）── */
  if (p === "/api/admin/gallery/browse" && method === "GET") {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);
    const rawParent = url.searchParams.get("parent") || "";
    const parentId = normalizeParentId(rawParent);
    if (rawParent && !parentId) return L.fail("文件夹不存在", 404);
    const data = await buildBrowseLevel(env, parentId, "", false);
    if (data.status) return L.fail(data.message || "文件夹不存在", data.status);
    data.unlocked = true;
    return L.ok(data);
  }

  /* ── 管理员：还没有缩略图的照片（后台「补缩略图」用）── */
  if (p === "/api/admin/gallery/thumbs/missing" && method === "GET") {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);
    const rs = await env.DB.prepare(
      "SELECT id, path FROM gallery_photos WHERE thumb IS NULL OR thumb = '' ORDER BY ts DESC"
    ).all();
    return L.ok({ photos: (rs.results || []).map(function (r) {
      return { id: r.id, url: "/" + String(r.path || "").replace(/^\/+/, "") };
    }) });
  }

  /* ── 管理员：给单张照片补缩略图（浏览器 canvas 生成后 PUT 上来）── */
  m = /^\/api\/admin\/gallery\/photos\/([A-Za-z0-9]{8,32})\/thumb$/.exec(p);
  if (m && (method === "POST" || method === "PUT")) {
    if (!(await requireAdmin(env, request))) return L.fail("未登录或会话已过期", 401);
    const photo = await getPhoto(env, m[1]);
    if (!photo) return L.fail("照片不存在", 404);
    let buf;
    try { buf = new Uint8Array(await request.arrayBuffer()); } catch (_) { return L.fail("缩略图数据格式错误", 400); }
    if (!buf.length) return L.fail("缩略图为空", 400);
    if (buf.length > THUMB_LIMIT) return L.fail("缩略图不能超过 " + Math.round(THUMB_LIMIT / 1024) + "KB", 400);
    const base = String(photo.path || "").replace(/^media\/gallery\//, "").replace(/\.[^.]+$/, "") || photo.id;
    const thumbRel = await storeThumb(env, new Blob([buf]), base);
    if (!thumbRel) return L.fail("不是有效图片", 400);
    await env.DB.prepare("UPDATE gallery_photos SET thumb = ? WHERE id = ?").bind(thumbRel, photo.id).run();
    return L.ok({ id: photo.id, thumb: "/" + thumbRel });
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
    if (!originOK(request)) return L.fail("请求来源不合法（跨站请求已被拒绝）", 403);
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

    const rawParent = body && body.parentId != null ? body.parentId : "";
    const parentId = normalizeParentId(rawParent);
    if (rawParent && !parentId) return L.fail("上级文件夹不存在", 400);
    const rows = await allFolders(env);
    const map = folderMap(rows);
    const parent = parentId ? map.get(parentId) : null;
    if (parentId && !parent) return L.fail("上级文件夹不存在", 404);
    if (parent && folderDepth(parent, map) + 2 > MAX_FOLDER_DEPTH) {
      return L.fail("文件夹层级超过 " + MAX_FOLDER_DEPTH + " 层上限");
    }

    // 同名只在同一父级下唯一：不同文件夹里可以有同名子相册。
    const same = await env.DB.prepare(
      "SELECT id FROM gallery_folders WHERE name = ? AND parent_id = ? ORDER BY ts ASC LIMIT 1"
    ).bind(name, parentId).first();
    if (same && same.id) {
      return L.ok({ folder: rowToFolder(await getFolder(env, same.id), new Map()), existed: true });
    }
    const category = await getCategory(env, body && body.categoryId);
    const id = L.randomHex(8);
    const ts = L.now();
    const isPrivate = (body && (body.private === true || body.private === 1 || body.private === "1")) ? 1 : 0;
    const order = body && body.order !== undefined ? Number(body.order) || 0 : await nextOrd(env, parentId);
    await env.DB.prepare(
      "INSERT INTO gallery_folders (id, name, descr, category_id, parent_id, private, cover, ord, ts, time) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, name, normalizeDescription(body && body.descr), category ? category.id : "", parentId, isPrivate,
      L.clean(body && body.cover, 800), order, ts, L.stamp(ts, tz)).run();
    return L.ok({ folder: rowToFolder(await getFolder(env, id), new Map()) });
  }

  m = /^\/api\/admin\/gallery\/folders\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && ["PUT", "POST", "DELETE"].includes(method)) {
    const folder = await getFolder(env, m[1]);
    if (!folder) return L.fail("文件夹不存在", 404);
    if (method === "DELETE") {
      const mode = url.searchParams.get("mode") === "move" ? "move" : "cascade";
      const result = await deleteFolderTree(env, folder, mode);
      return L.ok(Object.assign({ id: folder.id }, result));
    }
    let body;
    try { body = await L.readJSON(request, 8000); } catch (_) { return L.fail("请求体格式错误", 400); }

    let targetParentId = folder.parent_id || "";
    if (body && body.parentId !== undefined) {
      const rawParent = body.parentId;
      targetParentId = normalizeParentId(rawParent);
      if (rawParent && !targetParentId) return L.fail("上级文件夹不存在", 400);
    }

    // 先校验名称冲突和目标合法性，再执行移动，避免“移动成功但改名失败”的半完成状态。
    let fresh = await getFolder(env, folder.id);
    const name = normalizeName((body && body.name) || fresh.name);
    if (!name) return L.fail("请填写文件夹名称");
    const clash = await env.DB.prepare(
      "SELECT id FROM gallery_folders WHERE name = ? AND parent_id = ? AND id <> ? LIMIT 1"
    ).bind(name, targetParentId, folder.id).first();
    if (clash && clash.id) return L.fail("同一层级已有同名相册，换个名字吧", 409);

    if (targetParentId !== (folder.parent_id || "")) {
      const moved = await moveEntry(env, "folder", folder.id, targetParentId);
      if (moved.status) return L.fail(moved.message, moved.status);
      fresh = await getFolder(env, folder.id);
    }

    const category = body && body.categoryId !== undefined ? await getCategory(env, body.categoryId) : null;
    const categoryId = body && body.categoryId !== undefined ? (category ? category.id : "") : (fresh.category_id || "");
    const descr = body && body.descr !== undefined ? normalizeDescription(body.descr) : (fresh.descr || "");
    const isPrivate = body && body.private !== undefined
      ? ((body.private === true || body.private === 1 || body.private === "1") ? 1 : 0)
      : Number(fresh.private) ? 1 : 0;
    const order = body && body.order !== undefined ? Number(body.order) || 0 : Number(fresh.ord) || 0;
    const cover = body && body.cover !== undefined ? L.clean(body.cover, 800) : (fresh.cover || "");
    await env.DB.prepare(
      "UPDATE gallery_folders SET name = ?, descr = ?, category_id = ?, parent_id = ?, private = ?, cover = ?, ord = ? WHERE id = ?"
    ).bind(name, descr, categoryId, targetParentId, isPrivate,
      cover, order, folder.id).run();
    return L.ok({ folder: rowToFolder(await getFolder(env, folder.id), new Map()) });
  }

  /* ── 管理员：统一移动 / 拖拽排序 ── */
  if (p === "/api/admin/gallery/move" && method === "POST") {
    let body;
    try { body = await L.readJSON(request, 8000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const kind = body && body.kind;
    const id = body && body.id;
    const rawParent = body && body.parentId != null ? body.parentId : "";
    const parentId = normalizeParentId(rawParent);
    if (rawParent && !parentId) return L.fail("目标文件夹不存在", 400);
    if (!/^[A-Za-z0-9]{8,32}$/.test(String(id || ""))) return L.fail("条目不存在", 400);
    const moved = await moveEntry(env, kind, id, parentId);
    if (moved.status) return L.fail(moved.message, moved.status);
    return L.ok(moved);
  }

  if (p === "/api/admin/gallery/reorder" && method === "POST") {
    let body;
    try { body = await L.readJSON(request, 20000); } catch (_) { return L.fail("请求体格式错误", 400); }
    const rawParent = body && body.parentId != null ? body.parentId : "";
    const parentId = normalizeParentId(rawParent);
    if (rawParent && !parentId) return L.fail("目标文件夹不存在", 400);
    const result = await reorderParent(env, parentId, body && body.items);
    if (result.status) return L.fail(result.message, result.status);
    return L.ok(result);
  }

  /* ── 管理员：上传照片（根层级或任意文件夹，folderId 可省略）── */
  if (p === "/api/admin/gallery/photos" && method === "POST") {
    return await uploadGalleryPhotos(request, env, tz, "");
  }

  /* 旧入口保留兼容：必须指定文件夹。 */
  m = /^\/api\/admin\/gallery\/folders\/([A-Za-z0-9]{8,32})\/photos$/.exec(p);
  if (m && method === "POST") {
    const folder = await getFolder(env, m[1]);
    if (!folder) return L.fail("文件夹不存在", 404);
    return await uploadGalleryPhotos(request, env, tz, folder.id);
  }

  /* ── 管理员：照片更新 / 删除 / 移动 ── */
  m = /^\/api\/admin\/gallery\/photos\/([A-Za-z0-9]{8,32})$/.exec(p);
  if (m && ["PUT", "POST", "DELETE"].includes(method)) {
    const photo = await getPhoto(env, m[1]);
    if (!photo) return L.fail("照片不存在", 404);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM gallery_photos WHERE id = ?").bind(photo.id).run();
      await env.DB.prepare("DELETE FROM gallery_likes WHERE photo_id = ?").bind(photo.id).run();
      await M.deleteMedia(env, [photo.path, photo.thumb].filter(Boolean));
      await repairFolderCover(env, photo.folder_id || "");
      return L.ok({ id: photo.id });
    }
    let body;
    try { body = await L.readJSON(request, 8000); } catch (_) { return L.fail("请求体格式错误", 400); }
    let targetFolderId = photo.folder_id || "";
    if (body && body.folderId !== undefined) {
      const rawFolder = body.folderId;
      targetFolderId = normalizeParentId(rawFolder);
      if (rawFolder && !targetFolderId) return L.fail("目标文件夹不存在", 400);
      if (targetFolderId !== (photo.folder_id || "")) {
        const moved = await moveEntry(env, "photo", photo.id, targetFolderId);
        if (moved.status) return L.fail(moved.message, moved.status);
      }
    }
    const fresh = await getPhoto(env, photo.id);
    const title = body && body.title !== undefined ? L.clean(body.title, 120) : (fresh.title || "");
    const category = body && body.categoryId !== undefined ? await getCategory(env, body.categoryId) : null;
    const categoryId = body && body.categoryId !== undefined ? (category ? category.id : "") : (fresh.category_id || "");
    const order = body && body.order !== undefined ? Number(body.order) || 0 : Number(fresh.ord) || 0;
    await env.DB.prepare(
      "UPDATE gallery_photos SET folder_id = ?, category_id = ?, title = ?, ord = ? WHERE id = ?"
    ).bind(targetFolderId, categoryId, title, order, photo.id).run();
    return L.ok({ photo: rowToPhoto(await getPhoto(env, photo.id)) });
  }

  return null;
}

export { photoAccessible, GALLERY_IMAGE_LIMIT, COMPRESS_THRESHOLD };
