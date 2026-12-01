-- トークの既読（2026-12-01、改善提案の③）。読み手ごと・スレッドごとに「どこまで読んだか」。
-- upto はサーバーが付けたメッセージの時刻（端末の時計は使わない）。書くときは大きい方を残す（遅れた送信・再送で戻らない）。
-- 読み手は今は「渡辺さん」一人（合言葉 ADMIN_TOKEN）。人が増えたら認証を足して reader を分ける
CREATE TABLE IF NOT EXISTS talk_seen (
  reader TEXT NOT NULL,
  repo TEXT NOT NULL,
  thread TEXT NOT NULL,
  upto TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (reader, repo, thread)
);
