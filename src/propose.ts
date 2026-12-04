// 起案 → 影響評価 → ロードマップ（v3-d、2026-12-03）
// 工程を変える前に、変える中身（changes）を手元で重ねて「変える前と後」を同じ決め方（derive）で比べ、差を出す。
// 渡辺さんは差を見て承認する（承認依頼の質問に change として持つ。新しい表は作らない）。反映はメインが承認のあとで。
import type { Env } from './types.ts';
import { addItem, answer, ask, removeProject, checkItem, checkGoals, NEEDS, derive, effective, ghMap, INBOX, isMain, ITEM_FIELDS, jstToday, loadPlan, log, logStmt, numsOf, setItem, setProject, PROJECT_STATES, type Item, type Project } from './plan.ts';
import { nowIso } from './util.ts';

export type Change =
  | { op: 'set'; id: string; patch: Record<string, unknown> }
  | { op: 'add'; project: string; item: Record<string, unknown> }
  | { op: 'project'; id: string; patch: Record<string, unknown> }
  | { op: 'drop_project'; id: string; why: string };

const md = (d?: string) => d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '';
const show = (v: unknown) => v == null ? '（無し）' : typeof v === 'string' ? v : JSON.stringify(v);

const MARK: Record<string, string> = { done: '✓', doing: '◐', todo: '○' };
/** 完了条件・着手条件の差は、条件ごとに一行（人が読める形。JSON を並べない） */
function goalDiff(name: string, label: string, a: [string, string, string?, string?][], b: [string, string, string?, string?][]) {
  const out: string[] = [];
  const ref = (r?: string) => r ? `（${r}）` : '';
  for (const [t, st, r, nd] of b) {
    const o = a.find(g => g[0] === t);
    if (!o) out.push(`${name}：${label}を足す「${t}」${MARK[st] ?? st}${ref(r)}`);
    else if (o[1] !== st) out.push(`${name}：${label}「${t}」${MARK[o[1]] ?? o[1]} → ${MARK[st] ?? st}${ref(r)}`);
    else if ((o[2] ?? '') !== (r ?? '')) out.push(`${name}：${label}「${t}」の済ませたもの ${o[2] || '（無し）'} → ${r || '（無し）'}`);
    const k0 = o?.[3] ?? 'impl', k1 = nd ?? 'impl';
    if (o ? k0 !== k1 : k1 !== 'impl') out.push(`${name}：${label}「${t}」の完了の種類 ${o ? NEEDS[k0] ?? k0 : '—'} → ${NEEDS[k1] ?? k1}`);
  }
  for (const [t] of a) if (!b.some(g => g[0] === t)) out.push(`${name}：${label}を外す「${t}」`);
  return out.length ? out : [`${name}：${label}は変わらない`];
}

