import React from "react";
import { createRoot } from "react-dom/client";
import { Tldraw } from "tldraw";
import "tldraw/tldraw.css";
import "./overlay.css";

/* ZFSN 在线画板
 * 用 tldraw 官方 SDK 打包成纯静态页，没有任何后端：
 *   · persistenceKey → 文档自动存进浏览器 IndexedDB（同一台设备刷新不丢）
 *   · 导出 PNG / SVG、插入图片都在 tldraw 自带菜单里
 *   · 深色配色跟随站点风格
 */
function App() {
  return (
    <div className="zb-root">
      <header className="zb-bar">
        <a className="zb-back" href="/">← ZFSN</a>
        <span className="zb-title">画板</span>
        <span className="zb-tip">自动保存在本机浏览器 · 右上角菜单可导出 PNG / SVG</span>
      </header>
      <div className="zb-canvas">
        <Tldraw
          persistenceKey="zfsn-board-v1"
          onMount={(editor) => {
            editor.user.updateUserPreferences({ colorScheme: "dark", locale: "zh-cn" });
          }}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
