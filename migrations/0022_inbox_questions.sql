-- 渡辺さんへの質問と答え（2026-12-01）。答えはそのまま「決めたこと」の記録になる。消さない
CREATE TABLE IF NOT EXISTS plan_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  item TEXT,
  q TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  asked_by TEXT NOT NULL,
  asked_at TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT,
  answered_by TEXT,
  seen_at TEXT
);
CREATE INDEX IF NOT EXISTS plan_questions_open ON plan_questions (repo, answered_at);
