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

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
}

const DB_NAME = "zfsn-rhythm-editor";
const DB_VERSION = 1;
const STORE = "autosave";
const KEY = "current";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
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
