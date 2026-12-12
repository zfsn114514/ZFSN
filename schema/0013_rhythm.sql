-- 0013_rhythm.sql
-- 节拍护盾：云端谱面 + 排行榜
-- 在 Cloudflare D1 上执行：
--   npx wrangler d1 execute zfsn-db --remote --file=./schema/0013_rhythm.sql
-- 本地：
--   npx wrangler d1 execute zfsn-db --local --file=./schema/0013_rhythm.sql

CREATE TABLE IF NOT EXISTS rhythm_charts (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  artist      TEXT NOT NULL,
  bpm         INTEGER NOT NULL,
  difficulty  INTEGER NOT NULL,
  duration    REAL NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  audio       TEXT NOT NULL DEFAULT 'null',
  data        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rhythm_charts_updated
  ON rhythm_charts (updated_at DESC);

-- 纯客户端游戏的成绩只能做基础限频和范围校验；这里不是可信竞技排名。
CREATE TABLE IF NOT EXISTS rhythm_scores (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chart_id    TEXT NOT NULL,
  name        TEXT NOT NULL,
  rating      TEXT NOT NULL,
  score       INTEGER NOT NULL,
  blocks      INTEGER NOT NULL,
  hits        INTEGER NOT NULL,
  max_combo   INTEGER NOT NULL,
  duration    REAL NOT NULL,
  ip_hash     TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rhythm_scores_chart
  ON rhythm_scores (chart_id, score DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_rhythm_scores_ip
  ON rhythm_scores (ip_hash, created_at DESC);
