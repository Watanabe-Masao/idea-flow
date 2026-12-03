// 研究マップ（段階1、2026-12-03）
// ひとつの問い（起点）から視点・調査・実験を枝分かれさせ、根拠と工程へたどれるようにする。
// 工程表とは別の表に持ち、工程の依存関係には混ぜない。画面とコネクタは同じ関数を呼ぶ。
import type { Env } from './types.ts';
import { fit, getItem, isMain, isOwner, loadPlan, logStmt } from './plan.ts';
import { nowIso, sha256 } from './util.ts';

/** カードの種類（作るときに明示し、あとから変えない。調査から仮説が生まれたら子カードを足す）。比較・判断は段階2 */
export const CARD_KINDS: Record<string, string> = { idea: '案', question: '問い', fact: '観測・事実', hypothesis: '仮説', survey: '調査', verify: '検証', compare: '比較', decide: '判断' };
/** 比較・判断は関係（候補・採否）とひとまとまりで作る（research_compare・research_decide）。枝を立てるだけでは作らない */
export const RECORD_KINDS = ['compare', 'decide'];
/** 種類ごとに書く欄（表示の名前）。解釈は事実と分けて書く */
export const BODY_FIELDS: Record<string, [string, string][]> = {
  idea: [['desc', '中身']],
  question: [['q', '問い'], ['scope', '調べる範囲']],
  fact: [['value', '確認できた値・記述'], ['target', '対象'], ['cond', '条件'], ['unit', '単位'], ['source', '出典'], ['interp', '解釈（事実とは分ける）']],
  hypothesis: [['claim', '説明'], ['support_if', 'どうなれば支持'], ['refute_if', 'どうなれば反証']],
  survey: [['sources', '見た資料・範囲'], ['found', '見つかったこと'], ['unknown', '未確認点']],
  compare: [['criteria', '何を大事にするか（比べる基準）']],
  decide: [['why', '理由（全体）']],
  verify: [['target', '対象の仮説・候補'], ['steps', '手順'], ['data', '資料'], ['criteria', '基準'], ['observed', '観測結果'], ['run', '実行記録（実行に失敗したら採点しない）']],
};
/** 作業の状態（判断とは別） */
export const WORKS: Record<string, string> = { todo: '未着手', doing: '調査中', result: '結果あり', closed: '終了' };
/** 案ごとの「今の見立て」：正式な判断（採用・保留・見送り）に至るまでの途中の重みづけ。並びはこの順（有力が先）。
 *  自動では決めない。理由と「次に確かめること」を添える。正式な判断があれば、そちらが優先して見える */
export const STANCES: Record<string, string> = { strong: '有力（今のところ妥当）', consider: '採用を検討（並行して調査）', more: '追加調査が必要', weak: '根拠不足（見送り候補）', none: 'まだ見ていない' };
export const STANCE_ORDER = ['strong', 'consider', 'more', 'weak', 'none'];
/** 見立てをつけられるのは、比べる対象になる案と仮説 */
export const STANCE_KINDS = ['idea', 'hypothesis'];
/** 判断（作業の状態とは別。実験の失敗や欠測で自動に反証にしない） */
export const VERDICTS: Record<string, string> = { none: '未判定', support: '支持', partial: '一部支持', refute: '反証', hold: '保留' };
/** 関係の種類（枝分かれした元＝親子の線とは別）。出典は URL・#番号、支持・反証・留保はカード（その時の版）、工程は項目 ID */
export const REF_ROLES: Record<string, string> = {
  source: '出典', support: '支持の根拠', refute: '反証の根拠', reserve: '留保', plan: '工程', continues: '検証の続き',
  // 比較と判断が作る関係（research_compare・research_decide から。research_ref では足さない）
  candidate: '比較の候補', compared: '使った比較', adopt: '採用', hold: '保留', drop: '見送り', supersedes: '前の判断',
  // 比較・判断が照らした問い（親のカード）。あとで目的を書き直しても、どの版に照らして決めたかを読めるよう版を固定する
  about: '照らした問い',
};
/** カード（その時の版）を指す関係。支持・反証・留保は「どの部分に効くか」（part）を書ける。検証の続きは根拠の強さとは別 */
const CARD_ROLES = ['support', 'refute', 'reserve'];
const CARD_TARGET_ROLES = [...CARD_ROLES, 'continues', 'candidate', 'compared', 'adopt', 'hold', 'drop', 'supersedes', 'about'];
/** research_ref で足せる関係 */
export const ADDABLE_ROLES = ['source', 'support', 'refute', 'reserve', 'plan', 'continues'];
export const OUTCOMES: Record<string, string> = { adopt: '採用', hold: '保留', drop: '見送り' };
/** 人が確かめた出典（URL が無い）：誰が・いつ・何を見たか（範囲・限界は任意） */
export const HUMAN_SOURCE = 'human';

