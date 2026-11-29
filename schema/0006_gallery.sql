-- ══════════════════════════════════════════════════════════════
--  相册：分类 / 文件夹 / 照片
--
--  gallery_folders 是用户可见的文件夹；gallery_categories 是跨文件夹标签。
--  一张照片归属一个文件夹，同时可带一个分类标签。
--  private = 1 的文件夹复用私密作品 PIN：未解锁时公开接口不返回其标题、
--  封面或照片路径；照片媒体接口也必须再过一次闸门。
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS gallery_categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  ord        INTEGER NOT NULL DEFAULT 0,
  ts         INTEGER NOT NULL,
  time       TEXT
);

CREATE TABLE IF NOT EXISTS gallery_folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  descr      TEXT,
  category_id TEXT,
  private    INTEGER NOT NULL DEFAULT 0,
  cover      TEXT,
  ord        INTEGER NOT NULL DEFAULT 0,
  ts         INTEGER NOT NULL,
  time       TEXT
);
CREATE INDEX IF NOT EXISTS idx_gallery_folders_category ON gallery_folders (category_id, ord, ts DESC);
CREATE INDEX IF NOT EXISTS idx_gallery_folders_private ON gallery_folders (private, ord, ts DESC);

CREATE TABLE IF NOT EXISTS gallery_photos (
  id         TEXT PRIMARY KEY,
  folder_id  TEXT NOT NULL,
  category_id TEXT,
  title      TEXT,
  path       TEXT NOT NULL,
  thumb      TEXT,
  mime       TEXT,
  size       INTEGER NOT NULL DEFAULT 0,
  width      INTEGER,
  height     INTEGER,
  compressed INTEGER NOT NULL DEFAULT 0,
  origin_name TEXT,
  ord        INTEGER NOT NULL DEFAULT 0,
  ts         INTEGER NOT NULL,
  time       TEXT
);
CREATE INDEX IF NOT EXISTS idx_gallery_photos_folder ON gallery_photos (folder_id, ord, ts DESC);
CREATE INDEX IF NOT EXISTS idx_gallery_photos_category ON gallery_photos (category_id, ord, ts DESC);
