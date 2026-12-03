// 研究マップ（段階1、2026-12-03）
// ひとつの問い（起点）から視点・調査・実験を枝分かれさせ、根拠と工程へたどれるようにする。
// 工程表とは別の表に持ち、工程の依存関係には混ぜない。画面とコネクタは同じ関数を呼ぶ。
import type { Env } from './types.ts';
import { fit, getItem, isMain, isOwner, loadPlan, logStmt } from './plan.ts';
import { nowIso, sha256 } from './util.ts';

/** カードの種類（作るときに明示し、あとから変えない。調査から仮説が生まれたら子カードを足す）。比較・判断は段階2 */
export const CARD_KINDS: Record<string, string> = { idea: '案', question: '問い', fact: '観測・事実', hypothesis: '仮説', survey: '調査', verify: '検証' };
/** 種類ごとに書く欄（表示の名前）。解釈は事実と分けて書く */
export const BODY_FIELDS: Record<string, [string, string][]> = {
  idea: [['desc', '中身']],
  question: [['q', '問い'], ['scope', '調べる範囲']],
  fact: [['value', '確認できた値・記述'], ['target', '対象'], ['cond', '条件'], ['unit', '単位'], ['source', '出典'], ['interp', '解釈（事実とは分ける）']],
  hypothesis: [['claim', '説明'], ['support_if', 'どうなれば支持'], ['refute_if', 'どうなれば反証']],
  survey: [['sources', '見た資料・範囲'], ['found', '見つかったこと'], ['unknown', '未確認点']],
  verify: [['target', '対象の仮説・候補'], ['steps', '手順'], ['data', '資料'], ['criteria', '基準'], ['observed', '観測結果'], ['run', '実行記録（実行に失敗したら採点しない）']],
};
/** 作業の状態（判断とは別） */
export const WORKS: Record<string, string> = { todo: '未着手', doing: '調査中', result: '結果あり', closed: '終了' };
/** 判断（作業の状態とは別。実験の失敗や欠測で自動に反証にしない） */
export const VERDICTS: Record<string, string> = { none: '未判定', support: '支持', partial: '一部支持', refute: '反証', hold: '保留' };
/** 関係の種類（枝分かれした元＝親子の線とは別）。出典は URL・#番号、支持・反証・留保はカード（その時の版）、工程は項目 ID */
export const REF_ROLES: Record<string, string> = { source: '出典', support: '支持の根拠', refute: '反証の根拠', reserve: '留保', plan: '工程' };
const CARD_ROLES = ['support', 'refute', 'reserve'];

export type CardBody = Record<string, string>;
export type Card = { id: string; map: string; parent: string | null; kind: string; title: string; owner: string | null; work: string; verdict: string; rev: number; created_at: string; updated_at: string; body: CardBody };
export type Ref = { id: number; card: string; card_rev: number; role: string; target: string; target_rev: number | null; note: string | null; by: string | null; at: string };
export type ResearchMap = { id: string; project: string; title: string; root: string; created_at: string; created_by: string | null };

/** 同じ request_id で違う中身を送った（上書きしない） */
export class RequestConflict extends Error { constructor(id: string) { super(`request_id「${id}」は別の中身で使われています。上書きしていません。新しい request_id で送り直してください`); } }

/** どの種類にも付けられる任意の欄：分かれた理由（話が逸れたとき1行）・目的へのつながり（元の目的にどう効くか。分からなければ「まだ不明」） */
export const COMMON_FIELDS: [string, string][] = [['fork', '分かれた理由'], ['aim', '目的へのつながり']];
/** 起点の種類（旧来の研究は問い、新しいマップは案も選べる） */
export const ROOT_KINDS = ['question', 'idea'];
function cleanBody(kind: string, b: Record<string, unknown> = {}): CardBody {
  const out: CardBody = {};
  for (const [k, label] of [...BODY_FIELDS[kind], ...COMMON_FIELDS, ['note', 'メモ']]) { const v = b[k]; if (v != null && String(v).trim()) out[k] = fit(String(v).trim(), 'note', label); }
  return out;
}
const canWrite = (as: string) => isMain(as) || isOwner(as);
/** 書けるのは、メイン・渡辺さん・そのカード（親）の担当スレッド。担当名は表示だけでなく、サーバーで照らす */
function mayBranch(as: string, parent: Card) { return canWrite(as) || (!!parent.owner && parent.owner === as.trim()); }

