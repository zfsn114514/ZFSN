/* 选曲页 / 游戏页共享的纯函数辅助：交互目标判定、焦点管理、HUD 数值缓存。
   不依赖核心引擎（engine/audio/renderer），便于在无浏览器环境下单测。 */

export const INTERACTIVE_SELECTOR =
  "button, a[href], input, select, textarea, [role='button'], [role='link'], [tabindex]:not([tabindex='-1'])";

/* 判断目标是否落在可交互控件内。
   原生控件行为优先：全局快捷键（空格 / 回车 / 方向键等）只在列表或非交互区域生效。 */
export function isInteractiveElement(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  if (["button", "a", "input", "select", "textarea"].includes(tag)) return true;
  if (typeof el.closest === "function") {
    return Boolean(el.closest(INTERACTIVE_SELECTOR));
  }
  return false;
}

/* 收集容器内当前可聚焦的元素（隐藏 / 禁用的排除）。 */
export function getFocusable(container) {
  if (!container || typeof container.querySelectorAll !== "function") return [];
  const nodes = container.querySelectorAll(
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );
  return [...nodes].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/* 焦点陷阱：Tab / Shift+Tab 在对话框内循环，不把焦点漏到遮罩背后。
   命中陷阱返回 true（调用方应停止后续默认行为）。 */
export function trapTabKey(event, container) {
  if (!event || event.key !== "Tab" || !container) return false;
  const focusable = getFocusable(container);
  if (!focusable.length) return true;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/* HUD 数值缓存：记录上次写入 DOM 的值，仅在变化时更新，避免每帧重复回流。 */
export function createHudCache() {
  const last = {};
  return {
    changed(key, value) {
      if (last[key] === value) return false;
      last[key] = value;
      return true;
    },
    reset() {
      for (const k of Object.keys(last)) delete last[k];
    }
  };
}