/** 変える中身を確かめて、手元の工程に重ねる（書かない） */
function overlay(projects: Project[], items: Item[], changes: Change[]) {
  const ps = projects.map(p => ({ ...p })), its = items.map(x => ({ ...x }));
  const said: string[] = [];
  for (const c of changes) {
    if (c.op === 'set') {
      const x = its.find(y => y.id === c.id); if (!x) throw new Error(`項目 ${c.id} はありません`);
      const bad = Object.keys(c.patch ?? {}).filter(k => !(ITEM_FIELDS as readonly string[]).includes(k)); if (bad.length) throw new Error(`書けない欄です：${bad.join('・')}`);
      for (const [k, v] of Object.entries(c.patch)) { said.push(`[${x.id}] ${x.t}：${k} ${show((x as Record<string, unknown>)[k])} → ${show(v)}`); if (v === null) delete (x as Record<string, unknown>)[k]; else (x as Record<string, unknown>)[k] = v; }
      checkItem(x);
      if (!ps.some(p => p.id === x.project)) throw new Error(`プロジェクト ${x.project} はありません`);
    } else if (c.op === 'add') {
      if (!ps.some(p => p.id === c.project)) throw new Error(`プロジェクト ${c.project} はありません`);
      if (!c.item?.t) throw new Error('add の item に t（題）が要ります');
      const n = its.filter(y => y.project === c.project).length + 1;
      const id = String(c.item.id ?? `${c.project}-${n}`);
      if (its.some(y => y.id === id)) throw new Error(`項目 ${id} はもうあります`);
      const x = { ...c.item, id, project: c.project, ord: Number(c.item.ord ?? 9999), s: String(c.item.s ?? 'plan') } as Item;
      checkItem(x); its.push(x); said.push(`足す：[${id}] ${x.t}（${ps.find(p => p.id === c.project)!.name}）`);
    } else if (c.op === 'project') {
      if ('pin' in (c.patch ?? {}) || 'pin_why' in (c.patch ?? {})) throw new Error('ピンは渡辺さんが決める（提案に入れない）');
      let p = ps.find(q => q.id === c.id);
      if (!p) { p = { id: c.id, ord: ps.length, name: '', goals: [] }; ps.push(p); said.push(`プロジェクトを足す：${c.id}`); }
      for (const [k, v] of Object.entries(c.patch)) {
        const cur = (p as Record<string, unknown>)[k];
        if ((k === 'goals' || k === 'entry') && (Array.isArray(v) || v === null)) said.push(...goalDiff(p.name || c.id, k === 'goals' ? '完了条件' : '着手条件', (cur ?? []) as [string, string, string?, string?][], (v ?? []) as [string, string, string?, string?][]));
        else said.push(`プロジェクト ${p.name || c.id}：${k} ${show(cur)} → ${show(v)}`);
        if (v === null) delete (p as Record<string, unknown>)[k]; else (p as Record<string, unknown>)[k] = v;
      }
      if (!p.name) throw new Error('name（プロジェクトの名前）が要ります');
      if (Array.isArray(p.goals)) checkGoals(p.goals, '完了条件');
    } else if (c.op === 'drop_project') {
      const i = ps.findIndex(q => q.id === c.id); if (i < 0) throw new Error(`プロジェクト ${c.id} はありません`);
      if (!c.why?.trim()) throw new Error('drop_project には why（渡辺さんがいつ決めたか）が要ります');
      if (its.some(y => y.project === c.id)) throw new Error(`プロジェクト ${c.id} にはまだ項目があります（先に移す）`);
      said.push(`プロジェクトを消す：${ps[i].name}（${c.id}）`); ps.splice(i, 1);
    } else throw new Error('op は set・add・project・drop_project');
  }
  for (const x of its) for (const d of x.deps ?? []) if (!its.some(y => y.id === d)) throw new Error(`[${x.id}] の deps に無い項目 ${d}`);
  // after の輪
  const g = new Map(ps.map(p => [p.id, p.after ?? []]));
  const loop = (id: string, path: Set<string>): boolean => { if (path.has(id)) return true; path.add(id); const r = (g.get(id) ?? []).some(a => loop(a, path)); path.delete(id); return r; };
  for (const p of ps) { for (const a of p.after ?? []) if (!g.has(a)) throw new Error(`プロジェクト ${p.name || p.id} の after に無いプロジェクト ${a}（消すなら先に外す）`); if (loop(p.id, new Set())) throw new Error(`after が輪になります（${p.id}）`); }
  return { ps, its, said };
}

/** 日付のぶつかり：つながりで待っている項目が、待つ相手の終わる日より前に始まる */
function clashes(items: (Item & { eff: string })[]) {
  const open = (x: { eff: string }) => !['done', 'stop'].includes(x.eff);
  const out = new Map<string, string>();
  for (const x of items.filter(open)) for (const d of x.deps ?? []) {
    const y = items.find(z => z.id === d); if (!y || !open(y)) continue;
    const end = y.mile ?? y.to ?? y.due, start = x.from ?? x.mile;
    if (end && start && start < end) out.set(`${x.id}<${y.id}`, `[${x.id}] ${x.t} は ${md(start)} に始める予定。待っている [${y.id}] ${y.t} は ${md(end)} に終わる`);
  }
  return out;
}

export type Impact = { said: string[]; sections: [string, string[]][]; text: string };

