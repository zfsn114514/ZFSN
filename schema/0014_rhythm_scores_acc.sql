-- 节拍护盾排行榜：记录 ACC 与精准格挡次数（P10 新评分体系）。
-- SQLite / D1 的 ADD COLUMN 不支持 IF NOT EXISTS，所以这个文件只需执行一次：
--   npx wrangler d1 execute zfsn-db --remote --file=schema/0014_rhythm_scores_acc.sql
-- 旧成绩的 accuracy / parries 会是 NULL，前端显示为“—”，也不影响旧 INSERT。
ALTER TABLE rhythm_scores ADD COLUMN accuracy REAL;
ALTER TABLE rhythm_scores ADD COLUMN parries INTEGER;