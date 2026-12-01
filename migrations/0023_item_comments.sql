-- 項目への書き込み（渡辺さんが画面から、Claude がコネクタから返事。2026-12-01）。消さない
CREATE TABLE IF NOT EXISTS plan_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  item TEXT NOT NULL,
  by TEXT NOT NULL,
  text TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plan_comments_item ON plan_comments (repo, item, id);