/** 影響評価：変える前と後を同じ決め方で出して比べる */
export async function impact(env: Env, repo: string, changes: Change[]): Promise<Impact> {
  if (!Array.isArray(changes) || !changes.length) throw new Error('changes（変える中身の並び）が要ります');
  const p = await loadPlan(env, repo);
  const { ps, its, said } = overlay(p.projects, p.items, changes);
  const nums = new Set<number>();
  for (const x of its) { numsOf(x.ref).forEach(n => nums.add(n)); (x.closes ?? []).forEach(n => nums.add(n)); }
  const G = await ghMap(env, repo, [...nums]);
  const today = jstToday();
  const eff = (xs: Item[]) => xs.map(x => ({ ...x, eff: effective(x, G).s }));
  const A = derive(p.projects, eff(p.items), today), B = derive(ps, eff(its), today);
  const name = (id: string) => { const x = B.items.find(y => y.id === id) ?? A.items.find(y => y.id === id); return `[${id}] ${x?.t ?? ''}`; };
  const sections: [string, string[]][] = [];
  // 着手候補
  const ca = A.candidates.map(c => c.id), cb = B.candidates.map(c => c.id);
  const cand: string[] = [];
  for (const id of cb.filter(i => !ca.includes(i))) cand.push(`＋ 候補に入る：${name(id)}（${B.candidates.find(c => c.id === id)!.why.join('・')}）`);
  for (const id of ca.filter(i => !cb.includes(i))) cand.push(`− 候補から外れる：${name(id)}`);
  const top = (xs: string[]) => xs.slice(0, 5).join(' → ');
  if (top(ca) !== top(cb) && cb.length) cand.push(`先頭の並び：${top(ca) || '（無し）'}　⇒　${top(cb)}`);
  sections.push(['着手候補', cand]);
  // 始められなくなる・始められるようになる（進行中のものは「進行中に影響」）
  const bl: string[] = [];
  for (const y of B.items) {
    if (['done', 'stop'].includes(y.eff) || y.project === INBOX) continue;
    const x = A.items.find(z => z.id === y.id);
    const was = x?.blockers.map(b => b.why) ?? [], now = y.blockers.map(b => b.why);
    const added = now.filter(w => !was.includes(w));
    if (added.length) bl.push(`${y.eff === 'doing' || y.eff === 'review' ? '⚠ 進行中に影響' : '⛔ 始められなくなる'}：${name(y.id)}（${added.join('、')}）`);
    else if (x && was.length && !now.length) bl.push(`✓ 始められるようになる：${name(y.id)}`);
  }
  sections.push(['止まり', bl]);
  // プロジェクトの状態（ロードマップ）
  const st: string[] = [];
  for (const q of B.projects) {
    const o = A.projects.find(z => z.id === q.id);
    if (!o) st.push(`＋ プロジェクト ${q.name}（${PROJECT_STATES[q.state]}）`);
    else if (o.state !== q.state) st.push(`${q.name}：${PROJECT_STATES[o.state]} → ${PROJECT_STATES[q.state]}`);
    const ob = (o?.blockers ?? []).map(b => b.why), nb = q.blockers.map(b => b.why);
    if (!q.done && nb.some(w => !ob.includes(w))) st.push(`${q.name}：⛔ ${nb.filter(w => !ob.includes(w)).join('、')}`);
    const oa = (o?.after ?? []).join('・'), na = (q.after ?? []).join('・');
    if (oa !== na) st.push(`${q.name}：前に済ませるもの ${oa || '（無し）'} → ${na || '（無し）'}（工程の流れの系統が変わる）`);
  }
  for (const o of A.projects) if (!B.projects.some(q => q.id === o.id)) st.push(`− プロジェクトがなくなる：${o.name}（${PROJECT_STATES[o.state]}だった）`);
  sections.push(['ロードマップ（プロジェクト）', st]);
  // 日付のぶつかり
  const ka = clashes(A.items), kb = clashes(B.items);
  sections.push(['日付', [...[...kb].filter(([k]) => !ka.has(k)).map(([, v]) => `⚠ ぶつかる：${v}`), ...[...ka].filter(([k]) => !kb.has(k)).map(([, v]) => `✓ ぶつからなくなる：${v.split(' は ')[0]}`)]]);
  const text = [`変えること：`, ...said.map(l => `・${l}`), '', '影響（変える前 → 後）：', ...sections.map(([h, ls]) => `■ ${h}\n${ls.length ? ls.map(l => `  ${l}`).join('\n') : '  変わらない'}`)].join('\n');
  return { said, sections, text };
}

