-- PR の CI の結果の写し（品質項目のうち CI で決まるもの＝「マージの前の CI」を自動で埋めるため、2026-12-01）。
-- マージ済みの PR は結果が変わらないので一度だけ読む。いつでも GitHub から作り直せる
CREATE TABLE IF NOT EXISTS gh_checks (
  repo TEXT NOT NULL,
  n INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  result TEXT NOT NULL,
  detail TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (repo, n)
);
