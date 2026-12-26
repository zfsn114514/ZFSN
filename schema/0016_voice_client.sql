-- ══════════════════════════════════════════════════════════════
--  0016 —— ZFVoice 本地客户端地基：社交一次性 code / 同步游标
--
--  叠加式：只新增表，不修改既有行的数据。
--
--  · client_auth_codes：社交回环一次性授权码（60 秒、单次、绑定 provider + userId）。
--  · sync_events：内部同步事件幂等去重表。
--  · sync_cursor：对账游标（k/v）。
--
--  token_epoch 列说明：
--  SQLite 的 ADD COLUMN 没有 IF NOT EXISTS，重复执行会报「duplicate column」。
--  因此 voice_users.token_epoch（INTEGER NOT NULL DEFAULT 0）由 Worker 启动时
--  的 ensureVoiceClientSchema() 幂等补列（存在则跳过），不在本 SQL 里 ALTER，
--  保证本文件可重复执行、且不破坏 zfsn-db 既有数据。
--
--  执行（本地 / 远端，可重复执行）：
--    npx wrangler d1 execute zfsn-db --local  --file=./schema/0016_voice_client.sql
--    npx wrangler d1 execute zfsn-db --remote --file=./schema/0016_voice_client.sql
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS client_auth_codes (
  code       TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  provider   TEXT NOT NULL,                    -- google | github | steam
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cac_user ON client_auth_codes(user_id);

-- 内部同步：事件幂等去重（eventId 唯一）。
CREATE TABLE IF NOT EXISTS sync_events (
  event_id   TEXT PRIMARY KEY,
  entity     TEXT NOT NULL,
  record_id  TEXT,
  updated_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_events_entity ON sync_events(entity, record_id);

-- 对账游标（k/v）。
CREATE TABLE IF NOT EXISTS sync_cursor (
  k          TEXT PRIMARY KEY,
  v          TEXT,
  updated_at INTEGER NOT NULL
);
