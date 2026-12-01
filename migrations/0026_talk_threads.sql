-- トーク②（2026-12-01、改善提案の②）：スレッドの開閉、依頼と返事のつながり、要確認、質問の保留。消さない
-- スレッド（工程グループ）の開閉。行が無いスレッドは「開いている」。閉じる・再開するたび plan_log（target = thread:<id>）に残す
CREATE TABLE IF NOT EXISTS talk_threads (
  repo TEXT NOT NULL,
  thread TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  memo TEXT,
  at TEXT NOT NULL,
  by TEXT NOT NULL,
  PRIMARY KEY (repo, thread)
);
-- 依頼（渡辺さんの書き込み）と返事のつながり。reply_to が無い返事は、同じ項目でまだ返事の無い前の依頼すべてへの返事とみなす
ALTER TABLE plan_comments ADD COLUMN reply_to INTEGER;
-- 依頼を渡辺さんが「確認して対応済み」にした時刻（返事あり・要確認 → 対応済み）
ALTER TABLE plan_comments ADD COLUMN done_at TEXT;
-- 質問の保留：未回答のまま、再確認の日を持つ
ALTER TABLE plan_questions ADD COLUMN hold_until TEXT;
-- これまでの依頼で、もう返事があったものは対応済みにしておく（要確認が昔の分で溢れないように。関連を確定できる範囲の引き継ぎ）
UPDATE plan_comments SET done_at = '2026-12-01T00:00:00.000Z'
  WHERE by LIKE '渡辺さん%' AND EXISTS (SELECT 1 FROM plan_comments c2 WHERE c2.repo = plan_comments.repo AND c2.item = plan_comments.item AND c2.id > plan_comments.id AND c2.by NOT LIKE '渡辺さん%');
