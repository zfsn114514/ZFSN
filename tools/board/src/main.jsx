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

/* 共享的是「文档」本身：图形、页面、素材、绑定。
 * 相机位置 / 选中框 / 指针这些是每个人自己的会话状态，绝不能上网，
 * 否则别人 put() 会抛错，还会把同一批数据一起带挂。 */
const SHARED_TYPES = new Set(["document", "page", "shape", "asset", "binding"]);
const isShared = (record) => !!record && SHARED_TYPES.has(record.typeName);

/* 同步自检计数：排障用，挂在 window 上，不影响正常使用 */
const sync = typeof window !== "undefined" ? (window.__zfsnSync = { msgs: [], sent: 0, applied: 0, errors: [], resync: 0 }) : { msgs: [], sent: 0, applied: 0, errors: [], resync: 0 };

function App() {
  const editorRef = useRef(null);
  const wsRef = useRef(null);
  const outRef = useRef({ added: new Map(), updated: new Map(), removed: new Set() });
  const timerRef = useRef(null);
  const retryRef = useRef(null);
  const resyncRef = useRef(0);   // 上次对账时间，用来限频
  const initRef = useRef(null); // editor 还没挂载时先缓存服务端全量
  const [status, setStatus] = useState("connecting");
  const [online, setOnline] = useState(1);

  /* ── 发送：把本地改动攒成一个补丁 ─────────────────────────── */
  function queue(changes) {
    const out = outRef.current;
    for (const id of Object.keys(changes.added || {})) {
      const record = changes.added[id];
      if (!isShared(record)) continue;
      out.added.set(id, record);
      out.updated.delete(id);
    }
    for (const id of Object.keys(changes.updated || {})) {
      const record = changes.updated[id];
      if (!isShared(record)) continue;
      if (out.added.has(id)) out.added.set(id, record);
      else out.updated.set(id, record);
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
    const ws = wsRef.current;
    /* 还没连上就先攒着。早先这里先把队列清空再判断连接，
       结果刚打开页面就画的第一笔（握手还没完成）直接丢了 */
    if (!ws || ws.readyState !== 1) return;
    const payload = {
      t: "patch",
      added: [...out.added.values()],
      updated: [...out.updated.values()],
      removed: [...out.removed]
    };
    outRef.current = { added: new Map(), updated: new Map(), removed: new Set() };
    try {
      ws.send(JSON.stringify(payload));
      sync.sent += 1;
    } catch (_) {
      /* 发失败放回队列，等重连补发 */
      const back = outRef.current;
      for (const record of payload.added) back.added.set(record.id, record);
      for (const record of payload.updated) back.updated.set(record.id, record);
      for (const id of payload.removed) back.removed.add(id);
    }
  }

  /* ── 接收：应用别人的补丁 ─────────────────────────────────── */
  function applyRemote(msg) {
    const editor = editorRef.current;
    if (!editor) { sync.errors.push("no-editor"); return; }
    const added = (msg.added || []).filter(isShared);
    const updated = (msg.updated || []).filter(isShared);
    const removed = (msg.removed || []).filter((id) => typeof id === "string");
    editor.store.mergeRemoteChanges(() => {
      /* 逐条兜住：单条坏记录不该让整批都应用不上 */
      for (const record of updated) {
        try { editor.store.put([record], "remote"); }
        catch (error) { sync.errors.push(record.id + ": " + String((error && error.message) || error)); }
      }
      for (const record of added) {
        try { editor.store.put([record], "remote"); }
        catch (error) { sync.errors.push(record.id + ": " + String((error && error.message) || error)); }
      }
      for (const id of removed) {
        try { editor.store.remove([id], "remote"); } catch (_) { /* 本来没有就算了 */ }
      }
    });
    sync.applied += 1;
  }

  /* 进板：并入服务端记录，再把「本页有、服务端没有」的记录补发上去
     （离线期间画的东西就靠这一步落库，不会被别人的 init 冲掉）。
     resync=true 表示这是对账回来的全量：多出来的本地记录属于漏删，清掉。 */
  function join(records, resync) {
    const editor = editorRef.current;
    const shared = (records || []).filter(isShared);
    if (!editor) { initRef.current = shared; return; }
    const remoteIds = new Set(shared.map((r) => r.id));
    const local = editor.store.allRecords().filter(isShared);
    editor.store.mergeRemoteChanges(() => {
      for (const record of shared) {
        try { editor.store.put([record], "remote"); }
        catch (error) { sync.errors.push(record.id + ": " + String((error && error.message) || error)); }
      }
      if (resync) {
        const out = outRef.current;
        for (const record of local) {
          if (remoteIds.has(record.id) || out.added.has(record.id) || out.updated.has(record.id)) continue;
          try { editor.store.remove([record.id], "remote"); } catch (_) {}
        }
      }
    });
    const localOnly = local.filter((r) => !remoteIds.has(r.id));
    if (localOnly.length) {
      const out = outRef.current;
      for (const record of localOnly) if (!out.removed.has(record.id)) out.added.set(record.id, record);
      flush();
    }
    initRef.current = null;
  }

  /* 条数对不上说明漏了消息：跟服务端要一份全量对账（限频，避免抖动） */
  function checkSize(serverSize) {
    const editor = editorRef.current;
    if (!editor || typeof serverSize !== "number") return;
    const out = outRef.current;
    if (out.added.size || out.updated.size || out.removed.size) return; // 本地还有没发出去的，先别对账
    const mine = editor.store.allRecords().filter(isShared).length;
    if (mine === serverSize) return;
    const now = Date.now();
    if (now - (resyncRef.current || 0) < 2500) return;
    resyncRef.current = now;
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ t: "resync" })); sync.resync += 1; } catch (_) {}
    }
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
        sync.msgs.push(msg.t + (msg.added ? "+" + msg.added.length : "") + (msg.updated ? "~" + msg.updated.length : "") + (msg.removed ? "-" + msg.removed.length : ""));
        if (msg.t === "init") {
          setOnline(msg.n || 1);
          join(msg.records || [], !!msg.resync);
        } else if (msg.t === "patch") {
          applyRemote(msg);
          checkSize(msg.size);
        } else if (msg.t === "presence") {
          setOnline(msg.n || 1);
        } else if (msg.t === "reload") {
          /* 管理员清空了画板：直接重载，拿到干净的空板 */
          location.reload();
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
