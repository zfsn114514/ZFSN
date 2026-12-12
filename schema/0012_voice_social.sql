-- ══════════════════════════════════════════════════════════════
--  0012 —— ZF语音第三方登录（Google / Microsoft / Steam）
--
--  只新增表，不改 voice_users / voice_sessions 的既有列：
--    · voice_identities：第三方身份 → voice_users 的绑定关系；
--    · voice_oauth_states：10 分钟有效的 state / PKCE verifier；
--    · voice_oauth_pending：首次社交登录但还没有邀请码时的短期票据，
--      用户用已有账号密码登录/注册后由服务端完成绑定。
--
--  执行：
--    npm run voice:social:d1
--    npm run voice:social:d1:local
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS voice_identities (
  provider      TEXT NOT NULL,              -- google | microsoft | steam
  subject       TEXT NOT NULL,              -- OIDC sub / Microsoft id / SteamID64
  user_id       TEXT NOT NULL,              -- voice_users.id
  email         TEXT,
  display_name  TEXT,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS idx_vi_user ON voice_identities(user_id);

CREATE TABLE IF NOT EXISTS voice_oauth_states (
  state_hash  TEXT PRIMARY KEY,
  provider    TEXT NOT NULL,
  invite      TEXT,
  nonce       TEXT,
  verifier    TEXT,
  return_to   TEXT,
  created_at  INTEGER NOT NULL,
  exp         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_oauth_pending (
  ticket_hash  TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  subject      TEXT NOT NULL,
  email        TEXT,
  display_name TEXT,
  invite       TEXT,
  created_at   INTEGER NOT NULL,
  exp          INTEGER NOT NULL,
  used         INTEGER NOT NULL DEFAULT 0
);
