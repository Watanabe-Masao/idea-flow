-- AI の身元と許可（rel-2、2026-12-04）：コネクタの合言葉を、役割つきで何本でも出せるように。合言葉そのものは持たず、ハッシュだけ
-- role：main（すべて書ける）／worker（メインの名前では書けない）／read（読むだけ）。repos：書ける・読めるリポジトリ（JSON の配列。NULL はすべて）
CREATE TABLE IF NOT EXISTS agent_tokens (
  hash TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  role TEXT NOT NULL,
  repos TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);
-- 履歴に、名乗り（by）とは別に、認証された身元（どの合言葉で書いたか）を残す
ALTER TABLE plan_log ADD COLUMN actor TEXT;
