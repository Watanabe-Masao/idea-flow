-- 研究マップ：案ごとの「今の見立て」（2026-12-04）。正式な判断（採用・保留・見送り）やカードの判定（支持・反証）とは別の、途中の見立て。
-- 列を足すだけ（今の行はそのまま。空は「まだ見ていない」）。書き換えは履歴（plan_log）に前と後が残る
ALTER TABLE research_cards ADD COLUMN stance TEXT;
ALTER TABLE research_cards ADD COLUMN stance_why TEXT;
ALTER TABLE research_cards ADD COLUMN stance_next TEXT;
ALTER TABLE research_cards ADD COLUMN stance_at TEXT;
ALTER TABLE research_cards ADD COLUMN stance_by TEXT;
