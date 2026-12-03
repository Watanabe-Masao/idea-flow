// テスト用の D1 の代わり（node:sqlite。migrations をすべて流す）
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const conv = (v: unknown) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v === undefined ? null : v);

class Stmt {
  args: unknown[] = [];
  db: DatabaseSync; sql: string;
  constructor(db: DatabaseSync, sql: string) { this.db = db; this.sql = sql; }
  bind(...a: unknown[]) { const s = new Stmt(this.db, this.sql); s.args = a.map(conv); return s; }
  async all() { return { results: this.db.prepare(this.sql).all(...(this.args as never[])) }; }
  async first() { return this.db.prepare(this.sql).get(...(this.args as never[])) ?? null; }
  // D1 と同じく meta.last_row_id・changes を返す
  async run() { const r = this.db.prepare(this.sql).run(...(this.args as never[])); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; }
}

export function fakeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + f, 'utf8'));
  const D1 = {
    prepare: (sql: string) => new Stmt(db, sql),
    // 本物の D1 と同じく、文ごとの結果（results）を返す（SELECT なら行、ほかは空）
    batch: async (ss: Stmt[]) => { const out: { results: unknown[]; success: boolean }[] = []; db.exec('BEGIN'); try { for (const s of ss) { const st = db.prepare(s.sql); out.push(/^\s*select/i.test(s.sql) ? { results: st.all(...(s.args as never[])), success: true } : (r => ({ results: [], success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }))(st.run(...(s.args as never[])))); } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } return out; },
  };
  return { DB: D1, MCP_TOKEN: 'tok', ADMIN_TOKEN: 'adm' } as never;
}
