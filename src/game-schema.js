/* ============================================================
 * 游戏表的幂等兜底。
 *
 * 正式迁移仍然走 `npm run games:d1`（schema/0010_games.sql）。
 * 这里保留同一份 CREATE TABLE IF NOT EXISTS，用于首次上线时
 * 远程 D1 还没执行迁移的窗口：第一个 /api/games/* 请求会自己补齐，
 * 避免登录后战绩接口直接 500。DDL 全部幂等，不会覆盖已有数据。
 * ============================================================ */

const GAME_SCHEMA_SQL = `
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
  game        TEXT NOT NULL,
  mode        TEXT NOT NULL,
  variant     TEXT NOT NULL DEFAULT '',
  difficulty  TEXT NOT NULL DEFAULT '',
  score       REAL NOT NULL DEFAULT 0,
  cpm         REAL NOT NULL DEFAULT 0,
  accuracy    REAL NOT NULL DEFAULT 0,
  combo       INTEGER NOT NULL DEFAULT 0,
  elapsed_ms  INTEGER NOT NULL DEFAULT 0,
  result      TEXT NOT NULL DEFAULT 'solo',
  is_public   INTEGER NOT NULL DEFAULT 0,
  match_id    TEXT,
  metrics     TEXT,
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
  status      TEXT NOT NULL,
  config      TEXT,
  seed        TEXT,
  player_a    TEXT NOT NULL,
  player_b    TEXT NOT NULL,
  winner_id   TEXT,
  result      TEXT,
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
  result        TEXT NOT NULL DEFAULT '',
  metrics       TEXT,
  PRIMARY KEY (match_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_game_match_players_user
  ON game_match_players(user_id);
`;

let schemaPromise = null;

/** 幂等补齐游戏表；不支持 exec 的旧运行时直接跳过，交给正式迁移。 */
export function ensureGameSchema(env) {
  if (!env || !env.DB || typeof env.DB.exec !== "function") return Promise.resolve(false);
  if (schemaPromise) return schemaPromise;
  schemaPromise = env.DB.exec(GAME_SCHEMA_SQL)
    .then(function () { return true; })
    .catch(function (err) {
      schemaPromise = null;
      try { console.warn("game schema ensure failed:", err && err.message ? err.message : err); } catch (_) {}
      return false;
    });
  return schemaPromise;
}
