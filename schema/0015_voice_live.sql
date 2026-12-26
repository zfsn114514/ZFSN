-- ══════════════════════════════════════════════════════════════
--  0015 —— ZF语音直播（客户端内推 LiveKit，网页端可观看）
--
--  叠加式：只新增表，不改动任何既有 voice_ / channels / 频道表的列。
--  房间名前缀 live-<id>，与语音频道 channelId 不冲突。
--
--  执行（本地 / 远端）：
--    npx wrangler d1 execute zfsn-db --local  --file=./schema/0015_voice_live.sql
--    npx wrangler d1 execute zfsn-db --remote --file=./schema/0015_voice_live.sql
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS live_streams (
  id             TEXT PRIMARY KEY,              -- 直播 id；房间名 = "live-" + id
  owner_id       TEXT NOT NULL,                 -- 主播 voice_users.id
  channel_id     TEXT,                          -- 可选：来源语音频道 id
  title          TEXT NOT NULL,                 -- 直播标题（必填）
  cover_ref      TEXT,                          -- 可选封面（MEDIA key）
  status         TEXT NOT NULL DEFAULT 'live', -- live | ended
  started_at     INTEGER NOT NULL,
  ended_at       INTEGER,
  last_heartbeat INTEGER,                        -- 最近一次心跳；断流 90 秒可由列表侧判定结束
  viewer_peak    INTEGER NOT NULL DEFAULT 0,    -- 观众峰值（软上限 20）
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  deleted_at     INTEGER                        -- 软删标记
);
CREATE INDEX IF NOT EXISTS idx_live_status ON live_streams(status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_live_owner ON live_streams(owner_id);
