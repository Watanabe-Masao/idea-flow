-- 「保存した」と「メインが拾った」を分ける（2026-12-02）。依頼をメインがコネクタで読んだ（today・comments）時刻
ALTER TABLE plan_comments ADD COLUMN picked_at TEXT;
