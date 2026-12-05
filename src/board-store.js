/* ══════════════════════════════════════════════════════════════
 *  在线画板 —— 文档合并的纯函数
 *
 *  为什么单独拆一个文件：Durable Object 里那段逻辑没法在 node 里直接跑，
 *  但「怎么把一条补丁合进文档」是最容易出错的地方（重复添加、删除不存在
 *  的记录、超大记录、数量爆炸），抽出来就能用普通单测覆盖。
 *
 *  记录（record）就是 tldraw 的 store 记录：{ id, typeName, type, ... }。
 *  文档用一个 Map<id, record> 表示，顺序即插入顺序（用来做容量淘汰）。
 * ══════════════════════════════════════════════════════════════ */

/** 单板最多保留多少条记录。超出后从最早的开始淘汰，防止有人刷爆存储。 */
export const BOARD_MAX_RECORDS = 8000;
/** 单条记录序列化后的上限（约 900KB）。超过就丢，避免 DB 写入超限。 */
export const BOARD_MAX_RECORD_BYTES = 900 * 1024;

/**
 * 只共享 tldraw 的「文档作用域」记录。
 *
 * camera / instance / instance_page_state / pointer 是每个浏览器自己的会话
 * 状态。早先把它们也存下来，别的客户端 put() 时会被 tldraw 拒绝，同一次
 * init 里排在后面的图形就整批应用失败 —— 表现就是「新打开的人看不到已有
 * 的画」。所以共享层只留文档数据。
 */
export const SHARED_TYPES = new Set(["document", "page", "shape", "asset", "binding"]);
export function isSharedRecord(value) {
  return !!value && typeof value === "object" && SHARED_TYPES.has(value.typeName);
}

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    typeof value.id === "string" && value.id.length > 0 && value.id.length <= 200 &&
    typeof value.typeName === "string" && value.typeName.length > 0;
}

/** 记录是否小到可以接受（避免超长 base64 图片把整块板拖死）。 */
function fitsBudget(record) {
  try {
    return JSON.stringify(record).length <= BOARD_MAX_RECORD_BYTES;
  } catch (_) {
    return false;
  }
}

/**
 * 把一条补丁合进文档，返回真正生效的变更（用于广播和落盘）。
 * patch 形如 { added: [record], updated: [record], removed: [id | record] }。
 * 任何格式不对的条目都静默丢弃 —— 一条坏数据不该让整块板崩掉。
 */
export function applyPatch(doc, patch) {
  const out = { added: [], updated: [], removed: [], overflow: false };
  if (!doc || !patch || typeof patch !== "object") return out;

  const drop = (record) => {
    const id = typeof record === "string" ? record : record && record.id;
    if (typeof id !== "string" || !doc.has(id)) return;
    /* 非共享类型的 id 本来就不该在文档里；万一有残留，顺手清掉并一起广播 */
    doc.delete(id);
    out.removed.push(id);
  };

  if (Array.isArray(patch.removed)) for (const item of patch.removed) drop(item);

  const upsert = (record, isUpdate) => {
    if (!isRecord(record) || !isSharedRecord(record) || !fitsBudget(record)) return;
    const existed = doc.has(record.id);
    doc.set(record.id, record);
    if (isUpdate || existed) out.updated.push(record);
    else out.added.push(record);
  };
  if (Array.isArray(patch.added)) for (const record of patch.added) upsert(record, false);
  if (Array.isArray(patch.updated)) for (const record of patch.updated) upsert(record, true);

  /* 淘汰最早的记录（Map 迭代顺序 = 插入顺序） */
  while (doc.size > BOARD_MAX_RECORDS) {
    const eldest = doc.keys().next().value;
    if (eldest === undefined) break;
    doc.delete(eldest);
    out.removed.push(eldest);
    out.overflow = true;
  }
  return out;
}

/** 补丁里有没有实质内容（空补丁不用广播、不用落盘）。 */
export function patchIsEmpty(changes) {
  return !changes || (!changes.added.length && !changes.updated.length && !changes.removed.length);
}