/** 起案：影響評価をつけて、承認依頼（kind=approve）として渡辺さんに出す。メインだけ */
export async function propose(env: Env, repo: string, as: string, t: string, changes: Change[], opts: { why?: string; item?: string } = {}) {
  if (!isMain(as)) throw new Error('工程を変える提案はメインが出す（ほかのスレッドはメインに頼む）');
  if (!t?.trim()) throw new Error('t（何を変えるかの一言）が要ります');
  const im = await impact(env, repo, changes);
  const r = await ask(env, repo, as, `[提案] ${t.trim()}`, { kind: 'approve', why: opts.why, impact: clip(im.text), item: opts.item });
  await env.DB.prepare('UPDATE plan_questions SET change = ? WHERE repo = ? AND id = ?').bind(JSON.stringify({ changes, diff: im.sections }), repo, r.id).run();
  return { id: r.id, impact: im };
}
/** 提案の状態（P2）：答え待ち／承認済み・反映待ち／反映済み／承認されなかった／再提示が必要（承認のあとに工程が動いて差が変わった）／反映に失敗。
 *  画面とコネクタが同じものを使う。差は承認したときの形（見出しと行）のまま返し、画面で計算し直さない */
export type ProposalState = { id: number; state: 'wait' | 'approved' | 'applied' | 'declined' | 'stale' | 'failed'; note?: string; diff: [string, string[]][] };
export async function proposalStates(env: Env, repo: string): Promise<ProposalState[]> {
  // 30 件の上限は済んだもの（反映済み・承認されなかった）だけに。答え待ち・承認済みで未反映（反映待ち・再提示・失敗）は全部
  const rows = (await env.DB.prepare("SELECT id, answer, answered_at, applied_at, apply_error, change FROM plan_questions WHERE repo = ? AND change IS NOT NULL AND ((applied_at IS NULL AND (answered_at IS NULL OR answer LIKE '承認%')) OR id IN (SELECT id FROM plan_questions WHERE repo = ? AND change IS NOT NULL AND (applied_at IS NOT NULL OR (answered_at IS NOT NULL AND answer NOT LIKE '承認%')) ORDER BY id DESC LIMIT 30)) ORDER BY id DESC").bind(repo, repo).all<Record<string, string | null>>()).results;
  const norm = (x: unknown) => JSON.stringify(x).replace(/（(あと \d+ 日|今日|過ぎている)）/g, '');
  const out: ProposalState[] = [];
  for (const r of rows) {
    const { changes, diff } = JSON.parse(r.change!) as { changes: Change[]; diff: [string, string[]][] };
    const id = Number(r.id);
    if (r.applied_at) { out.push({ id, state: 'applied', diff }); continue; }
    if (r.apply_error) { out.push({ id, state: 'failed', note: r.apply_error, diff }); continue; }
    if (!r.answered_at) { out.push({ id, state: 'wait', diff }); continue; }
    if (!/^承認/.test(String(r.answer))) { out.push({ id, state: 'declined', diff }); continue; }
    let stale: string | undefined;
    try { const now = await impact(env, repo, changes); if (norm(now.sections) !== norm(diff)) stale = '承認のあとに工程が動いて、影響が変わった'; }
    catch (e) { stale = `今の工程では当てはまらない：${(e as Error).message}`; }
    out.push(stale ? { id, state: 'stale', note: stale, diff } : { id, state: 'approved', diff });
  }
  return out;
}
const clip = (t: string) => { const a = Array.from(t); return a.length > 4000 ? a.slice(0, 3990).join('') + '\n…（続きは action="impact"）' : t; };

