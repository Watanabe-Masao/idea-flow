-- 提案の反映に失敗したとき、その理由（UI改修 P2、2026-12-03）。反映できたら消す
ALTER TABLE plan_questions ADD COLUMN apply_error TEXT;
