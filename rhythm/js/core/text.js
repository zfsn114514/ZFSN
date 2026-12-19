/* 文字组件与逐字显示。纯函数，游戏、编辑器和测试共用。 */

export const TEXT_ALIGNS = ["left", "center", "right"];
export const TEXT_FONTS = {
  mc: "MCBitmap, monospace",
  mono: "ui-monospace, SFMono-Regular, Consolas, monospace",
  sans: "system-ui, -apple-system, 'Segoe UI', sans-serif"
};

/* 这些标点之后多停一点，读起来更像人在说话。
   标点本身已经显示出来，停顿加在它的后面。 */
const PUNCTUATION = new Set(Array.from("，。！？、；：,.!?;:…—"));

export function textLength(text) {
  return Array.from(String(text ?? "")).length;
}

/**
 * 计算逐字显示到第几个字符。
 * elapsed 是从文字组件 start 开始经过的秒数；返回 0..总字数。
 */
export function countVisible(text, elapsed, charsPerSecond = 24, punctuationPause = .18) {
  const chars = Array.from(String(text ?? ""));
  if (!chars.length || !(elapsed > 0)) return 0;
  const cps = Math.max(1, Number(charsPerSecond) || 24);
  const pause = Math.max(0, Number(punctuationPause) || 0) * cps;
  let budget = elapsed * cps;
  let count = 0;
  for (const ch of chars) {
    if (budget < 1) break;
    budget -= 1;
    count++;
    if (PUNCTUATION.has(ch)) budget -= pause;
  }
  return count;
}

export function splitVisibleLines(text, count) {
  const chars = Array.from(String(text ?? ""));
  const n = Number.isFinite(count) ? Math.max(0, Math.min(chars.length, Math.round(count))) : 0;
  const visible = chars.slice(0, n).join("");
  return visible.split("\n");
}
