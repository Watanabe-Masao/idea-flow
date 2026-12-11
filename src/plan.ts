// 工程表（2026-12-01 渡辺さん：idea-flow を工程表に置き換える）。
// 工程（プロジェクト → 目標・項目）を D1 に持ち、GitHub の Issue・PR の状態を写して「レビュー待ち」「済み」を自動で決める。
// 書くのは Claude（コネクタ）。メインのスレッドはすべて、ほかのスレッドは自分の状態とメモだけ。書き換えはすべて履歴に残す。
import type { Env } from './types.ts';
import { gh } from './gh.ts';
import { nowIso } from './util.ts';

export const DEFAULT_REPO = 'Watanabe-Masao/weather-note-cf';
export const MAIN_NAMES = ['メイン', 'main'];
export const isMain = (as: string) => MAIN_NAMES.includes(as.trim());

/** 状態。review（レビュー待ち）は PR が開いているときに自動で付く（手でも付けられる）。
 *  impl（実装済み）は、済みに検証・受入・目的達成が要る項目（need）の closes の PR がマージされたときに自動で付く（rel-3、12/4 Q141 の A） */
export const STATES: Record<string, string> = { done: '済み', impl: '実装済み', doing: '進行中', review: 'レビュー待ち', plan: '予定', wait: '待ち', judge: '判断待ち', hold: '中断', date: '決まった日', stop: '中止' };
/** 差し込み（まだどのプロジェクトにも入れていないもの）を入れるプロジェクト */
export const INBOX = 'inbox';

/** 書く文の上限（文字数＝コードポイント）。上限を超えたら切らずに断る（「上限内は全文、超えたら送らない」）。画面も同じ表で送る前に確かめる */
export const LIMITS = { comment: 20000, answer: 20000, inbox: 20000, question: 4000, memo: 4000, note: 4000 } as const;
export const textLen = (t: string) => Array.from(t).length;
export class TooLong extends Error { constructor(label: string, n: number, max: number) { super(`${label}が長すぎます（${n.toLocaleString('ja-JP')}字・上限 ${max.toLocaleString('ja-JP')}字）。送っていません。分けて送ってください`); } }
/** 上限を確かめる（切らない）。超えたら TooLong */
export function fit(t: string, kind: keyof typeof LIMITS, label: string): string { const n = textLen(t); if (n > LIMITS[kind]) throw new TooLong(label, n, LIMITS[kind]); return t; }
/** 種類（GitHub の Issue の型の考え方） */
export const KINDS: Record<string, string> = { feat: '機能', fix: '不具合', research: '調査', ops: '保守・運用', check: '確認', doc: '文書', event: '日付' };
/** 待っている相手の種類 */
export const WAITS: Record<string, string> = { human: '人の判断', device: '実機での確認', data: 'データ（貼り付け・たまるのを待つ）', date: '決まった日', work: 'ほかの作業' };

/** 完了の種類（rel-3）：済みに何が要るか。impl＝実装（closes の PR のマージで済み）／verify＝検証（動かして確かめた証拠）／
 *  accept＝受入（渡辺さんが受け入れた証拠）／goal＝目的達成（目的が果たせた証拠）。PR のマージで言えるのは実装までで、ほかは証拠を書いて済みにする */