/** 反映：承認された提案だけ。承認のあとに工程が動いて影響が変わっていたら、反映せずに出し直しを求める */
export async function applyProposal(env: Env, repo: string, as: string, id: number, approved?: string) {
  if (!isMain(as)) throw new Error('反映はメインだけです');
  let q = await env.DB.prepare('SELECT * FROM plan_questions WHERE repo = ? AND id = ?').bind(repo, id).first<Record<string, string | null>>();
  if (!q || !q.change) throw new Error(`提案 Q${id} はありません`);
  // チャットで承認をもらったときは、答えの記録と反映を一度に（approved に、いつ・どう言われたか）
  if (approved?.trim() && !q.answered_at) {
    await answer(env, repo, id, `承認する（${approved.trim()}）`, '渡辺さん（メインが書いた）');
    await env.DB.prepare('UPDATE plan_questions SET seen_at = ? WHERE repo = ? AND id = ?').bind(nowIso(), repo, id).run();
    q = (await env.DB.prepare('SELECT * FROM plan_questions WHERE repo = ? AND id = ?').bind(repo, id).first<Record<string, string | null>>())!;
  }
  // 送り直し（反映したのに結果が分からず、もう一度呼んだ）：二重に書かず、反映済みとして返す
  if (q.applied_at) return { changes: (JSON.parse(q.change!) as { changes: Change[] }).changes.length, replayed: true, at: q.applied_at };
  if (!q.answered_at) throw new Error(`Q${id} はまだ承認されていません`);
  if (!/^承認/.test(String(q.answer))) throw new Error(`Q${id} の答えは「${q.answer}」。承認ではないので反映しません`);
  const { changes, diff } = JSON.parse(q.change!) as { changes: Change[]; diff: [string, string[]][] };
  // 工程の版（工程を書いた履歴の最後の番号）。影響を確かめてから書き終えるまでに、ほかが工程を書いたら反映しない
  const v0 = await planVersion(env, repo);
  const now = await impact(env, repo, changes);
  // 日が変わって「あと N 日」が動いただけなら同じとみる
  const norm = (x: unknown) => JSON.stringify(x).replace(/（(あと \d+ 日|今日|過ぎている)）/g, '');
  if (norm(now.sections) !== norm(diff)) throw new Error(`承認のあとに工程が動いて、影響が変わりました。反映していません。今の影響で出し直してください（action="propose"）\n${now.text}`);
  const note = `提案 Q${id} を反映（承認：${q.answered_by ?? '渡辺さん'}）`;
  // 反映中の印を取る（同じ提案を同時に二度反映しない）。取れなければ、反映済みか、ほかで反映中
  const start = nowIso();
  const claim = await env.DB.prepare('UPDATE plan_questions SET applying_at = ? WHERE repo = ? AND id = ? AND applied_at IS NULL AND (applying_at IS NULL OR applying_at < ?)')
    .bind(start, repo, id, new Date(Date.now() - 5 * 60e3).toISOString()).run();
  if (!claim.meta.changes) {
    const now2 = await env.DB.prepare('SELECT applied_at FROM plan_questions WHERE repo = ? AND id = ?').bind(repo, id).first<{ applied_at: string | null }>();
    if (now2?.applied_at) return { changes: changes.length, replayed: true, at: now2.applied_at };
    throw new Error(`Q${id} はほかで反映中です。少し待ってから結果を確かめてください（action="questions"）`);
  }
  // 全件そろって書くか、何も書かないか：書く前の工程を控え、途中で失敗したら、この反映で書いた分を元に戻す
  const snap = await planSnapshot(env, repo);
  let done = 0, raced = false;
  try {
    for (const c of changes) {
      if (c.op === 'set') await setItem(env, repo, as, c.id, c.patch, note);
      else if (c.op === 'add') await addItem(env, repo, as, c.project, c.item, note);
      else if (c.op === 'drop_project') await removeProject(env, repo, as, c.id, `${c.why}（${note}）`);
      else await setProject(env, repo, as, c.id, c.patch, note);
      done++;
    }
    const moved = await foreignWrites(env, repo, v0, note);
    if (moved.length) { raced = true; throw new Error(`反映のあいだに、ほかが工程を書いた（${moved.slice(0, 3).join('・')}${moved.length > 3 ? ` ほか ${moved.length - 3} 件` : ''}）。承認したときの影響と変わるかもしれないので反映しない。今の工程で出し直してください`); }
  } catch (e) {
    const undone = await restorePlan(env, repo, snap, v0, note);
    const why = raced ? `${(e as Error).message}。書いた ${done} 件は元に戻した（${undone} 行。ほかが書いた行には触れていない）` : `${changes.length} 件のうち ${done + 1} 件目で止まった：${(e as Error).message}。書いた ${done} 件は元に戻した（${undone} 行）。工程は反映の前のまま`;
    await env.DB.batch([
      env.DB.prepare('UPDATE plan_questions SET apply_error = ?, applying_at = NULL WHERE repo = ? AND id = ?').bind(why.slice(0, 2000), repo, id),
      logStmt(env, repo, as, 'question:' + id, null, { applied: false, undone }, `反映をやめて元に戻した：${(e as Error).message}`.slice(0, 500)),
    ]);
    throw new Error(`反映に失敗：${why}`);
  }
  await env.DB.batch([
    env.DB.prepare('UPDATE plan_questions SET applied_at = ?, apply_error = NULL, applying_at = NULL WHERE repo = ? AND id = ?').bind(nowIso(), repo, id),
    logStmt(env, repo, as, 'question:' + id, null, { applied: true }, note),
  ]);
  return { changes: changes.length, replayed: false };
}

