/* 通关记录（本地）：只存最佳用时与最远阶段，纯 localStorage，不需要服务端。
 * 排行榜暂不做；以后要接 D1，只需要把 setBest/getBest 换成一次 fetch。
 */

const KEY = "resonance.best.v1";

function readAll() {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}"); }
  catch (_) { return {}; }
}

export function getBest(bossId) {
  return readAll()[bossId] || null;
}

/** 只在「更快」或首次通关时写入；返回是否刷新了记录 */
export function setBest(bossId, seconds) {
  const all = readAll();
  const cur = all[bossId];
  if (cur && cur.time <= seconds) return false;
  all[bossId] = { time: seconds, at: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (_) { /* 隐私模式忽略 */ }
  return true;
}

export function getMaxPhase(bossId) {
  const b = readAll()[bossId];
  return b && b.maxPhase ? b.maxPhase : 0;
}

export function setMaxPhase(bossId, phaseIdx) {
  const all = readAll();
  const rec = all[bossId] || {};
  if ((rec.maxPhase || 0) >= phaseIdx + 1) return;
  rec.maxPhase = phaseIdx + 1;
  all[bossId] = rec;
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (_) { /* ignore */ }
}
