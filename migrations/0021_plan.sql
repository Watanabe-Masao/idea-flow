-- 工程表（2026-12-01 渡辺さん：idea-flow を工程表に置き換える）。前の地図・決まりの表は消さずに残す（使わない）。
-- プロジェクト：目標（完了条件）の並びと、関係する Issue。data は JSON（name・issue・goals）
CREATE TABLE IF NOT EXISTS plan_projects (
  repo TEXT NOT NULL,
  id TEXT NOT NULL,
  ord INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (repo, id)
);
-- 項目：状態（s）・担当（owner）・種類（kind）は絞り込みに使うので列にも持つ。ほかは data の JSON
CREATE TABLE IF NOT EXISTS plan_items (
  repo TEXT NOT NULL,
  id TEXT NOT NULL,
  project TEXT NOT NULL,
  ord INTEGER NOT NULL DEFAULT 0,
  s TEXT NOT NULL,
  owner TEXT,
  kind TEXT,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (repo, id)
);
CREATE INDEX IF NOT EXISTS plan_items_project ON plan_items (repo, project, ord);
-- 品質項目と層などの、表ごとに1つの文書（key：qa・layers）
CREATE TABLE IF NOT EXISTS plan_meta (
  repo TEXT NOT NULL,
  key TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo, key)
);
-- 書き換えの履歴（誰が・いつ・何を・前と後）。消さない
CREATE TABLE IF NOT EXISTS plan_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  at TEXT NOT NULL,
  by TEXT NOT NULL,
  target TEXT NOT NULL,
  before TEXT,
  after TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS plan_log_target ON plan_log (repo, target, at);
-- GitHub の Issue・PR の写し（状態から「レビュー待ち」「済み」を決めるため）。いつでも GitHub から作り直せる
CREATE TABLE IF NOT EXISTS gh_items (
  repo TEXT NOT NULL,
  n INTEGER NOT NULL,
  pr INTEGER NOT NULL,
  state TEXT NOT NULL,
  draft INTEGER NOT NULL DEFAULT 0,
  merged_at TEXT,
  created_at TEXT,
  closed_at TEXT,
  title TEXT NOT NULL,
  tasks TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo, n)
);
CREATE TABLE IF NOT EXISTS gh_sync (
  repo TEXT PRIMARY KEY,
  synced_at TEXT NOT NULL,
  since TEXT
);