export type CardBody = Record<string, string>;
export type Card = { id: string; map: string; parent: string | null; kind: string; title: string; owner: string | null; work: string; verdict: string; rev: number; created_at: string; updated_at: string; body: CardBody; stance?: string | null; stance_why?: string | null; stance_next?: string | null; stance_at?: string | null; stance_by?: string | null };
export type Ref = { id: number; card: string; card_rev: number; role: string; target: string; target_rev: number | null; note: string | null; by: string | null; at: string; detail: Record<string, string> | null; part: string | null };
export type ResearchMap = { id: string; project: string; title: string; root: string; created_at: string; created_by: string | null };

/** 同じ request_id で違う中身を送った（上書きしない） */
export class RequestConflict extends Error { constructor(id: string) { super(`request_id「${id}」は別の中身で使われています。上書きしていません。新しい request_id で送り直してください`); } }
/** 期待した版が今の版と違う（同時に直された）。上書きしない */
export class RevConflict extends Error { current: number; constructor(card: string, current: number, expected: number) { super(`カード ${card} は版 ${current} になっています（期待した版は ${expected}）。上書きしていません。読み直してから直してください`); this.current = current; } }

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
  if (RECORD_KINDS.includes(kind)) throw new Error(`${CARD_KINDS[kind]}は候補・採否とひとまとまりで作ります（research_${kind}）`);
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
export async function addRef(env: Env, repo: string, as: string, a: { card: string; role?: string; target: string; note?: string; part?: string; seen?: Record<string, unknown>; request_id?: string }) {
  const c = await getCard(env, repo, String(a.card ?? ''));
  if (!c) throw new Error(`カード ${a.card} はありません`);
  if (!mayBranch(as, c)) throw new Error('根拠を足せるのは、メイン・渡辺さん・そのカードの担当です');
  const role = String(a.role ?? 'source');
  if (!ADDABLE_ROLES.includes(role)) throw new Error(REF_ROLES[role] ? `${REF_ROLES[role]}は比較・判断から作ります（research_compare・research_decide）` : `role（関係の種類）は ${ADDABLE_ROLES.map(k => `${k}＝${REF_ROLES[k]}`).join('・')}`);
  const target = String(a.target ?? '').trim();
  let targetRev: number | null = null, detail: Record<string, string> | null = null;
  if (role === 'plan') { if (!(await getItem(env, repo, target))) throw new Error(`工程の項目 ${target} はありません`); }
  else if (CARD_TARGET_ROLES.includes(role)) {
    // 支持・反証・留保・検証の続きは、同じ研究のカードを指す（その時の版を控える）
    const t = await getCard(env, repo, target);
    if (!t || t.map !== c.map) throw new Error(`${role === 'continues' ? '前の検証' : '根拠'}のカード ${target} はこの研究にありません（カード ID で）`);
    if (t.id === c.id) throw new Error(role === 'continues' ? '自分自身の続きにはできません' : '自分自身は根拠にできません');
    targetRev = t.rev;
  } else if (target === HUMAN_SOURCE) {
    // 人が確かめた出典（URL が無い）：誰が・いつ・何を見たかは必須。範囲・限界は任意
    const sn = a.seen ?? {};
    const need = (['who', 'date', 'what'] as const).filter(k => !String(sn[k] ?? '').trim());
    if (need.length) throw new Error(`人が確かめた出典には seen.who（誰が）・seen.date（いつ）・seen.what（何を見たか）が要ります（足りない：${need.join('・')}）`);
    detail = {};
    for (const [k, label] of [['who', '確かめた人'], ['date', '日付'], ['what', '何を見たか'], ['scope', '確かめた範囲'], ['limits', '限界']]) if (String(sn[k] ?? '').trim()) detail[k] = fit(String(sn[k]).trim(), 'note', label);
  } else if (!/^https?:\/\//.test(target) && !/^#\d+$/.test(target)) throw new Error('出典は URL か #番号（PR・issue）で。人が確かめたことは target="human" と seen（誰が・いつ・何を）で');
  const note = a.note?.trim() ? fit(a.note.trim(), 'note', '箇所・メモ') : null;
  const part = CARD_ROLES.includes(role) && a.part?.trim() ? fit(a.part.trim(), 'note', 'どの部分に効くか') : null;
  // 旧来の関係（detail・part 無し）の再送の照合は今までと同じ中身で
  const hash = await reqHash({ op: 'ref', card: c.id, role, target, note, ...(detail ? { detail } : {}), ...(part ? { part } : {}) });
  const prev = await replay(env, repo, 'research_refs', a.request_id, hash);
  if (prev) return { id: Number(prev.id), replayed: true };
  let id: number;
  try {
    const res = await env.DB.batch([
      env.DB.prepare('INSERT INTO research_refs (repo, card, card_rev, role, target, target_rev, note, by, at, request_id, req_hash, detail, part) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(repo, c.id, c.rev, role, target, targetRev, note, as, nowIso(), a.request_id ?? null, hash, detail ? JSON.stringify(detail) : null, part),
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

/** 版を足す（直すときは追記。初版は残る）。expected_rev が今の版と違えば上書きせず RevConflict。
 *  欄は差分で渡す（空文字で消す）。題名も版ごとに残す（_t）。変更理由は必須 */
export async function updateCard(env: Env, repo: string, as: string, a: { card: string; expected_rev?: number; title?: string; reason?: string; request_id?: string } & Record<string, unknown>) {
  const c = await getCard(env, repo, String(a.card ?? ''));
  if (!c) throw new Error(`カード ${a.card} はありません`);
  if (!mayBranch(as, c)) throw new Error('カードを直せるのは、メイン・渡辺さん・そのカードの担当です');
  const exp = Number(a.expected_rev);
  if (!Number.isInteger(exp) || exp < 1) throw new Error('expected_rev（直す前に読んだ版）が要ります。同時に直されたら上書きせず知らせるため');
  const reason = String(a.reason ?? '').trim();
  if (!reason) throw new Error('reason（変更理由）が要ります');
  const keys = [...BODY_FIELDS[c.kind], ...COMMON_FIELDS, ['note', 'メモ']] as [string, string][];
  const patch: Record<string, string | null> = {};
  for (const [k, label] of keys) if (k in a && a[k] != null) { const v = String(a[k]).trim(); patch[k] = v ? fit(v, 'note', label) : null; }
  const title = a.title != null && String(a.title).trim() ? fit(String(a.title).trim(), 'note', 'カードの名前') : c.title;
  const hash = await reqHash({ op: 'update', card: c.id, expected_rev: exp, title, patch, reason });
  const prev = await replay(env, repo, 'research_revisions', a.request_id, hash);
  if (prev) return { card: c.id, rev: Number(prev.rev), replayed: true };
  if (exp !== c.rev) throw new RevConflict(c.id, c.rev, exp);
  const body: Record<string, string> = {};
  for (const [k, v] of Object.entries(c.body)) if (!k.startsWith('_')) body[k] = v;
  for (const [k, v] of Object.entries(patch)) { if (v == null) delete body[k]; else body[k] = v; }
  const same = title === c.title && JSON.stringify(Object.entries(body).sort()) === JSON.stringify(Object.entries(c.body).filter(([k]) => !k.startsWith('_')).sort());
  if (same) throw new Error('変えるところがありません');
  const rev = c.rev + 1, at = nowIso();
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO research_revisions (repo, card, rev, body, reason, by, at, request_id, req_hash) VALUES (?,?,?,?,?,?,?,?,?)').bind(repo, c.id, rev, JSON.stringify({ ...body, _t: title, _from_t: c.title }), fit(reason, 'note', '変更理由'), as, at, a.request_id ?? null, hash),
      env.DB.prepare('UPDATE research_cards SET rev = ?, title = ?, updated_at = ? WHERE repo = ? AND id = ? AND rev = ?').bind(rev, title, at, repo, c.id, c.rev),
      logStmt(env, repo, as, 'research:' + c.map, { card: c.id, rev: c.rev, title: c.title }, { card: c.id, rev, title }, `版 ${rev}：${reason}`),
    ]);
  } catch (e) {
    const again = await replay(env, repo, 'research_revisions', a.request_id, hash);
    if (again) return { card: c.id, rev: Number(again.rev), replayed: true };
    // 同じ版を同時に足そうとした（主キーがかぶった）：上書きしない
    if (/UNIQUE|PRIMARY|constraint/i.test(String((e as Error).message))) { const now = await getCard(env, repo, c.id); throw new RevConflict(c.id, now?.rev ?? rev, exp); }
    throw e;
  }
  return { card: c.id, rev, replayed: false };
}

/** 作業の状態・判定を変える（版は足さない。中身とは別。履歴に残す）。実行の失敗を反証にしない：判定は人が理由つきで */
export async function setState(env: Env, repo: string, as: string, a: { card: string; work?: string; verdict?: string; reason?: string }) {
  const c = await getCard(env, repo, String(a.card ?? ''));
  if (!c) throw new Error(`カード ${a.card} はありません`);
  if (!mayBranch(as, c)) throw new Error('状態を変えられるのは、メイン・渡辺さん・そのカードの担当です');
  if (a.work != null && !WORKS[a.work]) throw new Error(`work（作業の状態）は ${Object.entries(WORKS).map(([k, v]) => `${k}＝${v}`).join('・')}`);
  if (a.verdict != null && !VERDICTS[a.verdict]) throw new Error(`verdict（判定）は ${Object.entries(VERDICTS).map(([k, v]) => `${k}＝${v}`).join('・')}`);
  const work = a.work ?? c.work, verdict = a.verdict ?? c.verdict;
  if (work === c.work && verdict === c.verdict) return { card: c.id, work, verdict, changed: false };
  const reason = String(a.reason ?? '').trim();
  if (verdict !== c.verdict && !reason) throw new Error('判定を変えるときは reason（理由）が要ります');
  await env.DB.batch([
    env.DB.prepare('UPDATE research_cards SET work = ?, verdict = ?, updated_at = ? WHERE repo = ? AND id = ?').bind(work, verdict, nowIso(), repo, c.id),
    logStmt(env, repo, as, 'research:' + c.map, { card: c.id, work: c.work, verdict: c.verdict }, { card: c.id, work, verdict }, reason || `作業の状態：${WORKS[c.work]} → ${WORKS[work]}`),
  ]);
  return { card: c.id, work, verdict, changed: true };
}

/** 今の見立てを変える（版は足さない。履歴に前と後）。まだ見ていない以外は理由が必須 */
export async function setStance(env: Env, repo: string, as: string, a: { card: string; stance?: string; why?: string; next?: string }) {
  const c = await getCard(env, repo, String(a.card ?? ''));
  if (!c) throw new Error(`カード ${a.card} はありません`);
  if (!mayBranch(as, c)) throw new Error('見立てを変えられるのは、メイン・渡辺さん・そのカードの担当です');
  if (!STANCE_KINDS.includes(c.kind)) throw new Error(`見立てをつけられるのは案と仮説です（${c.id} は${CARD_KINDS[c.kind]}）`);
  const st = String(a.stance ?? '');
  if (!STANCES[st]) throw new Error(`stance（見立て）は ${STANCE_ORDER.map(k => `${k}＝${STANCES[k]}`).join('・')}`);
  const why = String(a.why ?? '').trim(), next = String(a.next ?? '').trim();
  if (st !== 'none' && !why) throw new Error('why（なぜそう見るか）が要ります');
  const after = { stance: st === 'none' ? null : st, why: why ? fit(why, 'note', '見立ての理由') : null, next: next ? fit(next, 'note', '次に確かめること') : null };
  const before = { stance: c.stance ?? null, why: c.stance_why ?? null, next: c.stance_next ?? null };
  if (JSON.stringify(before) === JSON.stringify(after)) return { card: c.id, stance: st, changed: false };
  const at = nowIso();
  await env.DB.batch([
    env.DB.prepare('UPDATE research_cards SET stance = ?, stance_why = ?, stance_next = ?, stance_at = ?, stance_by = ? WHERE repo = ? AND id = ?').bind(after.stance, after.why, after.next, at, as, repo, c.id),
    logStmt(env, repo, as, 'research:' + c.map, { card: c.id, ...before }, { card: c.id, ...after }, `見立て：${STANCES[before.stance ?? 'none']} → ${STANCES[st]}`),
  ]);
  return { card: c.id, stance: st, changed: true };
}

/** 案ごとの見立ての並び（親の下の案・仮説）：見立ての順 → 判断があれば判断。支持・反証・留保の本数と、まだ済んでいない調べの数を添える（点数にはしない） */
export function standings(m: Awaited<ReturnType<typeof readMap>>, parent: string) {
  const kids = (id: string) => m.cards.filter(x => x.parent === id);
  const open = (id: string): number => kids(id).reduce((n, x) => n + (['survey', 'verify'].includes(x.kind) && !['result', 'closed'].includes(x.work) ? 1 : 0) + open(x.id), 0);
  return kids(parent).filter(x => STANCE_KINDS.includes(x.kind)).map(x => {
    const rs = m.refs.filter(r => r.card === x.id);
    const out = latestOutcome(m, x.id);
    return { card: x, stance: x.stance ?? 'none', outcome: out ? out.role : null, support: rs.filter(r => r.role === 'support').length, refute: rs.filter(r => r.role === 'refute').length, reserve: rs.filter(r => r.role === 'reserve').length, open: open(x.id) };
  }).sort((a, b) => STANCE_ORDER.indexOf(a.stance) - STANCE_ORDER.indexOf(b.stance));
}

/** ある版のカードを読む（判断の根拠は当時の版で開く） */
export async function readCardRev(env: Env, repo: string, card: string, rev: number) {
  const c = await getCard(env, repo, card);
  if (!c) throw new Error(`カード ${card} はありません`);
  const r = await env.DB.prepare('SELECT * FROM research_revisions WHERE repo = ? AND card = ? AND rev = ?').bind(repo, card, rev).first<Record<string, unknown>>();
  if (!r) throw new Error(`カード ${card} に版 ${rev} はありません（今は版 ${c.rev}）`);
  const body = JSON.parse(String(r.body)) as Record<string, string>;
  // 題名：その版に書いてあればそれ。無ければ次の版が控えた「前の題名」、それも無ければ今の題名
  const next = await env.DB.prepare('SELECT body FROM research_revisions WHERE repo = ? AND card = ? AND rev = ?').bind(repo, card, rev + 1).first<{ body: string }>();
  const title = body._t ?? (next ? (JSON.parse(next.body)._from_t as string | undefined) : undefined) ?? c.title;
  const clean: Record<string, string> = {}; for (const [k, v] of Object.entries(body)) if (!k.startsWith('_')) clean[k] = v;
  return { id: c.id, map: c.map, kind: c.kind, rev, current: c.rev, title, body: clean, reason: r.reason as string | null, by: r.by as string | null, at: String(r.at) };
}

/** 比較：同じ問い（親）の下の候補を、同じ基準で並べる。候補ごとに事実・見立て・未確認を分ける（評価できない欄は空のまま）。
 *  候補はその時の版で固定する。カード・初版・候補の関係・履歴を一括で */
export async function createCompare(env: Env, repo: string, as: string, a: { parent: string; title?: string; criteria?: string; candidates?: { card: string; fact?: string; view?: string; unknown?: string }[]; request_id?: string; note?: string }) {
  const parent = await getCard(env, repo, String(a.parent ?? ''));
  if (!parent) throw new Error(`比べる問いのカード ${a.parent} はありません`);
  if (!mayBranch(as, parent)) throw new Error('比較を書けるのは、メイン・渡辺さん・問いのカードの担当です');
  const criteria = String(a.criteria ?? '').trim();
  if (!criteria) throw new Error('criteria（何を大事にするか）が要ります');
  const cands = a.candidates ?? [];
  if (cands.length < 2) throw new Error('候補は 2 つ以上（candidates: [{card, fact?, view?, unknown?}]）');
  const seen = new Set<string>(), rows: { id: string; rev: number; detail: Record<string, string> }[] = [];
  for (const x of cands) {
    const t = await getCard(env, repo, String(x.card ?? ''));
    if (!t || t.map !== parent.map) throw new Error(`候補のカード ${x.card} はこのマップにありません`);
    if (seen.has(t.id)) throw new Error(`候補 ${t.id} が重なっています`); seen.add(t.id);
    if (RECORD_KINDS.includes(t.kind)) throw new Error(`${CARD_KINDS[t.kind]}のカードは候補にできません`);
    const detail: Record<string, string> = {};
    for (const [k, label] of [['fact', '事実'], ['view', '見立て'], ['unknown', '未確認']]) { const v = String((x as Record<string, unknown>)[k] ?? '').trim(); if (v) detail[k] = fit(v, 'note', label); }
    rows.push({ id: t.id, rev: t.rev, detail });
  }
  const title = (a.title?.trim() ? fit(a.title.trim(), 'note', '比較の名前') : `比較：${parent.title}`).slice(0, 200);
  const body = cleanBody('compare', { criteria, note: a.note });
  const hash = await reqHash({ op: 'compare', parent: parent.id, parent_rev: parent.rev, title, body, rows });
  const prev = await replay(env, repo, 'research_revisions', a.request_id, hash);
  if (prev) return { card: String(prev.card), map: parent.map, rev: Number(prev.rev), replayed: true };
  return await insertRecord(env, repo, as, parent, 'compare', title, body, hash, a.request_id,
    [{ role: 'about', target: parent.id, rev: parent.rev, detail: {} }, ...rows.map(r => ({ role: 'candidate', target: r.id, rev: r.rev, detail: r.detail }))], '比較を残した');
}

/** 判断：問いと比較（の版）を固定し、候補ごとに採用・保留・見送り。複数採用・採用なしも可。
 *  理由は候補ごとに必須、保留・見送りには見直しの条件も。前の判断を変えるときは supersedes で前を指す（前は消さない）。
 *  判断を書いても工程は動かない（工程へは影響評価と承認を通す） */
export async function createDecision(env: Env, repo: string, as: string, a: { parent: string; compare: string; title?: string; why?: string; outcomes?: { card: string; verdict: string; reason?: string; revisit?: string }[]; supersedes?: string; request_id?: string }) {
  const parent = await getCard(env, repo, String(a.parent ?? ''));
  if (!parent) throw new Error(`判断する問いのカード ${a.parent} はありません`);
  if (!canWrite(as)) throw new Error('判断を残せるのはメインと渡辺さんです');
  const cmp = await getCard(env, repo, String(a.compare ?? ''));
  if (!cmp || cmp.kind !== 'compare' || cmp.map !== parent.map) throw new Error(`比較のカード ${a.compare} はこのマップにありません（判断は比較の版を固定して残す）`);
  if (cmp.parent !== parent.id) throw new Error(`比較 ${cmp.id} は問い ${parent.id} の下ではありません`);
  const candRefs = (await env.DB.prepare("SELECT target, target_rev FROM research_refs WHERE repo = ? AND card = ? AND role = 'candidate'").bind(repo, cmp.id).all<{ target: string; target_rev: number }>()).results;
  const cand = new Map(candRefs.map(r => [r.target, r.target_rev]));
  const outs = a.outcomes ?? [];
  if (!outs.length) throw new Error('outcomes（候補ごとの採用・保留・見送り）が要ります。採用なしも、候補ごとに保留か見送りで残す');
  const seen = new Set<string>(), rows: { role: string; target: string; rev: number; detail: Record<string, string> }[] = [];
  for (const o of outs) {
    if (!cand.has(String(o.card))) throw new Error(`${o.card} はこの比較の候補ではありません`);
    if (seen.has(String(o.card))) throw new Error(`候補 ${o.card} が重なっています`); seen.add(String(o.card));
    if (!OUTCOMES[o.verdict]) throw new Error(`verdict は ${Object.entries(OUTCOMES).map(([k, v]) => `${k}＝${v}`).join('・')}`);
    const reason = String(o.reason ?? '').trim(), revisit = String(o.revisit ?? '').trim();
    if (!reason) throw new Error(`${o.card} の理由（reason）が要ります`);
    if (o.verdict !== 'adopt' && !revisit) throw new Error(`${o.card} は${OUTCOMES[o.verdict]}なので、見直しの条件（revisit：いつ・何が分かれば）が要ります`);
    // 採否は、比較で固定した候補の版につける
    rows.push({ role: o.verdict, target: String(o.card), rev: cand.get(String(o.card))!, detail: { reason: fit(reason, 'note', '理由'), ...(revisit ? { revisit: fit(revisit, 'note', '見直しの条件') } : {}) } });
  }
  // 比較した候補は全部、採用・保留・見送りのどれかにする（選ばなかった案が「未検討」なのか「見送り」なのか曖昧にしない）
  const missing = [...cand.keys()].filter(k => !seen.has(k));
  if (missing.length) throw new Error(`比較の候補は全部、採用・保留・見送りのどれかにしてください（まだ：${missing.join('・')}）。見送りや保留にも理由を残す`);
  if (a.supersedes) {
    const p = await getCard(env, repo, String(a.supersedes));
    if (!p || p.kind !== 'decide' || p.map !== parent.map) throw new Error(`前の判断 ${a.supersedes} はこのマップにありません`);
    rows.push({ role: 'supersedes', target: p.id, rev: p.rev, detail: {} });
  }
  rows.unshift({ role: 'about', target: parent.id, rev: parent.rev, detail: {} }, { role: 'compared', target: cmp.id, rev: cmp.rev, detail: {} });
  const title = (a.title?.trim() ? fit(a.title.trim(), 'note', '判断の名前') : `判断：${parent.title}`).slice(0, 200);
  const body = cleanBody('decide', { why: a.why });
  const hash = await reqHash({ op: 'decide', parent: parent.id, title, body, rows });
  const prev = await replay(env, repo, 'research_revisions', a.request_id, hash);
  if (prev) return { card: String(prev.card), map: parent.map, rev: Number(prev.rev), replayed: true };
  return await insertRecord(env, repo, as, parent, 'decide', title, body, hash, a.request_id, rows, '判断を残した（記録だけ。工程は動かさない）');
}

/** 比較・判断のカードと関係を一括で（途中で失敗したら何も残らない） */
async function insertRecord(env: Env, repo: string, as: string, parent: Card, kind: string, title: string, body: CardBody, hash: string, requestId: string | undefined, rows: { role: string; target: string; rev: number; detail: Record<string, string> }[], why: string) {
  for (let tries = 0; ; tries++) {
    const id = await nextCardId(env, repo, parent.map), at = nowIso();
    try {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO research_cards (repo, id, map, parent, kind, title, owner, work, verdict, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(repo, id, parent.map, parent.id, kind, title, null, 'closed', 'none', 1, at, at),
        env.DB.prepare('INSERT INTO research_revisions (repo, card, rev, body, reason, by, at, request_id, req_hash) VALUES (?,?,?,?,?,?,?,?,?)').bind(repo, id, 1, JSON.stringify(body), why, as, at, requestId ?? null, hash),
        ...rows.map(r => env.DB.prepare('INSERT INTO research_refs (repo, card, card_rev, role, target, target_rev, note, by, at, detail) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(repo, id, 1, r.role, r.target, r.rev, null, as, at, Object.keys(r.detail).length ? JSON.stringify(r.detail) : null)),
        logStmt(env, repo, as, 'research:' + parent.map, null, { card: id, parent: parent.id, kind, title }, why),
      ]);
      return { card: id, map: parent.map, rev: 1, replayed: false };
    } catch (e) {
      const again = await replay(env, repo, 'research_revisions', requestId, hash);
      if (again) return { card: String(again.card), map: parent.map, rev: Number(again.rev), replayed: true };
      if (tries < 2 && /UNIQUE|PRIMARY|constraint/i.test(String((e as Error).message))) continue;
      throw e;
    }
  }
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
  const refs = (await env.DB.prepare('SELECT r.id, r.card, r.card_rev, r.role, r.target, r.target_rev, r.note, r.by, r.at, r.detail, r.part FROM research_refs r JOIN research_cards c ON c.repo = r.repo AND c.id = r.card WHERE r.repo = ? AND c.map = ? ORDER BY r.id').bind(repo, id).all<Ref & { detail: string | null }>()).results
    .map(r => ({ ...r, detail: r.detail ? JSON.parse(r.detail as unknown as string) : null })) as Ref[];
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
function refLine(m: Awaited<ReturnType<typeof readMap>>, r: Ref) {
  const t = m.cards.find(x => x.id === r.target);
  const d = r.detail ?? {};
  if (r.role === 'source' && r.target === HUMAN_SOURCE) return `出典（人の確認）：${d.who}・${d.date}：${d.what}${d.scope ? `（範囲：${d.scope}）` : ''}${d.limits ? `（限界：${d.limits}）` : ''}`;
  const head = `${REF_ROLES[r.role]}：${t ? `[${t.id}] ${t.title}` : r.target}${r.target_rev ? `（版 ${r.target_rev}${t && t.rev !== r.target_rev ? `・今は版 ${t.rev}` : ''}）` : ''}`;
  const extra = [r.part ? `効く部分：${r.part}` : r.role === 'reserve' ? '効く部分：（書いていない）' : '', d.fact ? `事実：${d.fact}` : '', d.view ? `見立て：${d.view}` : '', d.unknown ? `未確認：${d.unknown}` : '', d.reason ? `理由：${d.reason}` : '', d.revisit ? `見直しの条件：${d.revisit}` : '', r.note ?? ''].filter(Boolean);
  return head + (extra.length ? `（${extra.join('・')}）` : '');
}
/** 前の判断として置き換えられた判断 */
function superseded(m: Awaited<ReturnType<typeof readMap>>) { return new Set(m.refs.filter(r => r.role === 'supersedes').map(r => r.target)); }
/** カードについての最新の採否（置き換えられていない判断のうち、新しいもの） */
export function latestOutcome(m: Awaited<ReturnType<typeof readMap>>, id: string) {
  const sup = superseded(m), order = new Map(m.cards.map((c, i) => [c.id, i]));
  const xs = m.refs.filter(r => r.target === id && OUTCOMES[r.role] && !sup.has(r.card)).sort((a, b) => (order.get(b.card) ?? 0) - (order.get(a.card) ?? 0));
  return xs[0] ?? null;
}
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
    refs.length ? `関係（このカードから）：\n${refs.map(r => `  - ${refLine(m, r)}`).join('\n')}` : '関係（このカードから）：まだない',
    STANCE_KINDS.includes(c.kind) ? `今の見立て：${STANCES[c.stance ?? 'none']}${c.stance_why ? `（${c.stance_why}）` : ''}${c.stance_next ? `\n次に確かめること：${c.stance_next}` : ''}` : '',
    ...(() => { const ss = standings(m, id); return ss.length ? [`今の見立て（案ごと、有力が先）：\n${ss.map(x => `  - [${x.card.id}] ${x.card.title}：${x.outcome ? `判断 ${OUTCOMES[x.outcome]}（見立て ${STANCES[x.stance]}）` : STANCES[x.stance]}${x.card.stance_why ? `・${x.card.stance_why}` : ''}${x.card.stance_next ? `・次：${x.card.stance_next}` : ''}（支持 ${x.support}・反証 ${x.refute}・留保 ${x.reserve}・済んでいない調べ ${x.open}）`).join('\n')}`] : []; })(),
    // 判断：このカードについての最新の採否（前の判断に置き換えられたものは除く）
    ...(() => { const o = latestOutcome(m, id); return o ? [`判断：${OUTCOMES[o.role]}（[${o.card}]・${o.detail?.reason ?? ''}${o.detail?.revisit ? `・見直しの条件：${o.detail.revisit}` : ''}）`] : []; })(),
    ...(['question', 'idea'].includes(c.kind) ? (() => { const ds = m.cards.filter(x => x.kind === 'decide' && (!c.parent || x.parent === id)); return ds.length ? [`判断の履歴：\n${ds.map(d => `  - [${d.id}] ${d.title}${superseded(m).has(d.id) ? '（置き換え済み）' : ''}${(() => { const ab = m.refs.find(r => r.card === d.id && r.role === 'about'); return ab ? `（照らした問い 版 ${ab.target_rev}）` : ''; })()}：${m.refs.filter(r => r.card === d.id && OUTCOMES[r.role]).map(r => `${m.cards.find(x => x.id === r.target)?.title ?? r.target}＝${OUTCOMES[r.role]}`).join('・')}`).join('\n')}`] : []; })() : []),
    m.refs.some(r => r.target === id && CARD_ROLES.includes(r.role)) ? `このカードを根拠にしている：\n${m.refs.filter(r => r.target === id && CARD_ROLES.includes(r.role)).map(r => `  - [${r.card}] ${m.cards.find(x => x.id === r.card)?.title ?? ''}（${REF_ROLES[r.role]}）`).join('\n')}` : '',
    children.length ? `この先の枝：\n${children.map(x => `  - [${x.id}] ${x.title}（${st(x)}）`).join('\n')}` : 'この先の枝：まだない',
    siblings.length ? `並んでいる枝：\n${siblings.map(x => `  - [${x.id}] ${x.title}（${st(x)}）`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}
