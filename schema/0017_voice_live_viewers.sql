-- ══════════════════════════════════════════════════════════════
--  0017 —— ZF语音直播：观众登记表（软上限 20 的服务端拦截）
--
--  叠加式：只新增表，不改动既有列。
--  · live_viewers：按 (live_id, user_id) 登记/续期观众；last_seen 用于判定活跃。
--  · 观众峰值仍写在 live_streams.viewer_peak（0015 已有列），不新增 ALTER。
--
--  执行（本地 / 远端，可重复执行）：
--    npx wrangler d1 execute zfsn-db --local  --file=./schema/0017_voice_live_viewers.sql
--    npx wrangler d1 execute zfsn-db --remote --file=./schema/0017_voice_live_viewers.sql
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS live_viewers (
  live_id   TEXT NOT NULL,
  user_id   TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (live_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_live_viewers_stream ON live_viewers(live_id, last_seen);
