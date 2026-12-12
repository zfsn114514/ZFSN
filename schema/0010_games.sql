-- 0010_games.sql
-- 游戏战况：ZF 语音登录后的公开战绩、PK 对局和跨子域游戏会话。
-- 只存展示需要的字段，不存 IP / UA 到公开表；game_sessions 单独保存登录态。

CREATE TABLE IF NOT EXISTS game_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  exp        INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  ip         TEXT,
  ua         TEXT
);
CREATE INDEX IF NOT EXISTS idx_game_sessions_user ON game_sessions(user_id, exp);

CREATE TABLE IF NOT EXISTS game_records (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  game        TEXT NOT NULL,              -- typing | minesweeper
  mode        TEXT NOT NULL,              -- pinyin / sentence / beginner ...
  variant     TEXT NOT NULL DEFAULT '',   -- zh / en / 1 等可选变体
  difficulty  TEXT NOT NULL DEFAULT '',
  score       REAL NOT NULL DEFAULT 0,    -- typing: CPM；minesweeper: 用时 ms
  cpm         REAL NOT NULL DEFAULT 0,
  accuracy    REAL NOT NULL DEFAULT 0,
  combo       INTEGER NOT NULL DEFAULT 0,
  elapsed_ms  INTEGER NOT NULL DEFAULT 0,
  result      TEXT NOT NULL DEFAULT 'solo', -- solo | win | loss | draw
  is_public   INTEGER NOT NULL DEFAULT 0,
  match_id    TEXT,
  metrics     TEXT,                        -- JSON 原始指标
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_game_records_board
  ON game_records(game, mode, is_public, score DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_records_user
  ON game_records(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_records_match
  ON game_records(match_id);

CREATE TABLE IF NOT EXISTS game_matches (
  id          TEXT PRIMARY KEY,
  game        TEXT NOT NULL,
  mode        TEXT NOT NULL,
  variant     TEXT NOT NULL DEFAULT '',
  difficulty  TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL,               -- waiting | playing | finished | abandoned
  config      TEXT,
  seed        TEXT,
  player_a    TEXT NOT NULL,
  player_b    TEXT NOT NULL,
  winner_id   TEXT,
  result      TEXT,                        -- JSON：双方指标和判定原因
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_game_matches_created
  ON game_matches(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_matches_game
  ON game_matches(game, created_at DESC);

CREATE TABLE IF NOT EXISTS game_match_players (
  match_id      TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  score         REAL NOT NULL DEFAULT 0,
  cpm           REAL NOT NULL DEFAULT 0,
  accuracy      REAL NOT NULL DEFAULT 0,
  combo         INTEGER NOT NULL DEFAULT 0,
  elapsed_ms    INTEGER NOT NULL DEFAULT 0,
  result        TEXT NOT NULL DEFAULT '',  -- win | loss | draw | forfeit | abandoned
  metrics       TEXT,
  PRIMARY KEY (match_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_game_match_players_user
  ON game_match_players(user_id);
