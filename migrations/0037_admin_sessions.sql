-- 画面のログイン（rel-2 の 2 段目、2026-12-04）：管理の合言葉をブラウザに置かず、端末ごとのセッション（HttpOnly の cookie）に。
-- 持つのはセッションの印のハッシュだけ。30 日で切れる。端末ごとに取り消せる（行は消さずに印）
CREATE TABLE IF NOT EXISTS admin_sessions (
  hash TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
