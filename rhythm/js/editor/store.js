/* 编辑器历史与 IndexedDB 自动保存。纯浏览器代码，不参与游戏运行时。 */

export const deepClone = (v) => JSON.parse(JSON.stringify(v));

export class History {
  constructor(limit = 80) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }

  push(snapshot) {
    const text = typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot);
    if (this.undoStack[this.undoStack.length - 1] === text) return;
    this.undoStack.push(text);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(current) {
    if (!this.undoStack.length) return null;
    const text = this.undoStack.pop();
    this.redoStack.push(typeof current === "string" ? current : JSON.stringify(current));
    return JSON.parse(text);
  }

  redo(current) {
    if (!this.redoStack.length) return null;
    const text = this.redoStack.pop();
    this.undoStack.push(typeof current === "string" ? current : JSON.stringify(current));
    return JSON.parse(text);
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
}

/* 谱面 ID 规则：1~64 位小写字母 / 数字 / - / _，与 schema.js 保持一致。 */
export const CHART_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

export function isValidChartId(id) {
  return typeof id === "string" && CHART_ID_RE.test(id);
}

/* 把用户输入清理成合法谱面 ID；清理后为空时回退到 chart。 */
export function cleanChartId(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    // schema 要求首字符必须是字母或数字：连字符与下划线开头都要去掉；尾部连字符一并清理
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64) || "chart";
}

const DB_NAME = "zfsn-rhythm-editor";
const DB_VERSION = 1;
const STORE = "autosave";
const KEY = "current";

function openDb() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    // 某些浏览器隐私模式 / 多标签占用会让 open 永远不回调；超时后让编辑器退回内存草稿。
    const timer = setTimeout(() => finish(reject, new Error("IndexedDB 打开超时")), 1500);
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      finish(reject, err);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => finish(resolve, req.result);
    req.onerror = () => finish(reject, req.error);
    req.onblocked = () => finish(reject, new Error("IndexedDB 被其他标签页占用"));
  });
}

export async function saveAutosave(chart) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(deepClone(chart), KEY);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function loadAutosave() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(KEY);
    req.onsuccess = () => { db.close(); resolve(req.result || null); };
    req.onerror = () => { db.close(); reject(req.error); };
  });
}

export async function clearAutosave() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(KEY);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export function downloadJson(filename, chart) {
  const blob = new Blob([JSON.stringify(chart, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".json") ? filename : filename + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
