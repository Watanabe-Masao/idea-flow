-- 研究マップ（段階1、2026-12-03）：ひとつの問いを枝分かれさせて調べ、根拠をたどる。工程表とは別の表（工程の依存関係には混ぜない）
-- 研究（プロジェクトに複数置ける）
CREATE TABLE research_maps (
  repo TEXT NOT NULL, id TEXT NOT NULL, project TEXT NOT NULL, title TEXT NOT NULL, root TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT, PRIMARY KEY (repo, id)
);
-- カード（起点・視点・調査・実験…）。親は同じ研究のカード（起点だけ親なし）。親は変えない。作業の状態と判断は別
CREATE TABLE research_cards (
  repo TEXT NOT NULL, id TEXT NOT NULL, map TEXT NOT NULL, parent TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, owner TEXT,
  work TEXT NOT NULL DEFAULT 'todo', verdict TEXT NOT NULL DEFAULT 'none', rev INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (repo, id)
);
CREATE INDEX research_cards_map ON research_cards (repo, map);
-- 版（問い・確かめ方・結果・限界を追記。上書きしない）。request_id で再送を照合（同じ ID・同じ内容は最初の結果、違う内容は競合）
CREATE TABLE research_revisions (
  repo TEXT NOT NULL, card TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL, reason TEXT, by TEXT, at TEXT NOT NULL,
  request_id TEXT, req_hash TEXT, PRIMARY KEY (repo, card, rev)
);
CREATE UNIQUE INDEX research_rev_request ON research_revisions (repo, request_id) WHERE request_id IS NOT NULL;
-- 参照（根拠・工程リンク。段階2で比較・反証）。親子の線とは別
CREATE TABLE research_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, card TEXT NOT NULL, card_rev INTEGER NOT NULL, role TEXT NOT NULL,
  target TEXT NOT NULL, target_rev INTEGER, note TEXT, by TEXT, at TEXT NOT NULL, request_id TEXT, req_hash TEXT
);
CREATE INDEX research_refs_card ON research_refs (repo, card);
CREATE UNIQUE INDEX research_ref_request ON research_refs (repo, request_id) WHERE request_id IS NOT NULL;
