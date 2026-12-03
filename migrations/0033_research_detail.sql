-- 研究マップ PR C（2026-12-03）：関係に「詳しい中身」と「どの部分に効くか」を足す（列を足すだけ。今の行はそのまま）
-- detail：人が確かめた出典（誰が・いつ・何を・範囲・限界）、比較の候補ごとの事実・見立て・未確認、判断の理由・見直しの条件（JSON）
-- part：支持・反証・留保が仮説のどの部分に効くか
ALTER TABLE research_refs ADD COLUMN detail TEXT;
ALTER TABLE research_refs ADD COLUMN part TEXT;
