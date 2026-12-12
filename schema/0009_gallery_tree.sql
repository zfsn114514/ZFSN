-- 0009_gallery_tree.sql
-- 相册树形改造：文件夹增加 parent_id；照片继续用 folder_id 作为父级，'' 表示相册根层级。
-- 迁移是向后兼容的：旧文件夹全部落到根层级，旧照片保持原 folder_id，并为旧数据补连续 ord。

ALTER TABLE gallery_folders ADD COLUMN parent_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_gallery_folders_parent ON gallery_folders(parent_id, ord);
CREATE INDEX IF NOT EXISTS idx_gallery_photos_folder ON gallery_photos(folder_id, ord);

-- 旧数据 ord 可能都是 0：按原 ord + 上传时间重排，保证同一层级排序稳定。
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY parent_id ORDER BY ord ASC, ts DESC) - 1 AS rn
  FROM gallery_folders
)
UPDATE gallery_folders
SET ord = (SELECT rn FROM ranked WHERE ranked.id = gallery_folders.id);

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY folder_id ORDER BY ord ASC, ts DESC) - 1 AS rn
  FROM gallery_photos
)
UPDATE gallery_photos
SET ord = (SELECT rn FROM ranked WHERE ranked.id = gallery_photos.id);
