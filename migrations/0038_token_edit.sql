-- 合言葉の役割・リポジトリを、出し直さずにあとから変える（rel-2、2026-12-04）。いつ・誰が変えたか
ALTER TABLE agent_tokens ADD COLUMN updated_at TEXT;
ALTER TABLE agent_tokens ADD COLUMN updated_by TEXT;
