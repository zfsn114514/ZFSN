import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Tldraw } from "tldraw";
import "tldraw/tldraw.css";
import "./overlay.css";

/* ZFSN 在线画板（公共画板）
 *
 * 一块板，所有人共享：
 *   · 连接 Worker 里的 BoardDO（/api/board/ws），进来先收全量记录
 *   · 本地用户改动（store 里 source='user' 的增量）打包成补丁发上去
 *   · 收到别人的补丁后用 mergeRemoteChanges 应用，不会触发回传（不会乒乓）
 *   · 断线仍可继续画：本页记录先留在内存，重连时把服务端没有的补上
 *
 * 为什么不整份快照覆盖：两个人同时画，后上传的会把先画的冲掉；
 * 按记录 id 做增量合并，才不会互相踩。
 */

const WS_URL = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/board/ws";
const SEND_DELAY = 70; // 合并同一帧内的多次改动，别一个字符一次网络往返

function App() {
  const editorRef = useRef(null);
  const wsRef = useRef(null);
  const outRef = useRef({ added: new Map(), updated: new Map(), removed: new Set() });
  const timerRef = useRef(null);
  const retryRef = useRef(null);
  const initRef = useRef(null); // editor 还没挂载时先缓存服务端全量
  const [status, setStatus] = useState("connecting");
  const [online, setOnline] = useState(1);

  /* ── 发送：把本地改动攒成一个补丁 ─────────────────────────── */
  function queue(changes) {
    const out = outRef.current;
    for (const id of Object.keys(changes.added || {})) {
      const record = changes.added[id];
      out.added.set(id, record);
      out.updated.delete(id);
    }
    for (const id of Object.keys(changes.updated || {})) {
      if (out.added.has(id)) out.added.set(id, changes.updated[id]);
      else out.updated.set(id, changes.updated[id]);
    }
    for (const id of Object.keys(changes.removed || {})) {
      out.added.delete(id);
      out.updated.delete(id);
      out.removed.add(id);
    }
    if (timerRef.current) return;
    timerRef.current = setTimeout(flush, SEND_DELAY);
  }

  function flush() {
    timerRef.current = null;
    const out = outRef.current;
    if (!out.added.size && !out.updated.size && !out.removed.size) return;
    const payload = {
      t: "patch",
      added: [...out.added.values()],
      updated: [...out.updated.values()],
      removed: [...out.removed]
    };
    outRef.current = { added: new Map(), updated: new Map(), removed: new Set() };
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(payload)); } catch (_) { /* 断线：记录留在本页，重连时补发 */ }
    }
  }

  /* ── 接收：应用别人的补丁 ─────────────────────────────────── */
  function applyRemote(msg) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.store.mergeRemoteChanges(() => {
      if (msg.added && msg.added.length) editor.store.put(msg.added, "remote");
      if (msg.updated && msg.updated.length) editor.store.put(msg.updated, "remote");
      if (msg.removed && msg.removed.length) editor.store.remove(msg.removed, "remote");
    });
  }

  /* 进板：并入服务端记录，再把「本页有、服务端没有」的记录补发上去
     （离线期间画的东西就靠这一步落库，不会被别人的 init 冲掉） */
  function join(records) {
    const editor = editorRef.current;
    if (!editor) { initRef.current = records; return; }
    const remoteIds = new Set(records.map((r) => r.id));
    if (records.length) {
      editor.store.mergeRemoteChanges(() => editor.store.put(records, "remote"));
    }
    const localOnly = editor.store.allRecords().filter((r) => !remoteIds.has(r.id) && r.typeName !== "pointer");
    if (localOnly.length) {
      const out = outRef.current;
      for (const record of localOnly) out.added.set(record.id, record);
      flush();
    }
    initRef.current = null;
  }

  /* ── WebSocket 生命周期 ──────────────────────────────────── */
  useEffect(() => {
    let alive = true;
    let attempt = 0;

    const connect = () => {
      if (!alive) return;
      setStatus(attempt === 0 ? "connecting" : "reconnecting");
      let ws;
      try {
        ws = new WebSocket(WS_URL);
      } catch (_) {
        setStatus("offline");
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        if (!alive) return;
        attempt = 0;
        setStatus("online");
        /* 断线期间攒的改动，连上就先补发（init 回来后还会再校验一次） */
        flush();
      };
      ws.onmessage = (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch (_) { return; }
        if (msg.t === "init") {
          setOnline(msg.n || 1);
          join(msg.records || []);
        } else if (msg.t === "patch") {
          applyRemote(msg);
        } else if (msg.t === "presence") {
          setOnline(msg.n || 1);
        } else if (msg.t === "notice" && msg.msg) {
          console.warn("[画板]", msg.msg);
        }
      };
      ws.onclose = () => {
        if (!alive) return;
        wsRef.current = null;
        setStatus("offline");
        attempt += 1;
        const wait = Math.min(1000 * attempt, 8000);
        retryRef.current = setTimeout(connect, wait);
      };
      ws.onerror = () => { try { ws.close(); } catch (_) {} };
    };

    connect();
    return () => {
      alive = false;
      clearTimeout(retryRef.current);
      clearTimeout(timerRef.current);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) { try { ws.close(); } catch (_) {} }
    };
  }, []);

  const label =
    status === "online" ? `公共画板 · ${online} 人在线 · 改动实时同步`
    : status === "offline" ? "已断开公共画板 · 自动重连中（照样能画）"
    : "正在连接公共画板…";

  return (
    <div className="zb-root">
      <header className="zb-bar">
        <a className="zb-back" href="/">← ZFSN</a>
        <span className="zb-title">公共画板</span>
        <span className={`zb-dot zb-dot-${status}`} aria-hidden="true" />
        <span className="zb-status">{label}</span>
        <span className="zb-tip">右上角菜单可导出 PNG / SVG</span>
      </header>
      <div className="zb-canvas">
        <Tldraw
          onMount={(editor) => {
            editorRef.current = editor;
            editor.user.updateUserPreferences({ colorScheme: "dark", locale: "zh-cn" });
            /* 只把本地用户操作发出去；远程补丁是 source='remote'，不会被回传 */
            editor.store.listen(
              (entry) => { if (entry && entry.source === "user") queue(entry.changes); },
              { scope: "document", source: "user" }
            );
            if (initRef.current) join(initRef.current);
            window.__zfsnBoard = editor; // 只给自动化测试用
          }}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