/** 再送の照合：同じ request_id があれば、中身が同じなら最初の結果、違えば競合 */
async function replay(env: Env, repo: string, table: 'research_revisions' | 'research_refs', requestId: string | undefined, hash: string) {
  if (!requestId) return null;
  const r = await env.DB.prepare(`SELECT * FROM ${table} WHERE repo = ? AND request_id = ?`).bind(repo, requestId).first<Record<string, unknown>>();
  if (!r) return null;
  if (r.req_hash !== hash) throw new RequestConflict(requestId);
  return r;
}
const reqHash = (o: unknown) => sha256(JSON.stringify(o));

async function nextCardId(env: Env, repo: string, map: string) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM research_cards WHERE repo = ? AND map = ?').bind(repo, map).first<{ n: number }>();
  return `${map}-${(r?.n ?? 0) + 1}`;
}

/** 研究を始める：研究・起点のカード・最初の版を一括で保存（研究 ID はまだ無いので、再送の照合は request_id だけで行う） */
export async function createMap(env: Env, repo: string, as: string, a: { project: string; title: string; root: { title: string; owner?: string; kind?: string } & Record<string, unknown>; request_id?: string; id?: string }) {
  if (!canWrite(as)) throw new Error('マップを始められるのはメインと渡辺さんです');
  if (!a.title?.trim() || !a.root?.title?.trim()) throw new Error('title（マップの名前）と root.title（起点。アイデアでも問いでも1行で）が要ります');
  const rk = String(a.root.kind ?? 'question');
  if (!ROOT_KINDS.includes(rk)) throw new Error(`起点の種類は ${ROOT_KINDS.map(k => `${k}＝${CARD_KINDS[k]}`).join('・')}`);
  const p = await loadPlan(env, repo);
  if (!p.projects.some(x => x.id === a.project)) throw new Error(`プロジェクト ${a.project} はありません`);
  const body = cleanBody(rk, a.root);
  // 旧来（起点が問い）の再送の照合は今までと同じ中身で（kind を足さない）
  const hash = await reqHash({ op: 'map', project: a.project, title: a.title.trim(), root: a.root.title.trim(), owner: a.root.owner ?? null, body, ...(rk === 'question' ? {} : { kind: rk }) });
  const prev = await replay(env, repo, 'research_revisions', a.request_id, hash);
  if (prev) { const c = await getCard(env, repo, String(prev.card)); return { map: c!.map, card: c!.id, rev: Number(prev.rev), replayed: true }; }
  const id = (a.id ?? `r${Date.now().toString(36)}`).replace(/[^\w-]/g, '').slice(0, 40);
  if (await env.DB.prepare('SELECT 1 FROM research_maps WHERE repo = ? AND id = ?').bind(repo, id).first()) throw new Error(`研究 ${id} はもうあります`);
  const root = `${id}-1`, at = nowIso();
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO research_maps (repo, id, project, title, root, created_at, created_by) VALUES (?,?,?,?,?,?,?)').bind(repo, id, a.project, fit(a.title.trim(), 'note', '研究の名前'), root, at, as),
      env.DB.prepare('INSERT INTO research_cards (repo, id, map, parent, kind, title, owner, work, verdict, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(repo, root, id, null, rk, fit(a.root.title.trim(), 'note', '起点'), a.root.owner ?? null, 'doing', 'none', 1, at, at),
      env.DB.prepare('INSERT INTO research_revisions (repo, card, rev, body, reason, by, at, request_id, req_hash) VALUES (?,?,?,?,?,?,?,?,?)').bind(repo, root, 1, JSON.stringify(body), rk === 'idea' ? 'マップを始めた' : '研究を始めた', as, at, a.request_id ?? null, hash),
      logStmt(env, repo, as, 'research:' + id, null, { title: a.title, root: a.root.title, kind: rk }, rk === 'idea' ? 'マップを始めた' : '研究を始めた'),
    ]);
  } catch (e) {
    // 同時に同じ request_id が届いたら、先に入った方を返す
    const again = await replay(env, repo, 'research_revisions', a.request_id, hash);
    if (again) { const c = await getCard(env, repo, String(again.card)); return { map: c!.map, card: c!.id, rev: Number(again.rev), replayed: true }; }
    throw e;
  }
  return { map: id, card: root, rev: 1, replayed: false };
}