export const NEEDS: Record<string, string> = { impl: '実装', verify: '検証', accept: '受入', goal: '目的達成' };
/** 証拠が PR の番号だけか（受入・目的達成は、PR のマージだけでは済みにしない） */
export const prOnly = (t: string | undefined) => !String(t ?? '').replace(/#\d{1,5}/g, '').replace(/[\s・、,，.。()（）]/g, '').length;
/** 済みにしてよいか：need と証拠から。だめなら理由（よければ null） */
export function proofProblem(need: string | undefined, proof: string | undefined, what: string): string | null {
  if (!need || need === 'impl') return null;
  if (!String(proof ?? '').trim()) return `${what}は済みに${NEEDS[need]}の証拠が要ります（何で確かめたか・誰が・いつ）`;
  if ((need === 'accept' || need === 'goal') && prOnly(proof)) return `${what}は${NEEDS[need]}が要るので、PR のマージだけでは済みにできません（${NEEDS[need]}の証拠を書く）`;
  return null;
}

/** 条件：[文, 状態, 済ませた PR・証拠（任意。"#103・#107" の形。何で済んだかをたどるため）, 完了の種類（任意。NEEDS。無ければ実装）] */
export type Goal = [string, 'done' | 'doing' | 'todo', string?, string?];
export type Project = { id: string; ord: number; name: string; issue?: string; goals: Goal[];
  /** このプロジェクトの前に済ませるプロジェクト（工程の流れで同じ系統にまとめる）。項目どうしのつながり（deps）がプロジェクトをまたぐときも同じ系統になる */
  after?: string[];
  /** 着手条件（完了条件 goals と同じ形。done＝満たした）。満たすまで、このプロジェクトの項目は「進行中」にできない */
  entry?: Goal[];
  /** ピン（渡辺さんが決める）：main＝主要（着手候補で、これと、これの前に済ませるものを先に）／stop＝今は意図的に止める（着手させない）。pin_why は理由 */
  pin?: 'main' | 'stop'; pin_why?: string };
export type Prem = { t: string; moved?: boolean; asked?: boolean; note?: string };
export type Item = {
  id: string; project: string; ord: number; t: string; s: string;
  kind?: string; owner?: string; from?: string; to?: string; mile?: string; pr?: string[]; ref?: string;
  wait?: [string, string]; deps?: string[]; prem?: Prem[]; fin?: string; qa?: [string, string][];
  ball?: string; ask?: string; due?: string; later?: boolean; note?: string; closes?: number[];
  /** 済みに要るもの（NEEDS。無ければ実装＝closes のマージで済み） */
  need?: string;
  /** 済みにした証拠（検証・受入・目的達成のとき必須） */
  proof?: string;
  /** 差し込みの全文（題に収まらない長い話。題は1行目を短くしたもの） */
  body?: string;
  /** 優先度（人かメインが評価したもの）。無ければ「未評価」で、推測で埋めない */
  prio?: 'high' | 'mid' | 'low';
  /** 中断：何のために止めたか（差し込みの項目の id）と、いつ */
  paused?: { for?: string; at: string; why?: string };
  updated_at?: string;
};
export type GhItem = { n: number; pr: boolean; state: string; draft: boolean; merged_at: string | null; created_at: string | null; closed_at: string | null; title: string; tasks: [boolean, string][] };
export type Eff = { s: string; why?: string; pr?: string[] };

export const ITEM_FIELDS = ['t', 's', 'kind', 'owner', 'from', 'to', 'mile', 'pr', 'ref', 'wait', 'deps', 'prem', 'fin', 'qa', 'ball', 'ask', 'due', 'later', 'note', 'body', 'closes', 'paused', 'project', 'ord', 'prio', 'need', 'proof'] as const;
/** ほかのスレッドが書いてよい欄（自分の状態・待っている相手・メモ・渡辺さんへのお願い） */
export const THREAD_FIELDS = ['s', 'note', 'wait', 'ask', 'proof'];

/** 番号の並びにそろえる：938・"#938"・"938,939"・["#938", 939] のどれでも。番号でないものがあれば strict なら断り、そうでなければ捨てる */
export function toNums(v: unknown, strict: boolean, label: string): number[] {
  if (v == null || v === '') return [];
  const xs = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,、・]+/).filter(Boolean) : [v];
  const out: number[] = [];
  for (const x of xs) {
    const n = typeof x === 'number' ? x : Number(String(x).trim().replace(/^#/, ''));
    if (Number.isInteger(n) && n > 0) out.push(n);
    else if (strict) throw new Error(`${label} は PR・issue の番号の並び（例 [938] や ["#938"]）。「${String(x)}」は番号ではありません`);
  }
  return [...new Set(out)];
}
/** 項目の番号の欄の形をそろえる（12/11：closes に並びでない値が入り、工程全体が読めなくなった）。
 *  closes は番号の並び、ref は "#897・#898" の文（並び・数で書かれても番号を拾えるように）。読むときは壊れた分を捨て、書くときは断る */
export function shapeItem<T extends { closes?: unknown; ref?: unknown }>(it: T, strict: boolean): T {
  const o = it as Record<string, unknown>;
  if (o.closes != null) { const c = toNums(o.closes, strict, 'closes'); if (c.length) o.closes = c; else delete o.closes; }
  // ref が番号だけ（"938"・"869,870"・[897, 898]・938）なら "#…" の文に。言葉の入った文（"#900 の続き"）はそのまま
  if (o.ref != null && (typeof o.ref !== 'string' || /^[\s#\d,、・]+$/.test(o.ref) && /\d/.test(o.ref) && !/#\d/.test(o.ref))) { const r = toNums(o.ref, strict, 'ref'); if (r.length) o.ref = r.map(n => '#' + n).join('・'); else delete o.ref; }
  return it;
}
export const numsOf = (t: string | undefined) => [...new Set([...String(t ?? '').matchAll(/(?<![\w/])#(\d{1,5})\b/g)].map(m => Number(m[1])))];

// ---- 読む ----

export async function loadPlan(env: Env, repo: string) {
  const ps = (await env.DB.prepare('SELECT id, ord, data FROM plan_projects WHERE repo = ? ORDER BY ord, id').bind(repo).all<{ id: string; ord: number; data: string }>()).results;
  const is = (await env.DB.prepare('SELECT id, project, ord, s, data, updated_at FROM plan_items WHERE repo = ? ORDER BY ord, id').bind(repo).all<{ id: string; project: string; ord: number; s: string; data: string; updated_at: string }>()).results;
  const meta = (await env.DB.prepare('SELECT key, data FROM plan_meta WHERE repo = ?').bind(repo).all<{ key: string; data: string }>()).results;
  const projects: Project[] = ps.map(p => ({ ...JSON.parse(p.data), id: p.id, ord: p.ord }));
  const items: Item[] = is.map(i => shapeItem({ ...JSON.parse(i.data), id: i.id, project: i.project, ord: i.ord, s: i.s, updated_at: i.updated_at }, false));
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
 * - closes（これで済む PR）がすべてマージ済みなら「済み」。ただし済みに検証・受入・目的達成が要る（need）なら「実装済み」で止める（rel-3）。
 * - ref の PR が1つでも開いていれば「レビュー待ち」。
 */
export function effective(it: Item, G: Map<number, GhItem>): Eff {
  if (it.s === 'done' || it.s === 'stop') return { s: it.s };
  const prs = numsOf(it.ref).map(n => G.get(n)).filter((g): g is GhItem => !!g && g.pr);
  if (it.closes?.length) {
    const cs = it.closes.map(n => G.get(n));
    if (cs.every(g => g && g.merged_at)) {
      if (it.need && it.need !== 'impl') return it.s === 'impl' ? { s: 'impl' } : { s: 'impl', why: `#${it.closes.join('・#')} がマージされた（実装済み。済みには${NEEDS[it.need]}の証拠が要る）` };
      return { s: 'done', why: `#${it.closes.join('・#')} がマージされた` };
    }
  }
  // 下書きの PR は数えない（調査の PR のように、ずっと下書きで開いているものがある。12/1）
  const open = prs.filter(g => g.state === 'open' && !g.draft);
  if (open.length && it.s !== 'hold') return { s: 'review', why: `PR ${open.map(g => '#' + g.n).join('・')} が開いている` };
  return { s: it.s };
}

/** 関係する PR が、項目を最後に書いたあとにマージされたのに、項目がまだ済んでいない（状態を見直す候補） */
export function mergedSince(it: Item, G: Map<number, GhItem>): number[] {
  if (!it.updated_at) return [];
  return numsOf(it.ref).map(n => G.get(n)).filter((g): g is GhItem => !!g && g.pr && !!g.merged_at && g.merged_at > it.updated_at!).map(g => g.n);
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

/** プロジェクトが済んだか：完了条件がすべて done。完了条件が無ければ、項目がすべて済み・中止（1件以上） */
export function projectDone(p: Project, items: { project: string; eff: string }[]): boolean {
  if (p.goals?.length) return p.goals.every(g => g[1] === 'done');
  const its = items.filter(x => x.project === p.id);
  return its.length > 0 && its.every(x => ['done', 'stop'].includes(x.eff));
}

/** 着手を止めているもの（なぜ始められないか）。画面も AI も同じ結果を使う。空なら着手できる */
export type Blocker = { kind: 'stop' | 'entry' | 'after' | 'dep' | 'dep_stop'; ref: string; t: string };
export function projectBlockers(p: Project, projects: Project[], items: { id: string; project: string; t: string; eff: string }[]): Blocker[] {
  const out: Blocker[] = p.pin === 'stop' ? [{ kind: 'stop', ref: p.id, t: p.pin_why || '理由は書いていない' }] : [];
  out.push(...(p.entry ?? []).filter(g => g[1] !== 'done').map(g => ({ kind: 'entry' as const, ref: p.id, t: g[0] })));
  for (const a of p.after ?? []) { const q = projects.find(x => x.id === a); if (q && !projectDone(q, items)) out.push({ kind: 'after', ref: q.id, t: q.name }); }
  return out;
}
export function itemBlockers(it: { project: string; deps?: string[] }, projects: Project[], items: { id: string; project: string; t: string; eff: string }[]): Blocker[] {
  const p = projects.find(x => x.id === it.project);
  const out = p ? projectBlockers(p, projects, items) : [];
  // 前工程が中止なら、止めたまま「判断が要る」とする（渡辺さん 12/3：中止を見落として進まないため）
  for (const d of it.deps ?? []) { const y = items.find(x => x.id === d); if (y && y.eff !== 'done') out.push({ kind: y.eff === 'stop' ? 'dep_stop' : 'dep', ref: y.id, t: y.t }); }
  return out;
}
export const blockerText = (b: Blocker) => b.kind === 'dep_stop' ? `前工程 [${b.ref}]「${b.t}」が中止された（判断が要る）` : b.kind === 'stop' ? `いまは止めている（${b.t}）` : b.kind === 'entry' ? `着手条件「${b.t}」` : b.kind === 'after' ? `先のプロジェクト ${b.ref}「${b.t}」が済んでいない` : `つながりの項目 [${b.ref}]「${b.t}」が済んでいない`;

/** 次に誰が動くか（ひとつの決め方。画面の対応一覧・止まり と コネクタの mine・today が同じものを使う）。
 *  who：me＝渡辺さん／ai＝スレッド（メインほか）／date＝日付が来る／data＝データがたまる・届く。s は GitHub を重ねた状態（eff） */
export type Actor = { who: 'me' | 'ai' | 'date' | 'data'; label: string; how: string };
const mdj = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
export function actorOf(x: { s: string; wait?: [string, string]; ball?: string; mile?: string; owner?: string; need?: string }): Actor {
  const w = x.wait ?? [] as unknown as [string, string];
  if (x.s === 'judge' || w[0] === 'human') return { who: 'me', label: '渡辺さん', how: '決める' };
  // 実装済み：受入・目的達成は渡辺さんが確かめる。検証（と種類なし）は担当が確かめて証拠を書く
  if (x.s === 'impl') return x.need === 'accept' ? { who: 'me', label: '渡辺さん', how: '受け入れるか確かめる' }
    : x.need === 'goal' ? { who: 'me', label: '渡辺さん', how: '目的が果たせたか確かめる' }
    : { who: 'ai', label: x.owner || 'メイン', how: '検証して証拠を書く' };
  if (w[0] === 'device') return { who: 'me', label: '渡辺さん', how: '実機で確かめる' };
  if (x.ball && !['done', 'stop'].includes(x.s)) return { who: 'me', label: '渡辺さん', how: x.ball === 'date' ? '日付が来たら動く' : x.ball === 'after' ? 'ほかの作業のあとで動く' : '動く' };
  if (w[0] === 'data') return { who: 'data', label: w[1] || 'データ', how: 'データがたまる・届く' };
  if (w[0] === 'date') return { who: 'date', label: x.mile ? mdj(x.mile) : w[1] || '日付', how: '日付が来る' };
  if (x.s === 'hold') return { who: 'ai', label: 'メイン', how: '差し込みが済んだら戻す' };
  if (w[0] === 'work') return { who: 'ai', label: w[1] || 'ほかの作業', how: '作業が済む' };
  return { who: 'ai', label: x.owner || 'メイン', how: '進める' };
}

/** プロジェクトの状態（工程の流れ）。完了条件と項目（eff）から出す。条件 0 件は none（済みにしない） */
export const PROJECT_STATES = { done: '済み', doing: '進行中', judge: '判断待ち', stop: '停止中', todo: '未着手', none: '条件未設定' } as const;
export function projectState(p: Project, items: { project: string; eff: string }[]): keyof typeof PROJECT_STATES {
  const its = items.filter(x => x.project === p.id && x.eff !== 'stop');
  if (!p.goals?.length) return 'none';
  if (p.goals.every(g => g[1] === 'done')) return 'done';
  if (p.pin === 'stop') return 'stop';
  if (its.some(x => x.eff === 'judge')) return 'judge';
  const live = its.some(x => ['doing', 'review', 'impl'].includes(x.eff)) || p.goals.some(g => g[1] === 'doing');
  if (!live && its.some(x => x.eff === 'hold')) return 'stop';
  if (live || its.some(x => ['wait', 'date'].includes(x.eff))) return 'doing';
  return 'todo';
}

export const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

/** 工程（プロジェクトと、GitHub を重ねた状態 eff つきの項目）から、決め方で出すもの（止めているもの・次に動く人・プロジェクトの状態・着手候補）をまとめて出す。
 *  画面・コネクタ・影響評価（変える前と後）が同じものを使う */
export function derive<T extends Item & { eff: string }>(ps: Project[], its: T[], today: string) {
  const actors = new Map(its.map(x => [x.id, actorOf({ ...x, s: x.eff })]));
  // 理由ごとに、外すのは誰か（next）も添える。画面の止まり・工程詳細と AI が同じものを使う
  const nextOf = (b: Blocker): Actor => b.kind === 'dep_stop' ? { who: 'me', label: '渡辺さん', how: '中止された前工程の代わりを決める（つながりを外す・別の工程にする）' }
    : b.kind === 'stop' ? { who: 'me', label: '渡辺さん', how: '止めるのをやめるか決める' }
    : b.kind === 'dep' ? actors.get(b.ref) ?? { who: 'ai', label: 'メイン', how: '進める' }
    : b.kind === 'entry' ? { who: 'ai', label: 'メイン', how: '着手条件を満たし、満たしたら書く' }
    : { who: 'ai', label: 'メイン', how: `先のプロジェクトを済ませる` };
  const withWhy = (bs: Blocker[]) => bs.map(b => ({ ...b, why: blockerText(b), next: nextOf(b) }));
  const projects = ps.map(x => ({ ...x, blockers: withWhy(projectBlockers(x, ps, its)), done: projectDone(x, its), state: projectState(x, its) }));
  // 始める日が来た予定が、渡辺さんにしか外せない理由（中止された前工程・止めるピン）で止まっていれば、次に動くのは渡辺さん（ホーム・mine・today が拾う）
  const items = its.map(x => {
    const blockers = withWhy(itemBlockers(x, ps, its));
    const due = x.eff === 'plan' && x.project !== INBOX && ((x.from && x.from <= today) || (x.mile && x.mile <= today));
    const mine = due ? blockers.find(b => b.next.who === 'me') : undefined;
    return { ...x, blockers, actor: mine ? { who: 'me' as const, label: '渡辺さん', how: mine.next.how } : actors.get(x.id)! };
  });
  return { projects, items, candidates: candidates(ps, items, today) };
}

/** 承認依頼（kind=approve）の答えを GitHub から決める：prs（マージを承認する PR）がすべてマージされたら「承認済み」、どれかがマージされずに閉じたら「承認されずに閉じた」。
 *  文（q）に出てくる #番号は拾わない（参照の PR のマージで、マージ以外の承認が閉じたため。12/5 weather-note-cf Q158）。prs の無い承認依頼は人が答える。
 *  マージは人の OK のあとにしかしない決まりなので、マージされた事実を承認の記録にする（チャットで OK をもらっても、書き戻しは要らない） */
/** 保存した prs（JSON の配列）を番号の並びに */
const prsOf = (t: string | null | undefined): number[] => { try { const v = JSON.parse(String(t ?? '[]')); return Array.isArray(v) ? v.map(Number).filter(n => Number.isInteger(n) && n > 0) : []; } catch { return []; } };
/** マージを承認する PR の番号をそろえる（"#798"・798 のどちらでも。重複は除く）。形が違えば断る */
export function normPrs(v: unknown): number[] {
  if (v == null) return [];
  const xs = Array.isArray(v) ? v : [v];
  const ns = xs.map(x => typeof x === 'number' ? x : Number(String(x).trim().replace(/^#/, '')));
  if (ns.some(n => !Number.isInteger(n) || n <= 0)) throw new Error('prs は PR の番号の並び（例 [798] や ["#798"]）');
  return [...new Set(ns)];
}

export async function settleApprovals(env: Env, repo: string) {
  const qs = (await env.DB.prepare("SELECT id, prs FROM plan_questions WHERE repo = ? AND kind = 'approve' AND answered_at IS NULL AND change IS NULL AND prs IS NOT NULL").bind(repo).all<{ id: number; prs: string }>()).results;
  const ns = qs.map(q => ({ id: q.id, n: prsOf(q.prs) })).filter(x => x.n.length);
  if (!ns.length) return;
  const G = await ghMap(env, repo, [...new Set(ns.flatMap(x => x.n))]);
  const at = nowIso();
  for (const { id, n } of ns) {
    const prs = n.map(k => G.get(k)).filter((g): g is GhItem => !!g && g.pr);
    if (!prs.length || prs.length !== n.length) continue; // PR でない番号や、まだ写していない番号があれば決めない
    const shut = prs.filter(g => g.state === 'closed' && !g.merged_at);
    const text = prs.every(g => g.merged_at) ? `承認済み（${prs.map(g => '#' + g.n).join('・')} のマージで確認）` : shut.length && prs.every(g => g.state === 'closed') ? `承認されずに閉じた（${shut.map(g => '#' + g.n).join('・')} はマージされずに閉じた）` : null;
    if (!text) continue;
    await env.DB.prepare('UPDATE plan_questions SET answer = ?, answered_at = ?, answered_by = ?, seen_at = ? WHERE repo = ? AND id = ? AND answered_at IS NULL').bind(text, at, 'GitHub（自動）', at, repo, id).run();
    await log(env, repo, 'GitHub（自動）', 'question:' + id, null, { answer: text }, '承認依頼を PR の状態で閉じた');
  }
}

export async function planView(env: Env, repo: string, opts: { sync?: boolean } = {}) {
  if (opts.sync !== false) await syncGh(env, repo).catch(e => console.error(e));
  const p = await loadPlan(env, repo);
  const nums = new Set<number>();
  for (const x of p.projects) numsOf(x.issue).forEach(n => nums.add(n));
  for (const x of p.items) { numsOf(x.ref).forEach(n => nums.add(n)); numsOf(x.wait?.[1]).forEach(n => nums.add(n)); (x.closes ?? []).forEach(n => nums.add(n)); }
  const G = await ghMap(env, repo, [...nums]);
  const qaAuto = await Promise.all(p.items.map(x => autoQa(env, repo, x, p.qa, G)));
  const items = p.items.map((x, i) => { const e = effective(x, G); const qa = (x.qa ?? []).map(([id, r]) => [id, qaAuto[i][id]?.r ?? r] as [string, string]); return { ...x, qa: x.qa ? qa : undefined, qaWhy: qaAuto[i], eff: e.s, why: e.why, pr: prDates(x, G), merged: ['done', 'stop', 'impl'].includes(e.s) ? [] : mergedSince(x, G) }; });
  const today = jstToday();
  const d = derive(p.projects, items, today);
  const projects = d.projects;
  await settleApprovals(env, repo);
  const questions = await listQuestions(env, repo);
  const comments = await listComments(env, repo);
  // 依頼の状態（wait／check／done と、どの返事がどの依頼へか）。画面はこれをそのまま使う
  const requests = requestStates(comments).map(r => ({ id: r.c.id, st: r.st, replies: r.replies }));
  const threads = await listThreads(env, repo);
  const sync = await env.DB.prepare('SELECT synced_at FROM gh_sync WHERE repo = ?').bind(repo).first<{ synced_at: string }>();
  return { repo, today, projects, candidates: d.candidates, items: d.items, questions, comments, requests, threads, limits: LIMITS, qa: p.qa, layers: p.layers, gh: Object.fromEntries([...G].map(([n, g]) => [n, g])), synced_at: sync?.synced_at ?? null, states: STATES, kinds: KINDS, waits: WAITS };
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
  // 前回見た一番新しい更新から 30 分さかのぼって読み直す（GitHub の一覧は更新の反映が遅れることがあり、
  // ちょうど境目の PR を取りこぼした：12/3、マージした #116 が写らず、承認依頼が閉じなかった）
  const since = st?.since ? new Date(Date.parse(st.since) - 30 * 60e3).toISOString() : null;
  for (let page = 1; page <= 10; page++) {
    const q = `/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=100&page=${page}${since ? `&since=${encodeURIComponent(since)}` : ''}`;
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

export const logStmt = (env: Env, repo: string, by: string, target: string, before: unknown, after: unknown, note?: string) =>
  env.DB.prepare('INSERT INTO plan_log (repo, at, by, target, before, after, note, actor) VALUES (?,?,?,?,?,?,?,?)').bind(repo, nowIso(), by, target, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), note ?? null, env.AUTH?.label ?? null);
export async function log(env: Env, repo: string, by: string, target: string, before: unknown, after: unknown, note?: string) {
  await logStmt(env, repo, by, target, before, after, note).run();
}

const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

export function checkItem(it: Partial<Item>) {
  shapeItem(it, true);
  if (it.s && !STATES[it.s]) throw new Error(`状態「${it.s}」はありません（${Object.keys(STATES).join('・')}）`);
  if (it.kind && !KINDS[it.kind]) throw new Error(`種類「${it.kind}」はありません（${Object.keys(KINDS).join('・')}）`);
  if (it.wait && (!Array.isArray(it.wait) || !WAITS[it.wait[0]])) throw new Error(`wait は [種類, 相手]。種類は ${Object.keys(WAITS).join('・')}`);
  for (const k of ['from', 'to', 'mile', 'due'] as const) if (it[k] && !/^\d{4}-\d{2}-\d{2}$/.test(String(it[k]))) throw new Error(`${k} は YYYY-MM-DD`);
  if (it.prio && !PRIOS[it.prio]) throw new Error(`prio は ${Object.keys(PRIOS).join('・')}（評価していなければ書かない）`);
  if (it.need && !NEEDS[it.need]) throw new Error(`need（済みに要るもの）は ${Object.keys(NEEDS).join('・')}`);
  if (it.s === 'done') { const why = proofProblem(it.need, it.proof, `[${it.id ?? ''}]`); if (why) throw new Error(why + '。proof に書いてから済みにする'); }
}
export const PRIOS: Record<string, string> = { high: '高', mid: '中', low: '低' };

/** 着手候補（v3-c）：始められる（止めているものが無い）予定の項目を、根拠つきで並べる。点数は作らず、根拠の文を出す。
 *  並び（渡辺さん 12/2）：① 割り込み＝期限を過ぎたもの・動かせない「決まった日」が 3 日以内 → ② 優先度（高・中・未評価・低）
 *  → ③ 同じ優先度の中は、自分で決めた期限の近い順 → 済むと動く項目の数 → 計画の順。
 *  主要のピンがあれば、① と ② の間に「主要を進める・主要の前に済ませる」を入れる（12/2）。止めるピンのプロジェクトは候補に出ない */
export type Candidate = { id: string; prio: string; why: string[]; unlocks: number; urgent: boolean };
export function candidates(projects: Project[], items: { id: string; project: string; ord: number; t: string; eff: string; deps?: string[]; prio?: string; mile?: string; due?: string; blockers: unknown[] }[], today: string): Candidate[] {
  const open = (x: { eff: string }) => !['done', 'stop'].includes(x.eff);
  const down = (id: string, seen = new Set<string>()): Set<string> => { for (const y of items) if (open(y) && (y.deps ?? []).includes(id) && !seen.has(y.id)) { seen.add(y.id); down(y.id, seen); } return seen; };
  const lim3 = new Date(Date.parse(today) + 3 * 864e5).toISOString().slice(0, 10);
  const days = (d: string) => Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
  const left = (d: string) => d < today ? '（過ぎている）' : d === today ? '（今日）' : `（あと ${days(d)} 日）`;
  const pord = new Map(projects.map(p => [p.id, p.ord]));
  const rank = { high: 0, mid: 1, '': 2, low: 3 } as Record<string, number>;
  // 主要（ピン）：主要のプロジェクトと、その前に済ませるもの（after をたどる・主要の項目がつながりで待つ項目をたどる）
  const main = projects.find(p => p.pin === 'main');
  const before = new Set<string>(), mainNeeds = new Set<string>();
  if (main) {
    const walk = (id: string) => { for (const a of projects.find(p => p.id === id)?.after ?? []) if (!before.has(a)) { before.add(a); walk(a); } };
    walk(main.id);
    const up = (id: string) => { for (const d of items.find(y => y.id === id)?.deps ?? []) if (!mainNeeds.has(d)) { mainNeeds.add(d); up(d); } };
    items.filter(x => x.project === main.id && open(x)).forEach(x => up(x.id));
  }
  const out = items.filter(x => x.eff === 'plan' && x.project !== INBOX && !x.blockers.length).map(x => {
    const unlocks = down(x.id).size;
    const forMain = !main ? '' : x.project === main.id ? '主要を進める' : before.has(x.project) || mainNeeds.has(x.id) ? '主要の前に済ませる' : '';
    const over = [x.due, x.mile].filter((d): d is string => !!d && d < today).sort()[0];
    const fixed = x.mile && x.mile >= today && x.mile <= lim3 ? x.mile : undefined;
    const urgent = !!(over || fixed);
    const why: string[] = [];
    if (over) why.push(`割り込み：${x.due === over ? '期限' : '決まった日'} ${mdj(over)}（過ぎている）`);
    else if (fixed) why.push(`割り込み：決まった日 ${mdj(fixed)}${left(fixed)}`);
    if (forMain) why.push(`${forMain}（${main!.name}）`);
    why.push(x.prio ? `優先度 ${PRIOS[x.prio]}` : '優先度 未評価');
    if (x.due && x.due !== over) why.push(`期限 ${mdj(x.due)}${left(x.due)}`);
    if (unlocks) why.push(`済むと ${unlocks} 件が動ける`);
    return { id: x.id, prio: x.prio ?? '', why, unlocks, urgent, k: [urgent ? 0 : 1, over ?? fixed ?? '', forMain ? 0 : 1, rank[x.prio ?? ''], x.due ?? '9999-99-99', -unlocks, pord.get(x.project) ?? 0, x.ord] as (number | string)[] };
  });
  out.sort((a, b) => { for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i] < b.k[i] ? -1 : 1; return 0; });
  return out.map(({ k, ...c }) => c);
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
  return r ? shapeItem({ ...JSON.parse(r.data), id: r.id, project: r.project, ord: r.ord, s: r.s }, false) : null;
}

/** 項目を書き換える。メイン以外は THREAD_FIELDS だけ。null を渡した欄は消す */
export async function setItem(env: Env, repo: string, as: string, id: string, patch: Record<string, unknown>, note?: string, opts: { force?: string } = {}) {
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
  // 着手条件：「進行中」にするとき、満たしていなければ断る（メインだけ、理由つきで押し切れる）
  if (next.s === 'doing' && cur.s !== 'doing') {
    const bs = await blockersFor(env, repo, next as Item);
    if (bs.length) {
      if (!opts.force?.trim()) throw new Blocked(bs, `[${id}] はまだ始められません：${bs.map(blockerText).join('、')}。条件を満たしてから進行中にする（メインは force に理由を入れると押し切れる）`);
      if (!isMain(as)) throw new Error('条件を満たしていない着手を押し切れるのはメインだけです');
      note = `着手条件を押し切った：${opts.force}（${bs.map(blockerText).join('、')}）${note ? '。' + note : ''}`;
    }
  }
  if (next.project !== cur.project && !(await env.DB.prepare('SELECT 1 FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, next.project).first())) throw new Error(`プロジェクト ${next.project} はありません`);
  await writeItem(env, repo, next as Item, as);
  await log(env, repo, as, 'item:' + id, cur, next, note);
  return next as Item;
}

/** ひとつの項目の着手を止めているもの（GitHub の写しも見て、つながりの項目が済んだかを決める） */
async function blockersFor(env: Env, repo: string, it: Item): Promise<Blocker[]> {
  const p = await loadPlan(env, repo);
  const rel = p.items.filter(x => (it.deps ?? []).includes(x.id) || p.projects.some(q => (p.projects.find(z => z.id === it.project)?.after ?? []).includes(q.id) && x.project === q.id));
  const nums = new Set<number>();
  for (const x of rel) { numsOf(x.ref).forEach(n => nums.add(n)); (x.closes ?? []).forEach(n => nums.add(n)); }
  const G = await ghMap(env, repo, [...nums]);
  const items = p.items.map(x => ({ ...x, eff: rel.includes(x) ? effective(x, G).s : x.s }));
  return itemBlockers(it, p.projects, items);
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

/** ピンを付ける・外す（渡辺さんが画面から、またはメインが渡辺さんに頼まれて）。主要は1つだけ（新しく付けると前の主要は外れる） */
export async function pinProject(env: Env, repo: string, by: string, id: string, pin: 'main' | 'stop' | null, why?: string) {
  if (!isOwner(by) && !isMain(by)) throw new Error('ピンを付けられるのは渡辺さんとメインだけです');
  if (pin && !['main', 'stop'].includes(pin)) throw new Error('pin は main（主要）か stop（止める）');
  if (id === INBOX) throw new Error('差し込みにはピンを付けられません');
  const r = await env.DB.prepare('SELECT ord, data FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, id).first<{ ord: number; data: string }>();
  if (!r) throw new Error(`プロジェクト ${id} はありません`);
  const write = async (pid: string, ord: number, cur: Record<string, unknown>, next: Record<string, unknown>, note: string) => {
    await env.DB.prepare('UPDATE plan_projects SET data = ?, updated_at = ?, updated_by = ? WHERE repo = ? AND id = ?').bind(JSON.stringify(clean(next)), nowIso(), by, repo, pid).run();
    await log(env, repo, by, 'project:' + pid, { ...cur, ord }, { ...next, ord }, note);
  };
  if (pin === 'main') {
    const others = (await env.DB.prepare('SELECT id, ord, data FROM plan_projects WHERE repo = ? AND id != ?').bind(repo, id).all<{ id: string; ord: number; data: string }>()).results;
    for (const o of others) { const d = JSON.parse(o.data); if (d.pin === 'main') { const n = { ...d }; delete n.pin; delete n.pin_why; await write(o.id, o.ord, d, n, `主要を ${id} に移したので外した`); } }
  }
  const cur = JSON.parse(r.data), next = { ...cur } as Record<string, unknown>;
  if (pin) { next.pin = pin; next.pin_why = why?.trim() ? fit(why.trim(), 'note', '理由') : undefined; } else { delete next.pin; delete next.pin_why; }
  await write(id, r.ord, cur, next, pin === 'main' ? `主要にした${why ? '：' + why : ''}` : pin === 'stop' ? `止めた${why ? '：' + why : ''}` : 'ピンを外した');
  return next;
}

/** プロジェクトを消す（渡辺さんが個別に決めたときだけ。CLAUDE.md）。中に項目が残っている・ほかのプロジェクトの after に入っているときは断る。
 *  消す前の中身は履歴に残す（戻せるように） */
export async function removeProject(env: Env, repo: string, as: string, id: string, why: string) {
  if (!isMain(as)) throw new Error('プロジェクトを消せるのはメインだけです（渡辺さんが決めたとき）');
  if (!why?.trim()) throw new Error('消す理由（渡辺さんがいつ決めたか）が要ります');
  if (id === INBOX) throw new Error('差し込みは消せません');
  const r = await env.DB.prepare('SELECT ord, data FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, id).first<{ ord: number; data: string }>();
  if (!r) throw new Error(`プロジェクト ${id} はありません`);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM plan_items WHERE repo = ? AND project = ?').bind(repo, id).first<{ n: number }>();
  if (n?.n) throw new Error(`プロジェクト ${id} にはまだ項目が ${n.n} 件あります（先に移す）`);
  const others = (await env.DB.prepare('SELECT id, data FROM plan_projects WHERE repo = ? AND id != ?').bind(repo, id).all<{ id: string; data: string }>()).results;
  const refs = others.filter(o => (JSON.parse(o.data).after ?? []).includes(id)).map(o => o.id);
  if (refs.length) throw new Error(`プロジェクト ${refs.join('・')} の after に ${id} が入っています（先に外す）`);
  // 消すことと、戻すための履歴は一緒に（どちらかが失敗したら両方とも取り消す。D1 の batch は一つのトランザクション）
  await env.DB.batch([
    env.DB.prepare('DELETE FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, id),
    logStmt(env, repo, as, 'project:' + id, { ...JSON.parse(r.data), ord: r.ord }, null, `消した：${why.trim()}`),
  ]);
}

export async function setProject(env: Env, repo: string, as: string, id: string, patch: Record<string, unknown>, note?: string) {
  if (!isMain(as)) throw new Error('プロジェクトを書けるのはメインだけです');
  if ('pin' in patch || 'pin_why' in patch) throw new Error('ピンは action="pin" で（主要は1つだけ、のため）');
  const r = await env.DB.prepare('SELECT ord, data FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, id).first<{ ord: number; data: string }>();
  const cur = r ? { ...JSON.parse(r.data), ord: r.ord } : null;
  const next = { ...(cur ?? { name: '', goals: [] }), ...patch } as Record<string, unknown>;
  if (!next.name) throw new Error('name（プロジェクトの名前）が要ります');
  const goalOk = (g: unknown) => Array.isArray(g) && typeof g[0] === 'string' && ['done', 'doing', 'todo'].includes(String(g[1])) && (g[2] == null || typeof g[2] === 'string') && (g[3] == null || !!NEEDS[String(g[3])]) && g.length <= 4;
  if (!Array.isArray(next.goals) || !(next.goals as unknown[]).every(goalOk)) throw new Error(`goals は [[文, done|doing|todo, 済ませた PR・証拠?（"#103・#107"）, 完了の種類?（${Object.keys(NEEDS).join('|')}）], …]`);
  checkGoals(next.goals as Goal[], '完了条件');
  if (next.entry != null) {
    if (!Array.isArray(next.entry) || !(next.entry as unknown[]).every(goalOk)) throw new Error('entry（着手条件）は goals と同じ形 [[文, done|doing|todo, 済ませた PR?], …]');
    if (!(next.entry as unknown[]).length) next.entry = undefined;
  }
  if (next.after != null) {
    if (!Array.isArray(next.after) || !(next.after as unknown[]).every(x => typeof x === 'string')) throw new Error('after はプロジェクトの id の並び（["wpe0"] など）');
    const after = [...new Set(next.after as string[])];
    if (after.includes(id)) throw new Error('after に自分は入れられません');
    const ps = (await env.DB.prepare('SELECT id, data FROM plan_projects WHERE repo = ?').bind(repo).all<{ id: string; data: string }>()).results;
    const ids = new Set(ps.map(p => p.id));
    const miss = after.filter(x => !ids.has(x)); if (miss.length) throw new Error(`プロジェクト ${miss.join('・')} はありません`);
    // 前後の決まりは輪にしない（必ず先に済ませるものが、回って自分に戻らない）
    const g = new Map(ps.map(p => [p.id, (JSON.parse(p.data).after ?? []) as string[]])); g.set(id, after);
    const seen = new Set<string>(), walk = (x: string): boolean => { if (x === id) return true; if (seen.has(x)) return false; seen.add(x); return (g.get(x) ?? []).some(walk); };
    if (after.some(walk)) throw new Error(`after が輪になります（${id} の前に、${id} のあとのものが入る）`);
    next.after = after.length ? after : undefined;
  }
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
  for (const p of body.projects) checkGoals(p.goals ?? [], `${p.id} の完了条件`);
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
  return (await q.all<{ id: number; at: string; by: string; target: string; before: string | null; after: string | null; note: string | null; actor: string | null }>()).results;
}

// ---- 差し込み（作業の合間に入る話）と中断 ----

/** 差し込みを足す。pause に項目の id を渡すと、その項目を「中断」にして、何のために止めたかを残す */
export async function interrupt(env: Env, repo: string, by: string, t: string, opts: { note?: string; pause?: string; kind?: string } = {}) {
  if (!t.trim()) throw new Error('t（何の話か）が要ります');
  if (!(await env.DB.prepare('SELECT 1 FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, INBOX).first()))
    await env.DB.prepare('INSERT INTO plan_projects (repo, id, ord, data, updated_at, updated_by) VALUES (?,?,?,?,?,?)').bind(repo, INBOX, -1, JSON.stringify({ name: '差し込み（まだ振り分けていない）', goals: [] }), nowIso(), by).run();
  const max = await env.DB.prepare('SELECT COUNT(*) AS c FROM plan_items WHERE repo = ? AND project = ?').bind(repo, INBOX).first<{ c: number }>();
  let k = (max?.c ?? 0) + 1, id = '';
  do id = `${INBOX}-${k++}`; while (await getItem(env, repo, id));
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  // 長い話は、題を1行目の短い形（60字まで）にし、全文は body に持つ（全文を切らない）
  const full = fit(t.trim(), 'inbox', '差し込み'), line1 = full.split(/\r?\n/)[0].trim();
  const title = line1.length > 60 ? line1.slice(0, 60) + '…' : full.length > line1.length ? line1 + '…' : line1;
  const it = { id, project: INBOX, ord: k, t: title, s: 'plan', from: today, owner: 'メイン', note: opts.note != null ? fit(opts.note, 'note', 'メモ') : undefined, kind: opts.kind, body: title === full ? undefined : full } as Item;
  checkItem(it);
  await writeItem(env, repo, it, by);
  await log(env, repo, by, 'item:' + id, null, it, '差し込み');
  if (opts.pause) {
    const cur = await getItem(env, repo, opts.pause);
    if (!cur) throw new Error(`中断する項目 ${opts.pause} はありません`);
    const next = { ...cur, s: 'hold', paused: { for: id, at: nowIso(), why: it.t } };
    await writeItem(env, repo, next as Item, by);
    await log(env, repo, by, 'item:' + cur.id, cur, next, `差し込み ${id} のため中断`);
  }
  return it;
}

/** 中断した項目を戻す（前の状態は履歴から。分からなければ進行中に） */
export async function resume(env: Env, repo: string, by: string, id: string) {
  const cur = await getItem(env, repo, id);
  if (!cur) throw new Error(`項目 ${id} はありません`);
  if (cur.s !== 'hold') throw new Error(`${id} は中断していません`);
  const prev = (await history(env, repo, 'item:' + id, 20)).map(r => r.before ? JSON.parse(r.before) as Item : null).find(b => b && b.s !== 'hold');
  const next = { ...cur, s: prev?.s ?? 'doing' } as Record<string, unknown>;
  delete next.paused;
  await writeItem(env, repo, next as Item, by);
  await log(env, repo, by, 'item:' + id, cur, next, '中断から戻す');
  return next as Item;
}

// ---- 渡辺さんへの質問と答え（答えは「決めたこと」の記録になる） ----

export type Question = { id: number; item: string | null; q: string; options: string[]; asked_by: string; asked_at: string; answer: string | null; answered_at: string | null; answered_by: string | null; seen_at: string | null; hold_until?: string | null;
  /** 質問の形（ux-2）：判断の目的・選択肢ごとの一言（options と同じ順）・勧め（options のどれか、または「なし」）と根拠・判断による影響 */
  why?: string | null; opt_notes?: string[]; rec?: string | null; rec_why?: string | null; impact?: string | null;
  /** decide＝判断（決める）／approve＝承認（マージなど、進めてよいかの確認）。null は判断 */
  kind?: 'decide' | 'approve' | null;
  /** 工程を変える提案（v3-d）か。applied_at はメインが反映した時刻 */
  proposal?: boolean; applied_at?: string | null;
  /** 承認依頼で、マージを承認する PR（これがすべてマージされたら自動で承認済み）。無ければ人が答える */
  prs?: number[] };

export type AskCard = { why?: string; notes?: string[]; rec?: string; rec_why?: string; impact?: string; kind?: 'decide' | 'approve' };
export const APPROVE_OPTIONS = ['承認する', '待つ'];
/** 質問の形の決まり：判断の目的と、判断による影響は必ず。選択肢が 2 つ以上なら勧め（選択肢のどれか、または「なし」）と根拠も */
export function checkCard(options: string[], c: AskCard) {
  // 承認（マージなど）は判断ではないので、カードの形は求めない（何を承認するかの q だけ）
  if (c.kind === 'approve') return;
  const miss: string[] = [];
  if (!c.why?.trim()) miss.push('why（判断の目的・なぜ今決めるのか）');
  if (!c.impact?.trim()) miss.push('impact（判断による影響）');
  if (options.length >= 2) {
    if (!c.rec?.trim()) miss.push(`rec（勧め：${options.join('／')} のどれか、勧めが無いときは「なし」）`);
    else if (c.rec !== 'なし' && !options.includes(c.rec)) miss.push(`rec は ${options.join('／')} のどれか（または「なし」）`);
    if (!c.rec_why?.trim()) miss.push('rec_why（勧めの根拠。「なし」のときは決められない理由）');
    if (c.notes && c.notes.length && c.notes.length !== options.length) miss.push('notes は options と同じ数（選択肢ごとの一言）');
  }
  if (miss.length) throw new Error(`質問の形が足りません（目的・選択肢・勧めと根拠・影響をそろえる決まり）：\n- ${miss.join('\n- ')}`);
}
export async function ask(env: Env, repo: string, by: string, q: string, opts: { item?: string; options?: string[]; prs?: unknown } & AskCard = {}) {
  if (!by.trim()) throw new Error('as（聞くスレッドの名前）が要ります');
  if (!q.trim()) throw new Error('q（質問）が要ります');
  if (opts.item && !(await getItem(env, repo, opts.item))) throw new Error(`項目 ${opts.item} はありません`);
  const kind = opts.kind === 'approve' ? 'approve' : 'decide';
  const prs = normPrs(opts.prs);
  if (prs.length && kind !== 'approve') throw new Error('prs（マージを承認する PR）は承認依頼（kind="approve"）だけに付ける');
  const options = (opts.options?.length ? opts.options : kind === 'approve' ? APPROVE_OPTIONS : []).slice(0, 4).map(String);
  if (opts.rec && opts.rec !== 'なし' && !options.includes(opts.rec)) throw new Error(`rec は ${options.join('／')} のどれか（または「なし」）`);
  if (opts.notes?.length && opts.notes.length !== options.length) throw new Error('notes は options と同じ数（選択肢ごとの一言）');
  const same = await env.DB.prepare('SELECT id FROM plan_questions WHERE repo = ? AND q = ? AND answered_at IS NULL').bind(repo, q.trim()).first<{ id: number }>();
  if (same) return { id: same.id, dup: true };
  const f = (t: string | undefined, label: string) => t?.trim() ? fit(t.trim(), 'note', label) : null;
  const ins = await env.DB.prepare('INSERT INTO plan_questions (repo, item, q, options, asked_by, asked_at, why, opt_notes, rec, rec_why, impact, kind, prs) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(repo, opts.item ?? null, fit(q.trim(), 'question', '質問'), JSON.stringify(options), by, nowIso(),
    f(opts.why, '判断の目的'), opts.notes?.length ? JSON.stringify(opts.notes.slice(0, 4).map(n => fit(String(n), 'note', '選択肢の一言'))) : null, opts.rec?.trim() || null, f(opts.rec_why, '勧めの根拠'), f(opts.impact, '判断による影響'), kind, prs.length ? JSON.stringify(prs) : null).run();
  { const id = opts.item ?? (q.trim().match(/^\[([\w-]+)\]/) ?? [])[1]; const it = id ? await getItem(env, repo, id) : null; if (it) await reopenIfClosed(env, repo, it.project, by, `新しい質問（[${id}]）`); }
  // 自分が入れた質問の番号（MAX(id) は、同時に聞いた別の質問の番号になりうる）
  return { id: Number(ins.meta.last_row_id), dup: false };
}

/** 答え（P2：競合）。もう答えがあるときは、同じ答えなら何もしない（結果が分からず送り直したとき）、違う答えなら断る。
 *  答えを変えるのは replace を付けたときだけ（画面の「答え直す」・メインが頼まれて） */
export class AnswerConflict extends Error { current: string; constructor(current: string, msg: string) { super(msg); this.current = current; } }
export async function answer(env: Env, repo: string, id: number, text: string, by = '渡辺さん', opts: { replace?: boolean } = {}) {
  if (!text.trim()) throw new Error('答えが空です');
  const cur = await env.DB.prepare('SELECT * FROM plan_questions WHERE repo = ? AND id = ?').bind(repo, id).first<Record<string, unknown>>();
  if (!cur) throw new Error(`質問 ${id} はありません`);
  if (cur.answered_at && !opts.replace) {
    if (String(cur.answer).trim() === text.trim()) return;
    throw new AnswerConflict(String(cur.answer), `Q${id} にはもう答えがあります：「${cur.answer}」（${cur.answered_by ?? ''}）。別の端末で答えたかもしれません。読み直して確かめてください`);
  }
  if (cur.applied_at) throw new Error(`Q${id} はもう反映しています。答えは変えられません`);
  await env.DB.prepare('UPDATE plan_questions SET answer = ?, answered_at = ?, answered_by = ?, seen_at = NULL WHERE repo = ? AND id = ?').bind(fit(text.trim(), 'answer', '答え'), nowIso(), by, repo, id).run();
  await log(env, repo, by, 'question:' + id, cur.answer ? { answer: cur.answer } : null, { q: cur.q, answer: text.trim() }, '答え');
}

/** 答え待ちと、答えたもの（新しい順に30） */
export async function listQuestions(env: Env, repo: string): Promise<Question[]> {
  // 30 件の上限は済んだものだけに。承認済みで反映していない提案（反映待ち・再提示・失敗）は、古くても落とさない
  const rows = (await env.DB.prepare("SELECT * FROM plan_questions WHERE repo = ? AND (answered_at IS NULL OR (change IS NOT NULL AND applied_at IS NULL AND answer LIKE '承認%') OR id IN (SELECT id FROM plan_questions WHERE repo = ? AND answered_at IS NOT NULL ORDER BY answered_at DESC LIMIT 30)) ORDER BY id DESC").bind(repo, repo).all<Record<string, unknown>>()).results;
  // 提案（change）の中身は返さない（反映はメインが apply で読む）。提案かどうかと反映した時刻だけ
  return rows.map(r => { const { change, ...q } = r; return { ...q, proposal: !!change, options: JSON.parse(String(r.options ?? '[]')), opt_notes: r.opt_notes ? JSON.parse(String(r.opt_notes)) : [], prs: prsOf(r.prs as string | null) }; }) as Question[];
}

/** 答えを読んだ（メインが questions を読んだとき） */
export async function markSeen(env: Env, repo: string) {
  await env.DB.prepare('UPDATE plan_questions SET seen_at = ? WHERE repo = ? AND answered_at IS NOT NULL AND seen_at IS NULL').bind(nowIso(), repo).run();
}

// ---- 項目への書き込み（渡辺さんが画面から書き、メインが読んで返事をする） ----

export const OWNER_NAME = '渡辺さん';
export type Comment = { id: number; item: string; by: string; text: string; at: string; reply_to?: number | null; done_at?: string | null; /** メインがコネクタで読んだ時刻（保存済み・メイン未確認と分ける） */ picked_at?: string | null; /** 返事先（plan_reply_links）。2 件以上もある */ to?: number[] };
export const isOwner = (by: string) => by.startsWith(OWNER_NAME);

/** 返事先を数の並びにする（12・[12, 13]・"12,13"） */
export function replyIds(v: unknown): number[] {
  const xs = Array.isArray(v) ? v : v == null || v === '' ? [] : String(v).split(/[,、\s]+/);
  return [...new Set(xs.map(Number).filter(n => Number.isInteger(n) && n > 0))];
}

export async function addComment(env: Env, repo: string, item: string, by: string, text: string, replyTo?: number | number[]) {
  if (!by.trim()) throw new Error('as（書く人の名前）が要ります');
  if (!text.trim()) throw new Error('書くことが空です');
  const it = await getItem(env, repo, item);
  if (!it) throw new Error(`項目 ${item} はありません`);
  const body = fit(text.trim(), 'comment', '書き込み');
  let to = replyIds(replyTo);
  if (to.length && isOwner(by)) throw new Error('reply_to は返事のときだけ');
  if (!isOwner(by)) {
    const waits = requestStates(await listComments(env, repo)).filter(r => r.c.item === item && r.st === 'wait');
    for (const id of to) {
      const r = await env.DB.prepare('SELECT item, by FROM plan_comments WHERE repo = ? AND id = ?').bind(repo, id).first<{ item: string; by: string }>();
      if (!r || r.item !== item || !isOwner(r.by)) throw new Error(`依頼 ${id} は [${item}] の渡辺さんの書き込みではありません`);
    }
    // 返事先を省いたとき：返事待ちが 1 件ならそれへ。2 件以上なら、どれへの返事かを決めてもらう（全部に「返事あり」が付かないように）
    if (!to.length && waits.length === 1) to = [waits[0].c.id];
    if (!to.length && waits.length > 1) throw new Error(`[${item}] に返事待ちの依頼が ${waits.length} 件あります。どれへの返事か reply_to に番号を入れてください（まとめて返すときは [${waits.map(r => r.c.id).join(', ')}] のように全部）。\n${waits.map(r => `依頼 ${r.c.id}：${Array.from(r.c.text).slice(0, 60).join('')}`).join('\n')}`);
  }
  const ins = await env.DB.prepare('INSERT INTO plan_comments (repo, item, by, text, at, reply_to) VALUES (?,?,?,?,?,?)').bind(repo, item, by.trim(), body, nowIso(), to[0] ?? null).run();
  const rid = Number(ins.meta.last_row_id);
  for (const id of to) await env.DB.prepare('INSERT OR IGNORE INTO plan_reply_links (repo, reply_id, request_id) VALUES (?,?,?)').bind(repo, rid, id).run();
  // 閉じたスレッドに新しい依頼が来たら開き直す（依頼が閉じた一覧に取り残されないように）
  if (isOwner(by)) await reopenIfClosed(env, repo, it.project, by.trim(), `新しい依頼（[${item}]）`);
  return { id: rid, to };
}

export async function listComments(env: Env, repo: string): Promise<Comment[]> {
  const cs = (await env.DB.prepare('SELECT id, item, by, text, at, reply_to, done_at, picked_at FROM plan_comments WHERE repo = ? ORDER BY id').bind(repo).all<Comment>()).results;
  const ls = (await env.DB.prepare('SELECT reply_id, request_id FROM plan_reply_links WHERE repo = ?').bind(repo).all<{ reply_id: number; request_id: number }>()).results;
  const m = new Map<number, number[]>();
  for (const l of ls) m.set(l.reply_id, [...(m.get(l.reply_id) ?? []), l.request_id]);
  return cs.map(c => m.has(c.id) ? { ...c, to: m.get(c.id)!.sort((a, b) => a - b) } : c);
}

/** 依頼（渡辺さんの書き込み）ごとの状態：wait=返事待ち／check=返事あり・要確認／done=対応済み。replies は返事の id */
export type ReqState = { c: Comment; st: 'wait' | 'check' | 'done'; replies: number[] };
export function requestStates(cs: Comment[]): ReqState[] {
  const out: ReqState[] = [], byId = new Map<number, ReqState>();
  for (const c of cs) {
    if (isOwner(c.by)) { const r: ReqState = { c, st: c.done_at ? 'done' : 'wait', replies: [] }; out.push(r); byId.set(c.id, r); continue; }
    // 返事先：つながりの表（複数あり）→ reply_to → どちらも無い前からの返事は「まだ返事の無い前の依頼すべて」
    const ids = c.to?.length ? c.to : c.reply_to != null ? [c.reply_to] : null;
    const targets = ids ? ids.map(id => byId.get(id)).filter(Boolean) as ReqState[] : out.filter(r => r.c.item === c.item && !r.replies.length);
    for (const r of targets) { r.replies.push(c.id); if (r.st === 'wait') r.st = 'check'; }
  }
  return out;
}

/** メインが依頼を読んだ印（まだ付いていないものだけ） */
export async function markPicked(env: Env, repo: string, ids: number[]) {
  const at = nowIso();
  for (const id of ids) await env.DB.prepare('UPDATE plan_comments SET picked_at = ? WHERE repo = ? AND id = ? AND picked_at IS NULL').bind(at, repo, id).run();
}

/** 依頼を「確認して対応済み」にする（返事が届いたものだけ） */
export async function confirmRequest(env: Env, repo: string, id: number, by = OWNER_NAME) {
  const st = requestStates(await listComments(env, repo)).find(r => r.c.id === id);
  if (!st) throw new Error(`依頼 ${id} はありません`);
  if (st.st === 'wait') throw new Error('まだ返事がありません');
  if (st.st === 'done') return;
  await env.DB.prepare('UPDATE plan_comments SET done_at = ? WHERE repo = ? AND id = ? AND done_at IS NULL').bind(nowIso(), repo, id).run();
  await log(env, repo, by, 'item:' + st.c.item, null, null, `依頼を確認して対応済み：${st.c.text.slice(0, 60)}`);
}

// ---- スレッド（工程グループ）の開閉 ----
export type ThreadRow = { thread: string; state: 'open' | 'closed'; memo: string | null; at: string; by: string };
export async function listThreads(env: Env, repo: string): Promise<ThreadRow[]> {
  return (await env.DB.prepare('SELECT thread, state, memo, at, by FROM talk_threads WHERE repo = ?').bind(repo).all<ThreadRow>()).results;
}
const qItem = (q: { item: string | null; q: string }, ids: Set<string>) => { const id = q.item ?? (q.q.match(/^\[([\w-]+)\]/) ?? [])[1]; return id && ids.has(id) ? id : null; };
/** 閉じる前に残っているもの：未回答（保留を含む）・返事待ち・要確認 */
export async function threadBlockers(env: Env, repo: string, thread: string) {
  const items = (await env.DB.prepare('SELECT id FROM plan_items WHERE repo = ? AND project = ?').bind(repo, thread).all<{ id: string }>()).results.map(r => r.id);
  const ids = new Set(items);
  const all = new Set((await env.DB.prepare('SELECT id FROM plan_items WHERE repo = ?').bind(repo).all<{ id: string }>()).results.map(r => r.id));
  const qs = (await env.DB.prepare('SELECT id, item, q, hold_until FROM plan_questions WHERE repo = ? AND answered_at IS NULL').bind(repo).all<{ id: number; item: string | null; q: string; hold_until: string | null }>()).results;
  const out: { kind: 'q' | 'wait' | 'check'; id: number; item: string; text: string; who: string }[] = [];
  for (const q of qs) { const it = qItem(q, all); if (it && ids.has(it)) out.push({ kind: 'q', id: q.id, item: it, text: q.q + (q.hold_until ? `（保留・再確認 ${q.hold_until}）` : ''), who: OWNER_NAME }); }
  for (const r of requestStates(await listComments(env, repo))) if (ids.has(r.c.item) && r.st !== 'done') out.push({ kind: r.st, id: r.c.id, item: r.c.item, text: r.c.text, who: r.st === 'wait' ? 'メイン' : OWNER_NAME });
  return { items, blockers: out };
}
const blockText = (bs: { kind: string; id: number; item: string; text: string; who: string }[]) => bs.map(b => `${b.kind === 'q' ? `未回答 Q${b.id}` : b.kind === 'wait' ? '返事待ち' : '要確認'}［${b.item}］${b.text.slice(0, 40)}（担当 ${b.who}）`).join('\n');
export class Blocked extends Error { blockers: unknown[]; constructor(blockers: unknown[], msg: string) { super(msg); this.blockers = blockers; } }

export async function closeThread(env: Env, repo: string, thread: string, by: string, memo?: string) {
  const p = await env.DB.prepare('SELECT id FROM plan_projects WHERE repo = ? AND id = ?').bind(repo, thread).first();
  if (!p || thread === INBOX) throw new Error(`スレッド ${thread} は閉じられません（工程グループだけ）`);
  const pre = await threadBlockers(env, repo, thread);
  if (pre.blockers.length) throw new Blocked(pre.blockers, '残っているものがあるので閉じられません\n' + blockText(pre.blockers));
  const cur = await env.DB.prepare('SELECT state, memo FROM talk_threads WHERE repo = ? AND thread = ?').bind(repo, thread).first<{ state: string; memo: string | null }>();
  if (cur?.state === 'closed') return;
  const at = nowIso(), m = memo?.trim() ? fit(memo.trim(), 'memo', '終了メモ') : null;
  await env.DB.prepare('INSERT INTO talk_threads (repo, thread, state, memo, at, by) VALUES (?,?,?,?,?,?) ON CONFLICT (repo, thread) DO UPDATE SET state = excluded.state, memo = excluded.memo, at = excluded.at, by = excluded.by').bind(repo, thread, 'closed', m, at, by).run();
  // 閉じたあとにもう一度確かめる（同じ時に別の端末から依頼・質問が入ったら開き直す）
  const post = await threadBlockers(env, repo, thread);
  if (post.blockers.length) {
    await env.DB.prepare('UPDATE talk_threads SET state = ?, at = ?, by = ? WHERE repo = ? AND thread = ?').bind('open', nowIso(), by, repo, thread).run();
    throw new Blocked(post.blockers, '閉じている間に新しいものが入ったので開いたままにしました\n' + blockText(post.blockers));
  }
  await log(env, repo, by, 'thread:' + thread, { state: cur?.state ?? 'open' }, { state: 'closed', memo: m }, m ? `閉じた：${m}` : '閉じた');
}
export async function reopenThread(env: Env, repo: string, thread: string, by: string, note?: string) {
  const cur = await env.DB.prepare('SELECT state, memo FROM talk_threads WHERE repo = ? AND thread = ?').bind(repo, thread).first<{ state: string; memo: string | null }>();
  if (!cur || cur.state !== 'closed') return false;
  // 終了メモは履歴（plan_log）に残っているので、行の memo は持ったまま状態だけ戻す
  await env.DB.prepare('UPDATE talk_threads SET state = ?, at = ?, by = ? WHERE repo = ? AND thread = ?').bind('open', nowIso(), by, repo, thread).run();
  await log(env, repo, by, 'thread:' + thread, { state: 'closed', memo: cur.memo }, { state: 'open' }, note ? `再開：${note}` : '再開');
  return true;
}
async function reopenIfClosed(env: Env, repo: string, thread: string, by: string, why: string) {
  try { await reopenThread(env, repo, thread, by, why); } catch (e) { console.error(e); }
}

/** 質問を保留にする（未回答のまま、再確認の日を持つ）。until=null で保留をやめる */
export async function holdQuestion(env: Env, repo: string, id: number, until: string | null, by = OWNER_NAME) {
  const cur = await env.DB.prepare('SELECT q, answered_at, hold_until FROM plan_questions WHERE repo = ? AND id = ?').bind(repo, id).first<{ q: string; answered_at: string | null; hold_until: string | null }>();
  if (!cur) throw new Error(`質問 ${id} はありません`);
  if (cur.answered_at) throw new Error('もう答えてあります');
  if (until != null && !/^\d{4}-\d\d-\d\d$/.test(until)) throw new Error('再確認の日は YYYY-MM-DD');
  await env.DB.prepare('UPDATE plan_questions SET hold_until = ? WHERE repo = ? AND id = ?').bind(until, repo, id).run();
  await log(env, repo, by, 'question:' + id, { hold_until: cur.hold_until }, { hold_until: until }, until ? `保留（再確認 ${until}）` : '保留をやめた');
}

/** トークの既読（読み手ごと・スレッドごと）。upto は大きい方を残す */
export const READER = '渡辺さん';
const THREAD_RE = /^@?[\w-]{1,64}$/;
export async function listTalkSeen(env: Env, reader = READER): Promise<{ repo: string; thread: string; upto: string }[]> {
  return (await env.DB.prepare('SELECT repo, thread, upto FROM talk_seen WHERE reader = ?').bind(reader).all<{ repo: string; thread: string; upto: string }>()).results;
}
export async function markTalkSeen(env: Env, repo: string, thread: string, upto: string, reader = READER) {
  if (!THREAD_RE.test(thread)) throw new Error('thread が正しくありません');
  const t = Date.parse(upto);
  if (!/^\d{4}-\d\d-\d\dT/.test(upto) || Number.isNaN(t)) throw new Error('upto は日時（ISO）');
  if (t > Date.now() + 5 * 60e3) throw new Error('upto が先の日時です');
  await env.DB.prepare('INSERT INTO talk_seen (reader, repo, thread, upto, at) VALUES (?,?,?,?,?) ON CONFLICT (reader, repo, thread) DO UPDATE SET upto = MAX(upto, excluded.upto), at = excluded.at').bind(reader, repo, thread, upto, nowIso()).run();
}

/** 返事を待っている項目：返事待ちの依頼（渡辺さんの書き込み）がある項目と、その依頼 */
export function awaitingReply(cs: Comment[]): Map<string, Comment[]> {
  const out = new Map<string, Comment[]>();
  for (const r of requestStates(cs)) if (r.st === 'wait') out.set(r.c.item, [...(out.get(r.c.item) ?? []), r.c]);
  return out;
}

// ---- 品質項目を CI から埋める（QA の定義に auto: "ci" があるもの。例：Q7 マージの前の CI） ----

type CheckRun = { name: string; status: string; conclusion: string | null };
/** CI の結果を1つにまとめる：失敗が1つでもあれば不合格、全部 success（skipped・neutral は数えない）なら合格、まだなら未確認。 */
export function ciResult(runs: CheckRun[]): { result: '合格' | '不合格' | '未確認'; detail: string } {
  const rs = runs.filter(r => !['skipped', 'neutral'].includes(r.conclusion ?? ''));
  if (!rs.length) return { result: '未確認', detail: 'CI の記録が無い' };
  const bad = rs.filter(r => r.conclusion && !['success'].includes(r.conclusion));
  if (bad.length) return { result: '不合格', detail: bad.map(r => `${r.name}:${r.conclusion}`).join('・') };
  const wait = rs.filter(r => r.status !== 'completed');
  if (wait.length) return { result: '未確認', detail: `${wait.length} 本がまだ` };
  return { result: '合格', detail: `${rs.length} 本すべて success` };
}

/** マージ済みの PR の CI の結果（一度読んだら写しを使う）。読めなければ null。 */
async function checksOf(env: Env, repo: string, n: number): Promise<{ result: string; detail: string } | null> {
  const got = await env.DB.prepare('SELECT result, detail FROM gh_checks WHERE repo = ? AND n = ?').bind(repo, n).first<{ result: string; detail: string }>();
  if (got) return got;
  try {
    const pr = await gh<{ head: { sha: string }; merged_at: string | null }>(env, `/repos/${repo}/pulls/${n}`);
    if (!pr.merged_at) return null;
    const runs = await gh<{ check_runs: CheckRun[] }>(env, `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`);
    const r = ciResult(runs.check_runs);
    if (r.result !== '未確認') await env.DB.prepare('INSERT OR REPLACE INTO gh_checks (repo, n, head_sha, result, detail, at) VALUES (?,?,?,?,?,?)').bind(repo, n, pr.head.sha, r.result, r.detail, nowIso()).run();
    return r;
  } catch (e) { console.error(e); return null; }
}

/** 項目の品質確認のうち、CI で決まるもの（auto: "ci"）を、終わらせる PR（closes、無ければ ref の PR）のマージ時の CI から決める。手で書いた「合格・不合格」はそのまま。 */
export async function autoQa(env: Env, repo: string, it: Item, qaDefs: Record<string, unknown>, G: Map<number, GhItem>): Promise<Record<string, { r: string; why: string }>> {
  const out: Record<string, { r: string; why: string }> = {};
  const want = (it.qa ?? []).filter(([id, r]) => (qaDefs[id] as { auto?: string } | undefined)?.auto === 'ci' && !['合格', '不合格'].includes(r));
  if (!want.length) return out;
  const prs = (it.closes?.length ? it.closes : numsOf(it.ref)).filter(n => G.get(n)?.pr && G.get(n)?.merged_at);
  if (!prs.length) return out;
  const rs = (await Promise.all(prs.map(n => checksOf(env, repo, n).then(r => r && { n, ...r })))).filter((x): x is { n: number; result: string; detail: string } => !!x);
  if (rs.length !== prs.length) return out;
  const bad = rs.find(x => x.result === '不合格');
  const r = bad ? '不合格' : rs.every(x => x.result === '合格') ? '合格' : null;
  if (!r) return out;
  for (const [id] of want) out[id] = { r, why: bad ? `#${bad.n} の CI：${bad.detail}` : `${rs.map(x => '#' + x.n).join('・')} の CI：${rs.map(x => x.detail).join('、')}` };
  return out;
}

/** 完了条件：済みにした条件が、種類（4つ目）に見合う証拠（3つ目）を持っているか（rel-3） */
export function checkGoals(goals: Goal[], label: string) {
  for (const g of goals) if (g[1] === 'done') { const why = proofProblem(g[3], g[2], `${label}「${g[0]}」`); if (why) throw new Error(why); }
}
