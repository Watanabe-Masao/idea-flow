-- 返事がどの依頼へのものか（2026-12-02）。ひとつの返事で複数の依頼に返すときに、全部を残す。
-- 返事待ちの依頼が 2 件以上ある項目では、返事先を必ず決める（まとめて返すときは複数を明示する）。
-- 前からある返事（行が無いもの）は、これまでどおり reply_to か「まだ返事の無い前の依頼すべて」で決める
CREATE TABLE IF NOT EXISTS plan_reply_links (
  repo TEXT NOT NULL,
  reply_id INTEGER NOT NULL,
  request_id INTEGER NOT NULL,
  PRIMARY KEY (repo, reply_id, request_id)
);