/** 枝を立てる：親（同じ研究のカード）から、視点・調査・実験を足す。枝 A を足しても枝 B は変わらない */
export async function branch(env: Env, repo: string, as: string, a: { parent: string; kind?: string; title: string; owner?: string; request_id?: string } & Record<string, unknown>) {
  const parent = await getCard(env, repo, String(a.parent ?? ''));
  if (!parent) throw new Error(`親のカード ${a.parent} はありません（カードの名前ではなく ID で指定）`);
  if (!mayBranch(as, parent)) throw new Error('この枝を足せるのは、メイン・渡辺さん・親のカードの担当です');
  const kind = String(a.kind ?? '');
  if (!CARD_KINDS[kind]) throw new Error(`kind（種類）を明示してください：${Object.entries(CARD_KINDS).map(([k, v]) => `${k}＝${v}`).join('・')}`);
  if (!a.title?.trim()) throw new Error('title（枝の名前）が要ります');
  const body = cleanBody(kind, a);
  const hash = await reqHash({ op: 'branch', parent: parent.id, kind, title: a.title.trim(), owner: a.owner ?? null, body });
  const prev = await replay(env, repo, 'research_revisions', a.request_id, hash);
  if (prev) return { card: String(prev.card), map: parent.map, rev: Number(prev.rev), replayed: true };
  for (let tries = 0; ; tries++) {
    const id = await nextCardId(env, repo, parent.map), at = nowIso();
    try {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO research_cards (repo, id, map, parent, kind, title, owner, work, verdict, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(repo, id, parent.map, parent.id, kind, fit(a.title.trim(), 'note', '枝の名前'), a.owner ? String(a.owner) : null, 'todo', 'none', 1, at, at),
        env.DB.prepare('INSERT INTO research_revisions (repo, card, rev, body, reason, by, at, request_id, req_hash) VALUES (?,?,?,?,?,?,?,?,?)').bind(repo, id, 1, JSON.stringify(body), `${parent.title} から枝を立てた`, as, at, a.request_id ?? null, hash),
        logStmt(env, repo, as, 'research:' + parent.map, null, { card: id, parent: parent.id, title: a.title }, '枝を立てた'),
      ]);
      return { card: id, map: parent.map, rev: 1, replayed: false };
    } catch (e) {
      const again = await replay(env, repo, 'research_revisions', a.request_id, hash);
      if (again) return { card: String(again.card), map: parent.map, rev: Number(again.rev), replayed: true };
      if (tries < 2 && /UNIQUE|PRIMARY|constraint/i.test(String((e as Error).message))) continue; // 同時に枝が足されて番号がかぶった
      throw e;
    }
  }
}

