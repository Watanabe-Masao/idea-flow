-- 承認依頼（kind=approve）で、マージを承認する PR の番号（JSON の配列）。ここに書いた PR だけ、マージで自動で「承認済み」にする。
-- 文（q）に出てくる #番号は参照として扱い、拾わない（12/5、weather-note-cf Q158：参照の #798 のマージで承認済みになった）
ALTER TABLE plan_questions ADD COLUMN prs TEXT;
