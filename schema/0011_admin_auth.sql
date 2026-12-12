-- 0011_admin_auth.sql
-- 管理后台「记住登录 / 自动登录」。
-- 只保存随机令牌的 SHA-256 哈希，不保存明文密码。
-- 改密码时 Worker 会同时清空 sessions 与本表，所有设备立即失效。

CREATE TABLE IF NOT EXISTS admin_remember (
  token_hash   TEXT PRIMARY KEY,
  username     TEXT NOT NULL,
  ip           TEXT,
  ua           TEXT,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  exp          INTEGER NOT NULL,
  revoked      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_admin_remember_exp
  ON admin_remember(exp, revoked);
