-- ══════════════════════════════════════════════════════════════
--  相册照片点赞
--
--  gallery_photos.likes 是冗余计数（读列表时不想每张都去 count）；
--  gallery_likes 按 (photo, ip) 记一条，负责防刷：同一个人再点一次就是取消。
--  D1/SQLite 不支持 ADD COLUMN IF NOT EXISTS，重复执行会报 duplicate column，
--  报错可以忽略（说明已经加过了）。
-- ══════════════════════════════════════════════════════════════

ALTER TABLE gallery_photos ADD COLUMN likes INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS gallery_likes (
  photo_id TEXT NOT NULL,
  ip       TEXT NOT NULL,
  ts       INTEGER NOT NULL,
  PRIMARY KEY (photo_id, ip)
);
CREATE INDEX IF NOT EXISTS idx_gallery_likes_photo ON gallery_likes (photo_id);