/** 工程（項目・プロジェクト）を書いた履歴の最後の番号＝工程の版 */
async function planVersion(env: Env, repo: string) {
  const r = await env.DB.prepare("SELECT MAX(id) AS v FROM plan_log WHERE repo = ? AND (target LIKE 'item:%' OR target LIKE 'project:%')").bind(repo).first<{ v: number | null }>();
  return r?.v ?? 0;
}
/** 版 v0 のあとに、この反映（note）以外が工程を書いた履歴（誰が・何を） */
async function foreignWrites(env: Env, repo: string, v0: number, note: string) {
  const rs = (await env.DB.prepare("SELECT by, target FROM plan_log WHERE repo = ? AND id > ? AND (target LIKE 'item:%' OR target LIKE 'project:%') AND (note IS NULL OR instr(note, ?) = 0) ORDER BY id").bind(repo, v0, note).all<{ by: string; target: string }>()).results;
  return rs.map(r => `${r.by} が ${r.target.replace(/^(item|project):/, '')}`);
}

type Row = Record<string, unknown>;
/** 工程（プロジェクトと項目）の行をそのまま控える */
async function planSnapshot(env: Env, repo: string) {
  const items = (await env.DB.prepare('SELECT * FROM plan_items WHERE repo = ?').bind(repo).all<Row>()).results;
  const projects = (await env.DB.prepare('SELECT * FROM plan_projects WHERE repo = ?').bind(repo).all<Row>()).results;
  return { items: new Map(items.map(r => [String(r.id), r])), projects: new Map(projects.map(r => [String(r.id), r])) };
}
/** この反映で書いた行だけを、控えた状態に戻す（一括）。どの行がこの反映のものかは履歴で決める：
 *  版 v0 のあと、その行を最後に書いたのがこの反映（note）なら戻す。ほかが書いた行・あとからほかが書き重ねた行には触れない */
async function restorePlan(env: Env, repo: string, snap: Awaited<ReturnType<typeof planSnapshot>>, v0: number, note: string) {
  const now = await planSnapshot(env, repo);
  const last = new Map<string, boolean>();
  for (const r of (await env.DB.prepare("SELECT target, note FROM plan_log WHERE repo = ? AND id > ? AND (target LIKE 'item:%' OR target LIKE 'project:%') ORDER BY id").bind(repo, v0).all<{ target: string; note: string | null }>()).results)
    last.set(r.target, !!r.note?.includes(note));
  const stmts: D1PreparedStatement[] = [];
  const upsert = (table: string, r: Row) => { const ks = Object.keys(r); return env.DB.prepare(`INSERT INTO ${table} (${ks.join(', ')}) VALUES (${ks.map(() => '?').join(',')}) ON CONFLICT(repo, id) DO UPDATE SET ${ks.filter(k => k !== 'repo' && k !== 'id').map(k => `${k}=excluded.${k}`).join(', ')}`).bind(...ks.map(k => r[k] as never)); };
  for (const [table, pre, before, after] of [['plan_items', 'item:', snap.items, now.items], ['plan_projects', 'project:', snap.projects, now.projects]] as const) {
    const ours = (id: string) => last.get(pre + id) === true;
    for (const [id, r] of after) {
      const was = before.get(id);
      if (!was) { if (ours(id)) stmts.push(env.DB.prepare(`DELETE FROM ${table} WHERE repo = ? AND id = ?`).bind(repo, id)); }
      else if (JSON.stringify(was) !== JSON.stringify(r) && ours(id)) stmts.push(upsert(table, was));
    }
    for (const [id, r] of before) if (!after.has(id) && ours(id)) stmts.push(upsert(table, r));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}
