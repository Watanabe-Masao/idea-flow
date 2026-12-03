-- 提案の反映（rel-1、2026-12-04）：反映中の印。同じ提案を同時に二度反映しない（取ったほうだけが書く。古い印は 5 分で切れる）
ALTER TABLE plan_questions ADD COLUMN applying_at TEXT;
