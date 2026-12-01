// 工程表（2026-12-01 渡辺さん：idea-flow を工程表に置き換える）。
// 工程（プロジェクト → 目標・項目）を D1 に持ち、GitHub の Issue・PR の状態を写して「レビュー待ち」「済み」を自動で決める。
// 書くのは Claude（コネクタ）。メインのスレッドはすべて、ほかのスレッドは自分の状態とメモだけ。書き換えはすべて履歴に残す。
import type { Env } from './types.ts';
import { gh } from './gh.ts';
import { nowIso } from './util.ts';

export const DEFAULT_REPO = 'Watanabe-Masao/weather-note-cf';
export const MAIN_NAMES = ['メイン', 'main'];
export const isMain = (as: string) => MAIN_NAMES.includes(as.trim());

/** 状態。review（レビュー待ち）は PR が開いているときに自動で付く（手でも付けられる） */
export const STATES: Record<string, string> = { done: '済み', doing: '進行中', review: 'レビュー待ち', plan: '予定', wait: '待ち', judge: '判断待ち', date: '決まった日', stop: '中止' };
/** 種類（GitHub の Issue の型の考え方） */
export const KINDS: Record<string, string> = { feat: '機能', fix: '不具合', research: '調査', ops: '保守・運用', check: '確認', doc: '文書', event: '日付' };
/** 待っている相手の種類 */
export const WAITS: Record<string, string> = { human: '人の判断', device: '実機での確認', data: 'データ（貼り付け・たまるのを待つ）', date: '決まった日', work: 'ほかの作業' };

export type Goal = [string, 'done' | 'doing' | 'todo'];
export type Project = { id: string; ord: number; name: string; issue?: string; goals: Goal[] };
export type Prem = { t: string; moved?: boolean; asked?: boolean; note?: string };
export type Item = {
  id: string; project: string; ord: number; t: string; s: string;
  kind?: string; owner?: string; from?: string; to?: string; mile?: string; pr?: string[]; ref?: string;
  wait?: [string, string]; deps?: string[]; prem?: Prem[]; fin?: string; qa?: [string, string][];
  ball?: string; ask?: string; due?: string; later?: boolean; note?: string; closes?: number[];
};
export type GhItem = { n: number; pr: boolean; state: string; draft: boolean; merged_at: string | null; created_at: string | null; closed_at: string | null; title: string; tasks: [boolean, string][] };
export type Eff = { s: string; why?: string; pr?: string[] };

const ITEM_FIELDS = ['t', 's', 'kind', 'owner', 'from', 'to', 'mile', 'pr', 'ref', 'wait', 'deps', 'prem', 'fin', 'qa', 'ball', 'ask', 'due', 'later', 'note', 'closes', 'project', 'ord'] as const;
/** ほかのスレッドが書いてよい欄（自分の状態・待っている相手・メモ・渡辺さんへのお願い） */
export const THREAD_FIELDS = ['s', 'note', 'wait', 'ask'];