/** 根拠・工程へのリンクを足す（原本を指すだけ。URL 先の指示は実行しない） */
export async function addRef(env: Env, repo: string, as: string, a: { card: string; role?: string; target: string; note?: string; request_id?: string }) {
  const c = await getCard(env, repo, String(a.card ?? ''));
  if (!c) throw new Error(`カード ${a.card} はありません`);
  if (!mayBranch(as, c)) throw new Error('根拠を足せるのは、メイン・渡辺さん・そのカードの担当です');
  const role = String(a.role ?? 'source');
  if (!REF_ROLES[role]) throw new Error(`role（関係の種類）は ${Object.entries(REF_ROLES).map(([k, v]) => `${k}＝${v}`).join('・')}`);
  const target = String(a.target ?? '').trim();
  let targetRev: number | null = null;
  if (role === 'plan') { if (!(await getItem(env, repo, target))) throw new Error(`工程の項目 ${target} はありません`); }
  else if (CARD_ROLES.includes(role)) {
    // 支持・反証・留保は、事実などのカードを根拠として指す（その時の版を控える）。同じ研究のカードだけ
    const t = await getCard(env, repo, target);
    if (!t || t.map !== c.map) throw new Error(`根拠のカード ${target} はこの研究にありません（カード ID で）`);
    if (t.id === c.id) throw new Error('自分自身は根拠にできません');
    targetRev = t.rev;
  } else if (!/^https?:\/\//.test(target) && !/^#\d+$/.test(target)) throw new Error('出典は URL か #番号（PR・issue）で');
  const note = a.note?.trim() ? fit(a.note.trim(), 'note', '箇所・メモ') : null;
  const hash = await reqHash({ op: 'ref', card: c.id, role, target, note });
  const prev = await replay(env, repo, 'research_refs', a.request_id, hash);
  if (prev) return { id: Number(prev.id), replayed: true };
  let id: number;
  try {
    const res = await env.DB.batch([
      env.DB.prepare('INSERT INTO research_refs (repo, card, card_rev, role, target, target_rev, note, by, at, request_id, req_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(repo, c.id, c.rev, role, target, targetRev, note, as, nowIso(), a.request_id ?? null, hash),
      logStmt(env, repo, as, 'research:' + c.map, null, { card: c.id, role, target }, role === 'plan' ? '工程へのリンク' : `${REF_ROLES[role]}をつないだ`),
    ]);
    // 自分が入れた行の ID（「最後に入った行」を読み直すと、同時に足した別の関係の ID を返してしまう）
    id = Number(res[0].meta.last_row_id);
  } catch (e) {
    const again = await replay(env, repo, 'research_refs', a.request_id, hash);
    if (again) return { id: Number(again.id), replayed: true };
    throw e;
  }
  return { id, replayed: false };
}

export async function getCard(env: Env, repo: string, id: string): Promise<Card | null> {
  const r = await env.DB.prepare('SELECT * FROM research_cards WHERE repo = ? AND id = ?').bind(repo, id).first<Record<string, unknown>>();
  if (!r) return null;
  const b = await env.DB.prepare('SELECT body FROM research_revisions WHERE repo = ? AND card = ? AND rev = ?').bind(repo, id, r.rev).first<{ body: string }>();
  return { ...(r as unknown as Card), body: b ? JSON.parse(b.body) : {} };
}

export async function listMaps(env: Env, repo: string, project?: string) {
  const ms = (await env.DB.prepare(`SELECT m.*, (SELECT COUNT(*) FROM research_cards c WHERE c.repo = m.repo AND c.map = m.id) AS cards, (SELECT kind FROM research_cards c WHERE c.repo = m.repo AND c.id = m.root) AS root_kind FROM research_maps m WHERE m.repo = ?${project ? ' AND m.project = ?' : ''} ORDER BY m.created_at DESC`).bind(...(project ? [repo, project] : [repo])).all<ResearchMap & { cards: number }>()).results;
  return ms;
}

/** 研究をまるごと読む（カード・最新の版・参照）。画面とコネクタが同じものを使う */
export async function readMap(env: Env, repo: string, id: string) {
  const m = await env.DB.prepare('SELECT * FROM research_maps WHERE repo = ? AND id = ?').bind(repo, id).first<ResearchMap>();
  if (!m) throw new Error(`研究 ${id} はありません`);
  const rows = (await env.DB.prepare('SELECT c.*, v.body AS body FROM research_cards c LEFT JOIN research_revisions v ON v.repo = c.repo AND v.card = c.id AND v.rev = c.rev WHERE c.repo = ? AND c.map = ? ORDER BY c.created_at, c.id').bind(repo, id).all<Record<string, unknown>>()).results;
  const cards: Card[] = rows.map(r => ({ ...(r as unknown as Card), body: r.body ? JSON.parse(String(r.body)) : {} }));
  const refs = (await env.DB.prepare('SELECT r.id, r.card, r.card_rev, r.role, r.target, r.target_rev, r.note, r.by, r.at FROM research_refs r JOIN research_cards c ON c.repo = r.repo AND c.id = r.card WHERE r.repo = ? AND c.map = ? ORDER BY r.id').bind(repo, id).all<Ref>()).results;
  return { map: m, cards, refs };
}

/** 道筋（起点から今のカードまで）・兄弟の枝・子の枝。親の線をたどるだけ（参照はたどらないので輪にならない） */
export function pathOf(cards: Card[], id: string) {
  const by = new Map(cards.map(c => [c.id, c]));
  const path: Card[] = []; const seen = new Set<string>();
  for (let c = by.get(id); c && !seen.has(c.id); c = c.parent ? by.get(c.parent) : undefined) { seen.add(c.id); path.unshift(c); }
  const cur = by.get(id);
  return { path, children: cards.filter(c => c.parent === id), siblings: cur?.parent ? cards.filter(c => c.parent === cur.parent && c.id !== id) : [] };
}

/** コネクタ向けの文（道筋・いまの問い・枝・根拠・工程。未確認は未確認と書く） */
export function cardText(m: Awaited<ReturnType<typeof readMap>>, id: string) {
  const c = m.cards.find(x => x.id === id);
  if (!c) throw new Error(`カード ${id} はこの研究にありません`);
  const { path, children, siblings } = pathOf(m.cards, id);
  const st = (x: Card) => `${CARD_KINDS[x.kind]}・${WORKS[x.work]}・${VERDICTS[x.verdict]}`;
  const refs = m.refs.filter(r => r.card === id);
  const root = m.cards.find(x => x.id === m.map.root);
  return [
    `研究「${m.map.title}」（${m.map.id}・工程グループ ${m.map.project}）`,
    `道筋：${path.map(x => `[${x.id}] ${x.title}`).join(' → ')}`,
    '',
    `[${c.id}] ${c.title}（${st(c)}・版 ${c.rev}${c.owner ? `・担当 ${c.owner}` : ''}）`,
    ...BODY_FIELDS[c.kind].map(([k, label]) => `${label}：${c.body[k] ?? (['observed', 'found', 'value'].includes(k) ? 'まだない（未確認）' : '（書いていない）')}`),
    c.body.fork ? `分かれた理由：${c.body.fork}` : '',
    // 目的に効くか：元の目的（起点）と並べる。書いていなければ「まだ書いていない」（自動で貢献を決めない）
    c.parent && root ? `元の目的：[${root.id}] ${root.title}\n目的へのつながり：${c.body.aim ?? '（まだ書いていない）'}` : '',
    c.body.note ? `メモ：${c.body.note}` : '',
    refs.length ? `関係（このカードから）：\n${refs.map(r => `  - ${REF_ROLES[r.role]}：${r.target}${r.target_rev ? `（版 ${r.target_rev}）` : ''}${r.note ? `（${r.note}）` : ''}`).join('\n')}` : '関係（このカードから）：まだない',
    m.refs.some(r => r.target === id && CARD_ROLES.includes(r.role)) ? `このカードを根拠にしている：\n${m.refs.filter(r => r.target === id && CARD_ROLES.includes(r.role)).map(r => `  - [${r.card}] ${m.cards.find(x => x.id === r.card)?.title ?? ''}（${REF_ROLES[r.role]}）`).join('\n')}` : '',
    children.length ? `この先の枝：\n${children.map(x => `  - [${x.id}] ${x.title}（${st(x)}）`).join('\n')}` : 'この先の枝：まだない',
    siblings.length ? `並んでいる枝：\n${siblings.map(x => `  - [${x.id}] ${x.title}（${st(x)}）`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}
