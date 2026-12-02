-- 質問の形をそろえる（2026-12-02、ux-2）：判断の目的・選択肢ごとの一言・勧めと根拠・判断による影響。質問そのものの欄として持つ（別の表は作らない）
ALTER TABLE plan_questions ADD COLUMN why TEXT;
ALTER TABLE plan_questions ADD COLUMN opt_notes TEXT;
ALTER TABLE plan_questions ADD COLUMN rec TEXT;
ALTER TABLE plan_questions ADD COLUMN rec_why TEXT;
ALTER TABLE plan_questions ADD COLUMN impact TEXT;
-- 質問の種類：decide（判断：方針・採否を決める。カードの形が要る）／approve（承認：マージ・公開など、用意したものを進めてよいかの確認）。無いものは判断として扱う
ALTER TABLE plan_questions ADD COLUMN kind TEXT;
