-- 起案→影響評価→ロードマップ（2026-12-03、v3-d）：工程を変える提案は承認依頼（kind=approve）の質問として持つ（別の表は作らない）。
-- change は変える中身（JSON）と、変える前と後の差（影響評価）。applied_at はメインが反映した時刻
ALTER TABLE plan_questions ADD COLUMN change TEXT;
ALTER TABLE plan_questions ADD COLUMN applied_at TEXT;
