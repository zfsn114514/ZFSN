-- ══════════════════════════════════════════════════════════════
-- 0007 站点头像库
--
-- 后台上传过的头像先归档在这里，未手动删除前一直可选；
-- 当前使用中的头像路径保存在 appearance 站点设置里。
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS site_avatars (
  id          TEXT PRIMARY KEY,
  path        TEXT NOT NULL,
  mime        TEXT,
  size        INTEGER NOT NULL DEFAULT 0,
  width       INTEGER,
  height      INTEGER,
  origin_name TEXT,
  ts          INTEGER NOT NULL,
  time        TEXT
);

CREATE INDEX IF NOT EXISTS idx_site_avatars_ts ON site_avatars (ts DESC);