export const numsOf = (t: string | undefined) => [...new Set([...String(t ?? '').matchAll(/(?<![\w/])#(\d{1,5})\b/g)].map(m => Number(m[1])))];

// ---- 読む ----

export async function loadPlan(env: Env, repo: string) {
  const ps = (await env.DB.prepare('SELECT id, ord, data FROM plan_projects WHERE repo = ? ORDER BY ord, id').bind(repo).all<{ id: string; ord: number; data: string }>()).results;
  const is = (await env.DB.prepare('SELECT id, project, ord, s, data FROM plan_items WHERE repo = ? ORDER BY ord, id').bind(repo).all<{ id: string; project: string; ord: number; s: string; data: string }>()).results;
  const meta = (await env.DB.prepare('SELECT key, data FROM plan_meta WHERE repo = ?').bind(repo).all<{ key: string; data: string }>()).results;
  const projects: Project[] = ps.map(p => ({ ...JSON.parse(p.data), id: p.id, ord: p.ord }));
  const items: Item[] = is.map(i => ({ ...JSON.parse(i.data), id: i.id, project: i.project, ord: i.ord, s: i.s }));
  const m = Object.fromEntries(meta.map(x => [x.key, JSON.parse(x.data)]));
  return { projects, items, qa: (m.qa ?? {}) as Record<string, unknown>, layers: (m.layers ?? []) as unknown[] };
}

export async function ghMap(env: Env, repo: string, nums: number[]): Promise<Map<number, GhItem>> {
  const out = new Map<number, GhItem>();
  if (!nums.length) return out;
  for (let i = 0; i < nums.length; i += 90) {
    const part = nums.slice(i, i + 90);
    const rows = (await env.DB.prepare(`SELECT * FROM gh_items WHERE repo = ? AND n IN (${part.map(() => '?').join(',')})`).bind(repo, ...part).all<Record<string, unknown>>()).results;
    for (const r of rows) out.set(Number(r.n), { n: Number(r.n), pr: !!r.pr, state: String(r.state), draft: !!r.draft, merged_at: (r.merged_at as string) ?? null, created_at: (r.created_at as string) ?? null, closed_at: (r.closed_at as string) ?? null, title: String(r.title), tasks: JSON.parse(String(r.tasks ?? '[]')) });
  }
  return out;
}

/**
 * GitHub から決まる状態（手で書いた状態の上に重ねる。手の状態は書き換えない）：
 * - 済み・中止はそのまま。
 * - closes（これで済む PR）がすべてマージ済みなら「済み」。
 * - ref の PR が1つでも開いていれば「レビュー待ち」。
 */
export function effective(it: Item, G: Map<number, GhItem>): Eff {
  if (it.s === 'done' || it.s === 'stop') return { s: it.s };
  const prs = numsOf(it.ref).map(n => G.get(n)).filter((g): g is GhItem => !!g && g.pr);
  if (it.closes?.length) {
    const cs = it.closes.map(n => G.get(n));
    if (cs.every(g => g && g.merged_at)) return { s: 'done', why: `#${it.closes.join('・#')} がマージされた` };
  }
  const open = prs.filter(g => g.state === 'open');
  if (open.length) return { s: 'review', why: `PR ${open.map(g => '#' + g.n).join('・')} が開いている${open.some(g => g.draft) ? '（下書き）' : ''}` };
  return { s: it.s };
}

/** PR を作った日・マージした日（手で書いていなければ GitHub から） */
export function prDates(it: Item, G: Map<number, GhItem>): string[] | undefined {
  if (it.pr?.length) return it.pr;
  const prs = numsOf(it.ref).map(n => G.get(n)).filter((g): g is GhItem => !!g && g.pr);
  if (!prs.length) return undefined;
  const day = (iso: string | null) => iso ? new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10) : '';
  const made = prs.map(g => day(g.created_at)).filter(Boolean).sort()[0];
  const merged = prs.every(g => g.merged_at) ? prs.map(g => day(g.merged_at)).sort().reverse()[0] : '';
  return merged ? [made, merged] : [made];
}

export async function planView(env: Env, repo: string, opts: { sync?: boolean } = {}) {
  if (opts.sync !== false) await syncGh(env, repo).catch(e => console.error(e));
  const p = await loadPlan(env, repo);
  const nums = new Set<number>();
  for (const x of p.projects) numsOf(x.issue).forEach(n => nums.add(n));
  for (const x of p.items) { numsOf(x.ref).forEach(n => nums.add(n)); numsOf(x.wait?.[1]).forEach(n => nums.add(n)); (x.closes ?? []).forEach(n => nums.add(n)); }
  const G = await ghMap(env, repo, [...nums]);
  const items = p.items.map(x => { const e = effective(x, G); return { ...x, eff: e.s, why: e.why, pr: prDates(x, G) }; });
  const sync = await env.DB.prepare('SELECT synced_at FROM gh_sync WHERE repo = ?').bind(repo).first<{ synced_at: string }>();
  return { repo, today: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), projects: p.projects, items, qa: p.qa, layers: p.layers, gh: Object.fromEntries([...G].map(([n, g]) => [n, g])), synced_at: sync?.synced_at ?? null, states: STATES, kinds: KINDS, waits: WAITS };
}

// ---- GitHub の写し ----

type GhIssue = { number: number; title: string; state: string; body: string | null; draft?: boolean; created_at: string; closed_at: string | null; updated_at: string; pull_request?: { merged_at: string | null } };

export function tasksOf(body: string | null): [boolean, string][] {
  const out: [boolean, string][] = [];
  for (const m of String(body ?? '').matchAll(/^\s*[-*] \[([ xX])\] (.+)$/gm)) { out.push([m[1] !== ' ', m[2].trim().slice(0, 240)]); if (out.length >= 40) break; }
  return out;
}

/** 前に読んでから変わった Issue・PR を読み直す（10分に1回まで。force で今すぐ） */
export async function syncGh(env: Env, repo: string, force = false) {
  const st = await env.DB.prepare('SELECT synced_at, since FROM gh_sync WHERE repo = ?').bind(repo).first<{ synced_at: string; since: string | null }>();
  if (!force && st && Date.now() - Date.parse(st.synced_at) < 10 * 60e3) return { skipped: true, n: 0 };
  const started = nowIso();
  let n = 0, newest = st?.since ?? null;
  for (let page = 1; page <= 10; page++) {
    const q = `/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=100&page=${page}${st?.since ? `&since=${encodeURIComponent(st.since)}` : ''}`;
    const list = await gh<GhIssue[]>(env, q);
    if (!list.length) break;
    const stmts = list.map(i => env.DB.prepare(
      `INSERT INTO gh_items (repo, n, pr, state, draft, merged_at, created_at, closed_at, title, tasks, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(repo, n) DO UPDATE SET pr=excluded.pr, state=excluded.state, draft=excluded.draft, merged_at=excluded.merged_at, created_at=excluded.created_at, closed_at=excluded.closed_at, title=excluded.title, tasks=excluded.tasks, updated_at=excluded.updated_at`,
    ).bind(repo, i.number, i.pull_request ? 1 : 0, i.state, i.draft ? 1 : 0, i.pull_request?.merged_at ?? null, i.created_at, i.closed_at, i.title, JSON.stringify(tasksOf(i.body)), i.updated_at));
    await env.DB.batch(stmts);
    n += list.length;
    for (const i of list) if (!newest || i.updated_at > newest) newest = i.updated_at;
    if (list.length < 100) break;
  }
  await env.DB.prepare('INSERT INTO gh_sync (repo, synced_at, since) VALUES (?,?,?) ON CONFLICT(repo) DO UPDATE SET synced_at=excluded.synced_at, since=excluded.since').bind(repo, started, newest).run();
  return { skipped: false, n };
}

// ---- 書く（すべて履歴に残す） ----

async function log(env: Env, repo: string, by: string, target: string, before: unknown, after: unknown, note?: string) {
  await env.DB.prepare('INSERT INTO plan_log (repo, at, by, target, before, after, note) VALUES (?,?,?,?,?,?,?)').bind(repo, nowIso(), by, target, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), note ?? null).run();
}

const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

function checkItem(it: Partial<Item>) {
  if (it.s && !STATES[it.s]) throw new Error(`状態「${it.s}」はありません（${Object.keys(STATES).join('・')}）`);
  if (it.kind && !KINDS[it.kind]) throw new Error(`種類「${it.kind}」はありません（${Object.keys(KINDS).join('・')}）`);
  if (it.wait && (!Array.isArray(it.wait) || !WAITS[it.wait[0]])) throw new Error(`wait は [種類, 相手]。種類は ${Object.keys(WAITS).join('・')}`);
  for (const k of ['from', 'to', 'mile', 'due'] as const) if (it[k] && !/^\d{4}-\d{2}-\d{2}$/.test(String(it[k]))) throw new Error(`${k} は YYYY-MM-DD`);
}

async function writeItem(env: Env, repo: string, it: Item, by: string) {
  const data = clean(Object.fromEntries(ITEM_FIELDS.filter(k => !['s', 'project', 'ord'].includes(k)).map(k => [k, (it as Record<string, unknown>)[k]])));
  await env.DB.prepare(
    `INSERT INTO plan_items (repo, id, project, ord, s, owner, kind, data, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(repo, id) DO UPDATE SET project=excluded.project, ord=excluded.ord, s=excluded.s, owner=excluded.owner, kind=excluded.kind, data=excluded.data, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
  ).bind(repo, it.id, it.project, it.ord ?? 0, it.s, it.owner ?? null, it.kind ?? null, JSON.stringify(data), nowIso(), by).run();
}

export async function getItem(env: Env, repo: string, id: string): Promise<Item | null> {
  const r = await env.DB.prepare('SELECT id, project, ord, s, data FROM plan_items WHERE repo = ? AND id = ?').bind(repo, id).first<{ id: string; project: string; ord: number; s: string; data: string }>();
  return r ? { ...JSON.parse(r.data), id: r.id, project: r.project, ord: r.ord, s: r.s } : null;
}

/** 項目を書き換える。メイン以外は THREAD_FIELDS だけ。null を渡した欄は消す */
export async function setItem(env: Env, repo: string, as: string, id: string, patch: Record<string, unknown>, note?: string) {
  if (!as.trim()) throw new Error('as（書くスレッドの名前）が要ります');
  const cur = await getItem(env, repo, id);
  if (!cur) throw new Error(`項目 ${id} はありません`);
  const keys = Object.keys(patch);
  const bad = keys.filter(k => !(ITEM_FIELDS as readonly string[]).includes(k));
  if (bad.length) throw new Error(`書けない欄です：${bad.join('・')}`);
  if (!isMain(as)) {
    const no = keys.filter(k => !THREAD_FIELDS.includes(k));
    if (no.length) throw new Error(`メイン以外のスレッドが書けるのは ${THREAD_FIELDS.join('・')} だけです（${no.join('・')} はメインに頼む）`);
  }
  const next = { ...cur } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
  checkItem(next as Partial<Item>);
  if (next.project !== cur.project && !(await env.DB.prepare('SELECT 1 FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, next.project).first())) throw new Error(`プロジェクト ${next.project} はありません`);
  await writeItem(env, repo, next as Item, as);
  await log(env, repo, as, 'item:' + id, cur, next, note);
  return next as Item;
}

export async function addItem(env: Env, repo: string, as: string, project: string, item: Record<string, unknown>, note?: string) {
  if (!isMain(as)) throw new Error('項目を足せるのはメインだけです');
  if (!(await env.DB.prepare('SELECT 1 FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, project).first())) throw new Error(`プロジェクト ${project} はありません`);
  if (!item.t) throw new Error('t（題）が要ります');
  const max = await env.DB.prepare('SELECT MAX(ord) AS m, COUNT(*) AS c FROM plan_items WHERE repo = ? AND project = ?').bind(repo, project).first<{ m: number | null; c: number }>();
  let id = String(item.id ?? '');
  if (!id) { let k = (max?.c ?? 0) + 1; do id = `${project}-${k++}`; while (await getItem(env, repo, id)); }
  else if (await getItem(env, repo, id)) throw new Error(`項目 ${id} はもうあります`);
  const it = { ...item, id, project, ord: Number(item.ord ?? (max?.m ?? 0) + 1), s: String(item.s ?? 'plan') } as Item;
  checkItem(it);
  await writeItem(env, repo, it, as);
  await log(env, repo, as, 'item:' + id, null, it, note);
  return it;
}

export async function setProject(env: Env, repo: string, as: string, id: string, patch: Record<string, unknown>, note?: string) {
  if (!isMain(as)) throw new Error('プロジェクトを書けるのはメインだけです');
  const r = await env.DB.prepare('SELECT ord, data FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, id).first<{ ord: number; data: string }>();
  const cur = r ? { ...JSON.parse(r.data), ord: r.ord } : null;
  const next = { ...(cur ?? { name: '', goals: [] }), ...patch } as Record<string, unknown>;
  if (!next.name) throw new Error('name（プロジェクトの名前）が要ります');
  if (!Array.isArray(next.goals) || !(next.goals as unknown[]).every(g => Array.isArray(g) && ['done', 'doing', 'todo'].includes(String((g as unknown[])[1])))) throw new Error('goals は [[文, done|doing|todo], …]');
  const ord = Number(next.ord ?? 0); delete next.ord;
  await env.DB.prepare(`INSERT INTO plan_projects (repo, id, ord, data, updated_at, updated_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT(repo, id) DO UPDATE SET ord=excluded.ord, data=excluded.data, updated_at=excluded.updated_at, updated_by=excluded.updated_by`).bind(repo, id, ord, JSON.stringify(clean(next)), nowIso(), as).run();
  await log(env, repo, as, 'project:' + id, cur, { ...next, ord }, note);
  return { id, ord, ...next };
}

export async function setMeta(env: Env, repo: string, as: string, key: string, data: unknown, note?: string) {
  if (!isMain(as)) throw new Error('品質項目・層を書けるのはメインだけです');
  if (!['qa', 'layers'].includes(key)) throw new Error('key は qa か layers');
  const cur = await env.DB.prepare('SELECT data FROM plan_meta WHERE repo = ? AND key = ?').bind(repo, key).first<{ data: string }>();
  await env.DB.prepare('INSERT INTO plan_meta (repo, key, data, updated_at) VALUES (?,?,?,?) ON CONFLICT(repo, key) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at').bind(repo, key, JSON.stringify(data), nowIso()).run();
  await log(env, repo, as, 'meta:' + key, cur ? JSON.parse(cur.data) : null, data, note);
}

/** まとめて入れ直す（最初の取り込み用）。そのリポジトリの工程を全部置き換える。前のものは履歴に残る */
export async function importPlan(env: Env, repo: string, as: string, body: { projects: (Project & { items: (Partial<Item> & { t: string })[] })[]; qa?: unknown; layers?: unknown }) {
  if (!isMain(as)) throw new Error('取り込みはメインだけです');
  if (!Array.isArray(body.projects)) throw new Error('projects が要ります');
  const before = await loadPlan(env, repo);
  const all = body.projects.flatMap(p => p.items.map(i => ({ ...i, project: p.id })));
  for (const i of all) checkItem(i);
  const ids = new Set<string>();
  for (const i of all) { if (!i.id) throw new Error(`id の無い項目があります：${i.t}`); if (ids.has(i.id)) throw new Error(`id が重なっています：${i.id}`); ids.add(i.id); }
  for (const i of all) for (const d of i.deps ?? []) if (!ids.has(d)) throw new Error(`${i.id} の deps に無い項目：${d}`);
  await env.DB.batch([env.DB.prepare('DELETE FROM plan_items WHERE repo = ?').bind(repo), env.DB.prepare('DELETE FROM plan_projects WHERE repo = ?').bind(repo)]);
  for (const [k, p] of body.projects.entries()) {
    await env.DB.prepare('INSERT INTO plan_projects (repo, id, ord, data, updated_at, updated_by) VALUES (?,?,?,?,?,?)').bind(repo, p.id, p.ord ?? k, JSON.stringify(clean({ name: p.name, issue: p.issue, goals: p.goals })), nowIso(), as).run();
    for (const [j, i] of p.items.entries()) await writeItem(env, repo, { ...i, project: p.id, ord: i.ord ?? j, s: i.s ?? 'plan' } as Item, as);
  }
  if (body.qa) await setMeta(env, repo, as, 'qa', body.qa, '取り込み');
  if (body.layers) await setMeta(env, repo, as, 'layers', body.layers, '取り込み');
  await log(env, repo, as, 'import', before, { projects: body.projects.length, items: all.length }, '取り込み（前の工程の全部を before に残す）');
  return { projects: body.projects.length, items: all.length };
}

export async function history(env: Env, repo: string, target?: string, limit = 20) {
  const q = target ? env.DB.prepare('SELECT * FROM plan_log WHERE repo = ? AND target = ? ORDER BY id DESC LIMIT ?').bind(repo, target, limit) : env.DB.prepare('SELECT * FROM plan_log WHERE repo = ? ORDER BY id DESC LIMIT ?').bind(repo, limit);
  return (await q.all<{ id: number; at: string; by: string; target: string; before: string | null; after: string | null; note: string | null }>()).results;
}
