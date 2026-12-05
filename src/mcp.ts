// Claude のコネクタ（MCP、Streamable HTTP）。工程表を読む・自分の状態を書くための入口。合言葉は URL の /mcp/<MCP_TOKEN>。
// 道具は idea_flow ひとつ（action と args）。会話は始めた時点の道具の一覧を使い続けるので、入口の形は変えず、action を足す・替える。
import type { Env } from './types.ts';
import { denied, resolveToken } from './auth.ts';
import { applyProposal, impact, propose, proposalStates, type Change } from './propose.ts';
import { addRef, branch, cardText, CARD_KINDS, createCompare, createDecision, createMap, getCard, listMaps, readCardRev, readMap, setStance, setState, STANCES, updateCard, VERDICTS, WORKS } from './research.ts';
import { REPO_RE } from './gh.ts';
import { addComment, addItem, blockerText, NEEDS, PRIOS, pinProject, checkCard, fit, markPicked, replyIds, answer, ask, awaitingReply, type Comment, listComments, requestStates, DEFAULT_REPO, history, importPlan, interrupt, isMain, KINDS, listQuestions, MAIN_NAMES, markSeen, planView, resume, setItem, setMeta, setProject, STATES, syncGh, THREAD_FIELDS, WAITS } from './plan.ts';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `（道具は idea_flow ひとつ。action="help" でできることを確かめる）
idea-flow は工程表です。プロジェクトごとの目標（完了条件）と、項目（工程）の状態・時期・待っている相手・前提・つながり・終わりの条件を持ちます。GitHub の Issue・PR の状態を写し、PR が開いていれば「レビュー待ち」、終わらせる PR（closes）がマージされれば「済み」と自動で決めます（手で書いた状態は変えずに重ねる）。
- 作業を始める前に action="mine"（args.as にスレッドの名前）で自分の担当を、action="read" で全体かプロジェクトを読む。
- メインのスレッド（as="メイン"）は、項目の追加・時期・つながり・前提・終わりの条件など、すべてを書ける。
- ほかのスレッドが書けるのは、自分の項目の状態・待っている相手・メモ・渡辺さんへのお願い（${THREAD_FIELDS.join('・')}）だけ。工程を足す・日付を変えるのはメインに頼む。
- 書くと履歴に残る（誰が・いつ・前と後）。action="log" で読める。
- 渡辺さんが作業の合間に別の話を差し込んだら、action="interrupt"（pause に止めた項目）で残す。差し込みが済んだら action="resume" で戻る。止めたものを忘れないため。
- 渡辺さんに聞くことは action="ask" で残す（答えは画面かメインから。答えはそのまま決めたことの記録）。判断は「何を決めるか・目的・選択肢と一言・勧めと根拠・影響」の形で書く（足りなければ ask が断る）。マージなどの承認は kind="approve" で、判断と分ける。返事の最後に毎回聞き直さず、action="questions" で答えを見る。
- メインは、渡辺さんから一言届いたら最初に action="today" を読む。渡辺さんが画面で項目に書き込んだもの（返事待ちの依頼）があれば、action="reply" で同じ項目に返事をする（どの依頼かは reply_to に番号）。対応済みにするのは渡辺さん。
- 決めるのは人。状態を「済み」にするのは、終わりの条件を確かめてから。`;

const ACTIONS: Record<string, string> = {
  help: 'できること（action）の一覧',
  read: '工程を読む。args: repo?, project?（プロジェクトの id）, id?（項目の id で中身を全部）',
  mine: '担当の項目（済み・中止を除く）。args: as（スレッドの名前。「渡辺さん」なら渡辺さんの番）, repo?',
  next: '着手候補：始められる（着手条件・先のプロジェクト・つながりが済んだ）予定の項目を、根拠つきで並べる。割り込み（過ぎた期限・3日以内の決まった日）→優先度（高・中・未評価・低）→同じ優先度の中は期限の近さ→済むと動く数→計画の順。args: repo?, project?\n優先度は set の prio（high|mid|low、メインだけ）。評価していないものは「未評価」のまま',
  today: '今日見るもの：判断待ち・レビュー待ち・期限が近い・前提が動いた。args: repo?',
  set: `項目を書き換える。args: as, id, 書く欄（null で消す）, force?（着手条件を満たしていないのに進行中にするときの理由。メインだけ。履歴に残る）, memo?（メモ欄に書く。ほかの欄と一緒でもよい）, note?（履歴に残す理由。ほかの欄が無いときはメモ欄に書く）, repo?。メイン以外は ${THREAD_FIELDS.join('・')} だけ。need（済みに要るもの：impl 実装・verify 検証・accept 受入・goal 目的達成）が実装以外なら、closes のマージで「実装済み」まで。済みにするときは proof（証拠：何で・誰が・いつ確かめたか）も一緒に書く。受入・目的達成は PR の番号だけの証拠では断る`,
  add: '項目を足す（メインだけ）。args: as, project, item（t は必須。id を省くと「プロジェクト-番号」）, note?, repo?',
  project: 'プロジェクトを足す・書き換える（メインだけ）。args: as, id, name?, issue?, goals?（[[文, done|doing|todo, 済ませた PR・証拠?（"#103・#107"。済みにするときは何で済んだかを書く）, 完了の種類?（impl|verify|accept|goal。無ければ実装。受入・目的達成は PR の番号だけでは済みにできない）]]）, ord?, after?（このプロジェクトの前に済ませるプロジェクトの id の並び。工程の流れで同じ系統につながる。輪になると断る。[] で外す）, entry?（着手条件。goals と同じ形 [[文, done|todo]]。満たすまで項目を進行中にできない。[] で外す）, note?, repo?',
  pin: 'プロジェクトのピン（渡辺さんが決めたときだけ。メインが代わりに書く）。args: as, id, pin（main＝主要：着手候補で、これとこれの前に済ませるものを先に。1つだけで、新しく付けると前の主要は外れる／stop＝今は意図的に止める：着手候補に出さず、進行中にするのを断る／null＝外す）, why?（理由）, repo?',
  impact: '影響評価（書かない）：工程を変える前に、変える中身を重ねて「変える前と後」を比べる（着手候補・止まり・プロジェクトの状態と系統・日付のぶつかり）。args: changes（[{op:"set", id, patch} | {op:"add", project, item} | {op:"project", id, patch} | {op:"drop_project", id, why（渡辺さんがいつ消すと決めたか）}]）, repo?',
  propose: '起案（メインだけ）：工程を変える提案を、影響評価をつけて渡辺さんへ承認依頼で出す。差し込みの振り分け・日付や順番の入れ替え・つながりや着手条件の変更など、進行中の工程に響く変更はこれを通す。args: as, t（何を変えるか一言）, changes（impact と同じ）, why?（なぜ変えるか）, item?（もとの差し込みなど）, repo?',
  apply: '反映（メインだけ）：承認された提案を工程に書く。承認のあとに工程が動いて影響が変わっていたら書かずに断る（出し直す）。args: as, id（質問の番号）, approved?（チャットで承認をもらったとき、いつ・どう言われたか。答えの記録と反映を一度に）, repo?\nPR のマージの承認依頼は、PR がマージされると自動で「承認済み」になる（書き戻さなくてよい）',
  research: '研究マップの一覧（工程表とは別。ひとつの問いを枝分かれさせて調べ、根拠をたどる）。args: project?, repo?',
  research_read: '研究を読む：map（研究 ID）か card（カード ID）を指定。道筋（起点→今のカード）・種類ごとの欄（観測結果・見つかったことが無ければ未確認）・関係（出典・支持/反証の根拠・留保・工程）・このカードを根拠にしているカード・この先の枝・並んでいる枝。曖昧な名前では読まない。当時の版は card と rev で。args: map? | card?, rev?, repo?',
  research_map: 'マップを始める（メイン）：マップ・起点のカード・最初の版を一括で保存。起点は既定で問い（旧来の研究）。アイデアから始めるときは root.kind="idea"（案）。args: as, project（工程グループ）, title, root: {title（起点の1行。原文は版 1 に残る）, kind?（question|idea）, q?・scope?（問いのとき）, desc?（案のとき）, aim?（目的へのつながり）, note?, owner?}, request_id（送り直しの照合。同じ ID・同じ中身は最初の結果、違う中身は断る）, id?, repo?',
  research_branch: '枝を立てる：親のカード ID から子カードを足す。kind は必ず明示（idea＝案・question＝問い・fact＝観測・事実・hypothesis＝仮説・survey＝調査・verify＝検証。あとから変えない。調査から仮説が生まれたら子カードを足す）。欄は種類ごと：idea{desc} question{q,scope} fact{value,target,cond,unit,source,interp} hypothesis{claim,support_if,refute_if} survey{sources,found,unknown} verify{target,steps,data,criteria,observed,run}、どれにも fork（分かれた理由：話が逸れたとき1行）・aim（目的へのつながり。分からなければ「まだ不明」）・note を付けられる。ほかの枝は変わらない。書けるのはメイン・渡辺さん・親の担当。同じ request_id・同じ内容の送り直しは最初のカード ID と版を返し、内容が違えば競合。args: as, parent, kind, title, （欄）, owner?, request_id, repo?',
  research_ref: '関係をつなぐ（枝分かれの親子とは別）：role=source（出典：URL か #番号。人が確かめたことは target="human" と seen:{who, date, what, scope?, limits?}）/ support（支持の根拠）・refute（反証の根拠）・reserve（留保）：この研究のカード ID（その時の版を控える。part に仮説のどの部分に効くか）/ continues（検証の続き：前の検証のカード。根拠の強さとは別）/ plan（工程の項目 ID）。note に出典の箇所やメモ。args: as, card, role?, target, part?, seen?, note?, request_id, repo?',
  research_update: 'カードを直す（版を足す。初版は残る）：expected_rev（直す前に読んだ版）が今の版と違えば上書きせず断る。欄は差分で（空文字で消す）、title も直せる。reason（変更理由）必須。種類と親は変えない。args: as, card, expected_rev, reason, title?, （欄）, request_id, repo?',
  research_state: '作業の状態・判定を変える（版は足さない）：work（todo＝未着手・doing＝調査中・result＝結果あり・closed＝終了）、verdict（none・support・partial・refute・hold）。判定を変えるときは reason 必須。実行の失敗を反証にしない。args: as, card, work?, verdict?, reason?, repo?',
  research_stance: '案・仮説の「今の見立て」を変える（正式な判断の前の途中の重みづけ。版は足さず、履歴に前と後）：stance＝strong（有力：今のところ妥当）・consider（採用を検討：並行して調査）・more（追加調査が必要）・weak（根拠不足：見送り候補）・none（まだ見ていない）。none 以外は why（なぜそう見るか）必須、next に次に確かめること。親のカードを research_read すると、案ごとの見立てが有力の順に並ぶ。args: as, card, stance, why?, next?, repo?',
  research_compare: '比較を残す：同じ問い（parent）の下の候補を同じ基準で並べる。候補はその時の版で固定。候補ごとに fact（事実）・view（見立て）・unknown（未確認）を分ける（評価できない欄は空のまま）。args: as, parent, criteria, candidates:[{card, fact?, view?, unknown?}]（2 つ以上）, title?, note?, request_id, repo?',
  research_decide: '判断を残す（メイン・渡辺さん。記録だけで工程は動かない）：問い（parent）と比較（compare）の版を固定し、候補ごとに adopt（採用）・hold（保留）・drop（見送り）。比較の候補は全部、どれかにする（選ばなかった案を未検討のまま残さない）。問いの版も固定する。複数採用・採用なしも可。reason は候補ごとに必須、保留・見送りは revisit（見直しの条件：いつ・何が分かれば）も必須。結論を変えるときは supersedes に前の判断（前は消さない）。args: as, parent, compare, outcomes:[{card, verdict, reason, revisit?}], why?, supersedes?, title?, request_id, repo?',
  meta: '品質項目（qa）・層（layers）を書き換える（メインだけ）。args: as, key, data, note?, repo?',
  import: '工程をまとめて入れ直す（メインだけ。最初の取り込み用。前のものは履歴に残る）。args: as, projects, qa?, layers?, repo?',
  interrupt: '差し込み（作業の合間に入った話）を残す（メインだけ）。args: as, t, note?, kind?, pause?（止めた項目の id。中断にして、何のために止めたかを残す）, repo?',
  resume: '中断した項目を前の状態に戻す（メインだけ）。args: as, id, repo?',
  ask: '渡辺さんへの質問を残す（同じ質問が答え待ちなら増やさない）。種類 kind：decide（判断。方針・採否を決める。既定）／approve（承認。マージ・公開など、用意したものを進めてよいかの確認。選択肢は「承認する／待つ」、why に確かめたこと（CI など）。カードの形は要らない。PR のマージの承認は prs にその PR の番号（[798]）を書く。prs の PR がすべてマージされたら自動で承認済み。文の #番号は参照として扱い、自動では閉じない）。判断の形をそろえる決まり：q（何を決めるか、短く）, why（判断の目的・なぜ今か）, impact（判断による影響）は必ず。options（選択肢、4つまで）が 2 つ以上なら notes?（選択肢ごとの一言、同じ数）, rec（勧め：選択肢のどれか、無ければ「なし」）, rec_why（勧めの根拠）も。args: as, q, kind?, prs?（承認依頼でマージを承認する PR の番号）, why, impact, options?, notes?, rec?, rec_why?, item?, repo?',
  questions: '質問：答え待ちと、答え（メインが読むと「読んだ」にする）。args: as?, repo?',
  answer: '渡辺さんの答えを書く（メインが会話で聞いた答えを残すとき）。args: as, id, answer, replace?（もう答えがある質問の答えを変えるときだけ true。無ければ、違う答えは断る）, repo?',
  comments: '項目への書き込み（依頼には番号と状態：返事待ち／返事あり・要確認／対応済み）。args: id?（項目の id。省くと返事待ちだけ）, repo?',
  reply: '項目に書き込む・返事をする（渡辺さんの依頼への返事）。args: as, id（項目の id）, text, reply_to?（依頼の番号。まとめて返すときは [12, 13]。返事待ちが 1 件なら省いてよく、2 件以上なら必ず入れる）, repo?。返事すると依頼は「返事あり・要確認」になり、渡辺さんが確認して対応済みにする',
  log: '書き換えの履歴。args: id?（項目の id）, limit?, repo?',
  sync: 'GitHub の Issue・PR を今すぐ読み直す（ふだんは読むときに10分ごと）。args: repo?',
  fields: '項目の欄と、状態・種類・待っている相手の言葉の一覧',
};
const ENTRY = {
  name: 'idea_flow',
  description: 'idea-flow（工程表）のひとつの入口。action と args を渡す。作業の前に action="mine"（as にスレッドの名前）か action="read"。書くのは action="set"（ほかのスレッドは自分の状態・メモだけ）。action="help" でできることを確かめる。',
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string', description: Object.keys(ACTIONS).join(' / ') }, args: { type: 'object', description: 'action ごとの中身（help で確かめる）' } },
    required: ['action'], additionalProperties: false,
  },
};

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> };
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const err = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

type View = Awaited<ReturnType<typeof planView>>;
type VItem = View['items'][number];
const md = (d?: string) => d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '';
const when = (x: VItem) => x.mile ? md(x.mile) : x.from ? (x.to && x.to !== x.from ? `${md(x.from)}〜${md(x.to)}` : md(x.from)) : x.later ? '来年・未定' : '時期なし';
const st = (x: VItem) => `${STATES[x.eff] ?? x.eff}${x.eff !== x.s ? `（自動：${x.why}。手の状態は ${STATES[x.s]}）` : ''}`;
const qline = (q: View['questions'][number]) => `- ${q.kind === 'approve' ? '承認 ' : ''}Q${q.id}${q.item ? ` [${q.item}]` : ''} ${q.q}${q.options.length ? `（${q.options.join('／')}${q.rec ? `・勧め ${q.rec}` : ''}）` : ''}${q.hold_until && !q.answer ? `［保留・再確認 ${q.hold_until}］` : ''}${q.prs?.length && !q.answer ? `［#${q.prs.join('・#')} のマージで閉じる］` : ''}${q.proposal ? (q.applied_at ? '［提案・反映済み］' : q.answer && /^承認/.test(q.answer) ? '［提案・承認済み・未反映 → action="apply"］' : '［提案］') : ''}　聞いた ${q.asked_by}・${q.asked_at.slice(5, 16).replace('T', ' ')} UTC${q.answer ? `\n    答え：${q.answer}（${q.answered_at!.slice(5, 16).replace('T', ' ')} UTC）` : ''}`;
const line = (x: VItem) => `- [${x.id}] ${x.t}　${st(x)}・${when(x)}${x.kind ? `・${KINDS[x.kind]}` : ''}${x.owner ? `・担当 ${x.owner}` : ''}${x.ref ? `・${x.ref}` : ''}${x.wait && x.eff !== 'done' ? `\n    待っている：${WAITS[x.wait[0]]}（${x.wait[1]}）` : ''}${x.ask && x.eff !== 'done' ? `\n    お願い：${x.ask}` : ''}${x.merged?.length ? `\n    PR #${x.merged.join('・#')} がマージされた（項目を書いたあと）` : ''}${x.eff === 'plan' && x.actor?.who === 'me' && x.blockers?.length ? `\n    渡辺さんの判断：${x.blockers.filter(b => b.next.who === 'me').map(b => `${b.why} → ${b.next.how}`).join('、')}` : ''}${['plan', 'wait', 'judge'].includes(x.eff) && x.blockers?.some(b => b.kind === 'dep' || b.kind === 'dep_stop') ? `\n    始められない：${x.blockers.filter(b => b.kind === 'dep' || b.kind === 'dep_stop').map(blockerText).join('、')}` : ''}${x.paused ? `\n    中断：${x.paused.why ?? ''}${x.paused.for ? `（[${x.paused.for}]）` : ''}` : ''}`;

function detail(v: View, x: VItem) {
  const p = v.projects.find(q => q.id === x.project);
  const deps = (x.deps ?? []).map(d => v.items.find(y => y.id === d)).filter(Boolean) as VItem[];
  const blocks = v.items.filter(y => (y.deps ?? []).includes(x.id));
  const out = [`[${x.id}] ${x.t}`, `プロジェクト：${p?.name ?? x.project}`, `状態：${st(x)}`, `時期：${when(x)}${x.due ? `（期限 ${md(x.due)}）` : ''}`];
  if (x.kind) out.push(`種類：${KINDS[x.kind]}`);
  if (x.owner) out.push(`担当：${x.owner}`);
  out.push(`優先度：${x.prio ? PRIOS[x.prio] : '未評価'}`);
  if (x.ref) out.push(`関係：${x.ref}`);
  if (x.closes?.length) out.push(`終わらせる PR：#${x.closes.join('・#')}`);
  out.push(`済みに要るもの：${NEEDS[x.need ?? 'impl']}${!x.need || x.need === 'impl' ? '（closes の PR のマージで済み）' : '（PR のマージでは「実装済み」まで。証拠を proof に書いて済みにする）'}`);
  if (x.proof) out.push(`証拠：${x.proof}`);
  if (x.pr) out.push(`PR：作った ${md(x.pr[0])}${x.pr[1] ? `・マージ ${md(x.pr[1])}` : ''}`);
  if (x.wait) out.push(`待っている相手：${WAITS[x.wait[0]]}（${x.wait[1]}）`);
  if (!['done', 'stop'].includes(x.eff)) out.push(`次に動く：${x.actor.label}（${x.actor.how}）`);
  if (x.ball) out.push(`渡辺さんの番：${x.ask ?? ''}`);
  if (x.blockers.length && !['done', 'stop'].includes(x.eff)) out.push('まだ始められない理由：', ...x.blockers.map(b => `  ⛔ ${b.why}`));
  if (x.fin) out.push(`終わりの目印：${x.fin}`);
  if (x.prem?.length) out.push('前提：', ...x.prem.map(q => `  ${q.moved ? (q.asked ? '↻ ' : '⚠ ') : '・'}${q.t}${q.note ? `（${q.note}）` : ''}`));
  if (deps.length) out.push('待っている工程：', ...deps.map(d => `  ← [${d.id}] ${d.t}（${STATES[d.eff]}）`));
  if (blocks.length) out.push('これが済むと動く：', ...blocks.map(d => `  → [${d.id}] ${d.t}`));
  if (x.qa?.length) out.push(`品質確認：${x.qa.map(q => `${q[0]} ${q[1]}`).join('・')}`);
  if (x.note) out.push(`メモ：${x.note}`);
  if (x.body) out.push(`全文：\n${x.body}`);
  const issues = [...new Set([...String(x.ref ?? '').matchAll(/#(\d+)/g)].map(m => Number(m[1])))].map(n => v.gh[n]).filter(Boolean);
  for (const g of issues) out.push(`#${g.n} ${g.pr ? 'PR' : 'Issue'}「${g.title}」${g.merged_at ? 'マージ済み' : g.state === 'open' ? (g.draft ? '開いている（下書き）' : '開いている') : '閉じた'}${g.tasks.length ? `・小タスク ${g.tasks.filter(t => t[0]).length}/${g.tasks.length}` : ''}`);
  return out.join('\n');
}

async function callEntry(env: Env, action: string, a: Record<string, unknown>) {
  const repo = String(a.repo ?? DEFAULT_REPO);
  if (!REPO_RE.test(repo)) return text('repo は owner/name', true);
  const as = String(a.as ?? '');
  const no = denied(env.AUTH, action, as, repo);
  if (no) return text(no, true);
  const note = a.note ? fit(String(a.note), 'note', 'note') : undefined;
  switch (action) {
    case 'help':
      return text('idea_flow の action（args は JSON のオブジェクト）\n' + Object.entries(ACTIONS).map(([k, v]) => `- ${k}：${v}`).join('\n') + `\nメインの名前：${MAIN_NAMES.join('・')}`);
    case 'fields':
      return text([
        '項目の欄：t 題 / s 状態 / kind 種類 / owner 担当のスレッド / from・to 時期（YYYY-MM-DD）/ mile 決まった日 / due 期限 / ref 関係する #番号 / closes これで済む PR の番号の並び / wait [種類, 相手] / ask 渡辺さんへのお願い / ball 渡辺さんの番（now・any・date・after）/ deps 待っている項目の id の並び / prem 前提 [{t, moved?, asked?, note?}] / fin 終わりの目印 / qa [[品質項目, 合格|未確認|不合格]] / later 来年・未定 / note メモ（set では memo で書く）/ pr [作った日, マージした日]（書かなければ GitHub から）',
        `状態：${Object.entries(STATES).map(([k, v]) => `${k}=${v}`).join('・')}`,
        `済みに要るもの need：${Object.entries(NEEDS).map(([k, v]) => `${k}=${v}`).join('・')}（無ければ実装。実装以外は closes のマージで「実装済み」まで。proof（証拠）を書いて済みにする。受入・目的達成は PR の番号だけでは断る）`,
        `種類：${Object.entries(KINDS).map(([k, v]) => `${k}=${v}`).join('・')}`,
        `待っている相手：${Object.entries(WAITS).map(([k, v]) => `${k}=${v}`).join('・')}`,
      ].join('\n'));
    case 'read': {
      const v = await planView(env, repo);
      if (!v.projects.length) return text(`${repo} には、まだ工程がありません。`);
      if (a.id) { const x = v.items.find(y => y.id === String(a.id)); return x ? text(detail(v, x)) : text(`項目 ${a.id} はありません`, true); }
      const ps = a.project ? v.projects.filter(p => p.id === String(a.project)) : v.projects;
      if (!ps.length) return text(`プロジェクト ${a.project} はありません（${v.projects.map(p => p.id).join('・')}）`, true);
      const out = [`${repo} の工程（${v.today}・GitHub を読んだ ${v.synced_at ? v.synced_at.slice(0, 16).replace('T', ' ') + ' UTC' : 'まだ'}）`];
      for (const p of ps) {
        const its = v.items.filter(x => x.project === p.id);
        const open = its.filter(x => !['done', 'stop'].includes(x.eff));
        const mark = (g: readonly [string, string, ...unknown[]]) => g[1] === 'done' ? '✓' : g[1] === 'doing' ? '◐' : '○';
        out.push('', `■ ${p.pin === 'main' ? '📌主要 ' : p.pin === 'stop' ? '⏸止めている ' : ''}${p.name}（${p.id}）${p.issue ? `　${p.issue}` : ''}`, ...(p.entry ?? []).map(g => `  着手条件 ${mark(g)} ${g[0]}${g[2] ? `（${g[2]}）` : ''}`), ...p.goals.map(g => `  ${mark(g)} ${g[0]}${g[3] && g[3] !== 'impl' ? `［${NEEDS[g[3]]}］` : ''}${g[2] ? `（${g[2]}）` : ''}`));
        if (p.blockers.length && !p.done) out.push(`  ⛔ まだ始められない：${p.blockers.map(blockerText).join('、')}`);
        out.push(...(a.project ? its : open).map(line));
        if (!a.project && its.length > open.length) out.push(`  （済み・中止 ${its.length - open.length} 件は project を指定すると出る）`);
      }
      return text(out.join('\n'));
    }
    case 'next': {
      const v = await planView(env, repo);
      const cs = v.candidates.filter(c => !a.project || v.items.find(x => x.id === c.id)?.project === String(a.project));
      if (!cs.length) return text('いま始められる予定の項目はありません（止まっているものは read の ⛔ で見る）。');
      const blocked = v.items.filter(x => x.eff === 'plan' && x.project !== 'inbox' && x.blockers.length && (!a.project || x.project === String(a.project)));
      return text([`着手候補（${cs.length}）`, ...cs.map((c, i) => { const x = v.items.find(y => y.id === c.id)!; return `${i + 1}. [${x.id}] ${x.t}（${v.projects.find(p => p.id === x.project)?.name ?? x.project}）\n    根拠：${c.why.join('・')}`; }),
        ...(blocked.length ? ['', `まだ始められない予定（${blocked.length}）`, ...blocked.map(x => `- [${x.id}] ${x.t}：${x.blockers.map(b => b.why).join('、')}`)] : [])].join('\n'));
    }
    case 'mine': {
      if (!as) return text('args.as にスレッドの名前（「渡辺さん」なら渡辺さんの番）', true);
      const v = await planView(env, repo);
      const live = v.items.filter(x => !['done', 'stop'].includes(x.eff));
      // 渡辺さんの番＝次に動くのが渡辺さん（画面の対応一覧と同じ決め方：判断待ち・人の判断・実機・ボール）
      const xs = as === '渡辺さん' ? live.filter(x => x.actor.who === 'me') : live.filter(x => x.owner === as);
      if (!xs.length) return text(`${as} の担当で、済んでいない項目はありません。`);
      return text(`${as} の担当（${xs.length}）\n` + xs.map(line).join('\n'));
    }
    case 'today': {
      const v = await planView(env, repo);
      const live = v.items.filter(x => !['done', 'stop'].includes(x.eff));
      const soon = (d?: string) => !!d && d <= new Date(Date.parse(v.today) + 3 * 864e5).toISOString().slice(0, 10);
      const groups: [string, VItem[]][] = [
        ['判断待ち（人）', live.filter(x => x.eff === 'judge' || x.wait?.[0] === 'human')],
        // 始める日が来たのに、渡辺さんにしか外せない理由（中止された前工程・止めるピン）で止まっている予定。理由と次の対応はサーバーの判定のまま
        ['着手に必要な判断（渡辺さん）', live.filter(x => x.eff === 'plan' && x.actor.who === 'me' && x.blockers.length)],
        ['レビュー待ち（PR が開いている）', live.filter(x => x.eff === 'review')],
        // 実装済み（rel-3）：PR はマージされたが、済みには検証・受入・目的達成の証拠が要る
        ['実装済み・済みには証拠が要る', live.filter(x => x.eff === 'impl')],
        ['3日以内に日付・期限', live.filter(x => soon(x.mile) || soon(x.due) || (x.to && soon(x.to) && x.eff !== 'plan'))],
        ['前提が動いた（確かめ直し）', live.filter(x => (x.prem ?? []).some(q => q.moved && !q.asked))],
        ['PR がマージされたのに、項目が動いていない（状態を見直す）', live.filter(x => x.merged?.length)],
        ['中断している（差し込みのため止めた）', live.filter(x => x.eff === 'hold')],
        ['差し込み（まだ振り分けていない）', live.filter(x => x.project === 'inbox')],
      ];
      const qs = v.questions;
      const open = qs.filter(q => !q.answered_at), fresh = qs.filter(q => q.answered_at && !q.seen_at);
      const out = groups.filter(([, xs]) => xs.length).map(([h, xs]) => `■ ${h}（${xs.length}）\n${xs.map(line).join('\n')}`);
      const wait = [...awaitingReply(v.comments)];
      // メインが読んだ印（画面の「メイン未確認」が「返事待ち」に変わる）
      await markPicked(env, repo, wait.flatMap(([, cs]) => cs.map(c => c.id)));
      if (wait.length) out.unshift(`■ 渡辺さんからの書き込み（返事待ち、${wait.length}）\n${wait.map(([id, cs]) => { const x = v.items.find(y => y.id === id); return `- [${id}] ${x?.t ?? ''}\n${cs.map(c => `    依頼 ${c.id}・渡辺さん（${c.at.slice(5, 16).replace('T', ' ')} UTC）：${c.text}`).join('\n')}`; }).join('\n')}\n（action="reply" で返事。reply_to に依頼の番号を入れると、その依頼だけへの返事になる）`);
      const ps = await proposalStates(env, repo);
      const pq = (st: string) => ps.filter(p => p.state === st).map(p => ({ p, q: qs.find(q => q.id === p.id) })).filter(x => x.q);
      const fix = [...pq('stale'), ...pq('failed')];
      if (fix.length) out.unshift(`■ 出し直しが要る提案（${fix.length}）\n${fix.map(({ p, q }) => `${qline(q!)}\n    ${p.state === 'stale' ? '再提示が必要' : '反映に失敗'}：${p.note}`).join('\n')}\n（今の影響を見て action="propose" で出し直す）`);
      const toApply = pq('approved').map(x => x.q!);
      if (toApply.length) out.unshift(`■ 承認された提案（まだ反映していない、${toApply.length}）\n${toApply.map(qline).join('\n')}\n（action="apply" で反映）`);
      if (fresh.length) out.unshift(`■ 渡辺さんの答え（まだ読んでいない、${fresh.length}）\n${fresh.map(qline).join('\n')}\n（action="questions" を as="メイン" で読むと「読んだ」になる）`);
      if (open.length) out.push(`■ 渡辺さんへの質問（答え待ち、${open.length}）\n${open.map(qline).join('\n')}`);
      return text(out.length ? out.join('\n\n') : '今日見るものはありません。');
    }
    case 'set': {
      const id = String(a.id ?? '');
      const patch = { ...a } as Record<string, unknown>;
      for (const k of ['as', 'id', 'note', 'memo', 'repo', 'force']) delete patch[k];
      // メモ欄は memo で書く（12/1：note は「履歴に残す理由」なので、ほかの欄と一緒だとメモ欄を直せなかった）
      if (a.memo !== undefined) patch.note = a.memo;
      else if (a.note !== undefined && Object.keys(patch).length === 0) patch.note = a.note; // メモだけを書くとき（前からの書き方）
      if (!Object.keys(patch).length) return text('書く欄がありません', true);
      const it = await setItem(env, repo, as, id, patch, note, { force: a.force ? String(a.force) : undefined });
      return text(`書きました：[${it.id}] ${it.t}（${Object.keys(patch).join('・')}）`);
    }
    case 'add': {
      const it = await addItem(env, repo, as, String(a.project ?? ''), (a.item ?? {}) as Record<string, unknown>, note);
      return text(`足しました：[${it.id}] ${it.t}`);
    }
    case 'project': {
      const patch = { ...a } as Record<string, unknown>;
      for (const k of ['as', 'id', 'note', 'repo']) delete patch[k];
      const p = await setProject(env, repo, as, String(a.id ?? ''), patch, note);
      return text(`書きました：プロジェクト ${p.id}`);
    }
    case 'pin': {
      const pin = a.pin == null || a.pin === '' ? null : String(a.pin) as 'main' | 'stop';
      await pinProject(env, repo, as, String(a.id ?? ''), pin, a.why ? String(a.why) : undefined);
      return text(`${pin === 'main' ? '主要にしました' : pin === 'stop' ? '止めました' : 'ピンを外しました'}：プロジェクト ${a.id}`);
    }
    case 'impact': {
      const im = await impact(env, repo, (a.changes ?? []) as Change[]);
      return text(im.text);
    }
    case 'propose': {
      const r = await propose(env, repo, as, String(a.t ?? ''), (a.changes ?? []) as Change[], { why: a.why ? String(a.why) : undefined, item: a.item ? String(a.item) : undefined });
      return text(`提案を出しました（Q${r.id}、承認待ち）。承認されたら action="apply" id=${r.id}\n\n${r.impact.text}`);
    }
    case 'apply': {
      const r = await applyProposal(env, repo, as, Number(a.id), a.approved ? String(a.approved) : undefined);
      return text(r.replayed ? `Q${a.id} はもう反映しています（${String(r.at).slice(0, 16)}）。二重には書いていません` : `反映しました：Q${a.id}（${r.changes} 件。全件そろって書いた）`);
    }
    case 'research': {
      const ms = await listMaps(env, repo, a.project ? String(a.project) : undefined);
      return text(ms.length ? `研究（${ms.length}）\n${ms.map(m => `- [${m.id}] ${m.title}（工程グループ ${m.project}・カード ${m.cards}・起点 ${m.root}）`).join('\n')}` : '研究はまだありません。');
    }
    case 'research_read': {
      const cardId = a.card ? String(a.card) : '';
      const mapId = a.map ? String(a.map) : cardId ? (await getCard(env, repo, cardId))?.map : undefined;
      if (!mapId) return text(cardId ? `カード ${cardId} はありません` : 'map か card（ID）を指定してください', true);
      const m = await readMap(env, repo, mapId);
      if (cardId && a.rev != null) {
        // 当時の版で読む（判断の根拠は当時の版で開ける）
        const v = await readCardRev(env, repo, cardId, Number(a.rev));
        return text([`[${v.id}] ${v.title}（${CARD_KINDS[v.kind]}・版 ${v.rev}${v.rev !== v.current ? `・今は版 ${v.current}` : ''}・${v.by ?? ''} ${v.at.slice(0, 16)}${v.reason ? `・${v.reason}` : ''}）`, ...Object.entries(v.body).map(([k, x]) => `${k}：${x}`)].join('\n'));
      }
      if (cardId) return text(cardText(m, cardId));
      const tree = (pid: string | null, d: number): string[] => m.cards.filter(c => c.parent === pid).flatMap(c => [`${'  '.repeat(d)}- [${c.id}] ${c.title}（${CARD_KINDS[c.kind]}・${WORKS[c.work]}・${VERDICTS[c.verdict]}${c.owner ? `・担当 ${c.owner}` : ''}）`, ...tree(c.id, d + 1)]);
      return text([`研究「${m.map.title}」（${m.map.id}・工程グループ ${m.map.project}）`, ...tree(null, 0), '', 'カードは action="research_read" の card で（道筋・根拠・工程）'].join('\n'));
    }
    case 'research_map': {
      const r = await createMap(env, repo, as, { project: String(a.project ?? ''), title: String(a.title ?? ''), root: (a.root ?? {}) as never, request_id: a.request_id ? String(a.request_id) : undefined, id: a.id ? String(a.id) : undefined });
      return text(`${r.replayed ? '同じ送り直しなので、最初の研究を返します' : '研究を始めました'}：${r.map}（起点 ${r.card}）`);
    }
    case 'research_branch': {
      const r = await branch(env, repo, as, { ...a, parent: String(a.parent ?? ''), title: String(a.title ?? ''), request_id: a.request_id ? String(a.request_id) : undefined } as never);
      return text(`${r.replayed ? '同じ送り直しなので、最初の枝を返します' : '枝を立てました'}：${r.card}`);
    }
    case 'research_update': {
      const r = await updateCard(env, repo, as, a as never);
      return text(`${r.replayed ? '同じ送り直しなので、最初の結果を返します' : '版を足しました'}：${r.card} 版 ${r.rev}`);
    }
    case 'research_state': {
      const r = await setState(env, repo, as, a as never);
      return text(r.changed ? `${r.card}：作業 ${WORKS[r.work]}・判定 ${VERDICTS[r.verdict]}` : `${r.card} は変わりません（作業 ${WORKS[r.work]}・判定 ${VERDICTS[r.verdict]}）`);
    }
    case 'research_stance': {
      const r = await setStance(env, repo, as, a as never);
      return text(r.changed ? `${r.card}：今の見立てを「${STANCES[r.stance]}」に（履歴に前と後が残る）` : `${r.card} の見立ては変わりません（${STANCES[r.stance]}）`);
    }
    case 'research_compare': {
      const r = await createCompare(env, repo, as, a as never);
      return text(`${r.replayed ? '同じ送り直しなので、最初の比較を返します' : '比較を残しました'}：${r.card}`);
    }
    case 'research_decide': {
      const r = await createDecision(env, repo, as, a as never);
      return text(`${r.replayed ? '同じ送り直しなので、最初の判断を返します' : '判断を残しました（記録だけ。工程は動かしていません。工程に反映するなら action="propose"）'}：${r.card}`);
    }
    case 'research_ref': {
      const r = await addRef(env, repo, as, { card: String(a.card ?? ''), role: a.role ? String(a.role) : undefined, target: String(a.target ?? ''), note: a.note ? String(a.note) : undefined, part: a.part ? String(a.part) : undefined, seen: (a.seen ?? undefined) as never, request_id: a.request_id ? String(a.request_id) : undefined });
      return text(`${r.replayed ? '同じ送り直しなので、最初のリンクを返します' : 'リンクを足しました'}（${r.id}）`);
    }
    case 'meta':
      await setMeta(env, repo, as, String(a.key ?? ''), a.data, note);
      return text(`書きました：${a.key}`);
    case 'import': {
      const r = await importPlan(env, repo, as, a as never);
      return text(`取り込みました：プロジェクト ${r.projects}・項目 ${r.items}`);
    }
    case 'interrupt': {
      if (!isMain(as)) return text('差し込みを書けるのはメインだけです', true);
      const it = await interrupt(env, repo, as, String(a.t ?? ''), { note: a.note ? String(a.note) : undefined, pause: a.pause ? String(a.pause) : undefined, kind: a.kind ? String(a.kind) : undefined });
      return text(`差し込みを残しました：[${it.id}] ${it.t}${a.pause ? `。[${a.pause}] は中断にしました（済んだら action="resume"）` : ''}`);
    }
    case 'resume': {
      if (!isMain(as)) return text('中断から戻せるのはメインだけです', true);
      const it = await resume(env, repo, as, String(a.id ?? ''));
      return text(`戻しました：[${it.id}] ${it.t}（${STATES[it.s]}）`);
    }
    case 'ask': {
      const options = Array.isArray(a.options) ? (a.options as unknown[]).map(String) : [];
      const card = { why: a.why != null ? String(a.why) : undefined, notes: Array.isArray(a.notes) ? (a.notes as unknown[]).map(String) : undefined, rec: a.rec != null ? String(a.rec) : undefined, rec_why: a.rec_why != null ? String(a.rec_why) : undefined, impact: a.impact != null ? String(a.impact) : undefined, kind: a.kind === 'approve' ? 'approve' as const : 'decide' as const };
      // AI が質問を書くときの決まり：目的・選択肢・勧めと根拠・影響をそろえる（足りなければ足りない欄を返す）
      checkCard(options, card);
      const r = await ask(env, repo, as, String(a.q ?? ''), { item: a.item ? String(a.item) : undefined, options, prs: a.prs, ...card });
      // 承認依頼で prs が無く、文に #番号があるとき：マージの承認なら prs に書く（文の番号は参照として扱い、マージでは閉じない）
      const hint = !r.dup && card.kind === 'approve' && a.prs == null && /#\d/.test(String(a.q ?? '')) ? '\nprs が無いので、PR のマージでは自動で閉じません（文の #番号は参照として扱う）。PR のマージの承認なら、prs に番号を付けて聞き直してください。' : '';
      return text(r.dup ? `同じ質問が答え待ちです（Q${r.id}）。増やしていません。` : `質問を残しました（Q${r.id}）。答えは action="questions" で。${hint}`);
    }
    case 'questions': {
      const qs = await listQuestions(env, repo);
      if (isMain(as)) await markSeen(env, repo);
      const open = qs.filter(q => !q.answered_at), done = qs.filter(q => q.answered_at);
      return text([`答え待ち（${open.length}）`, ...open.map(qline), '', `答え（新しい順）`, ...done.slice(0, 15).map(qline)].join('\n'));
    }
    case 'answer': {
      if (!isMain(as)) return text('答えを書けるのはメインだけです（渡辺さんは画面から）', true);
      await answer(env, repo, Number(a.id), String(a.answer ?? ''), '渡辺さん（メインが書いた）', { replace: a.replace === true });
      return text(`答えを残しました（Q${a.id}）`);
    }
    case 'comments': {
      const cs = await listComments(env, repo);
      const st = new Map(requestStates(cs).map(r => [r.c.id, r.st]));
      const SL = { wait: '返事待ち', check: '返事あり・要確認', done: '対応済み' } as const;
      const line = (c: Comment) => `${c.at.slice(5, 16).replace('T', ' ')} UTC ${c.by}${st.has(c.id) ? `（依頼 ${c.id}・${SL[st.get(c.id)!]}）` : (c.to?.length || c.reply_to) ? `（依頼 ${(c.to?.length ? c.to : [c.reply_to]).join('・')} への返事）` : ''}：${c.text}`;
      if (a.id) { const xs = cs.filter(c => c.item === String(a.id)); await markPicked(env, repo, xs.filter(c => st.get(c.id) === 'wait').map(c => c.id)); return text(xs.length ? xs.map(line).join('\n') : '書き込みはありません。'); }
      const w = [...awaitingReply(cs)];
      await markPicked(env, repo, w.flatMap(([, xs]) => xs.map(c => c.id)));
      return text(w.length ? w.map(([id, xs]) => `[${id}]\n${xs.map(c => '  ' + line(c)).join('\n')}`).join('\n') : '返事待ちの書き込みはありません。');
    }
    case 'reply': {
      const r = await addComment(env, repo, String(a.id ?? ''), as, String(a.text ?? ''), replyIds(a.reply_to));
      return text(`[${a.id}] に書きました${r.to.length ? `（依頼 ${r.to.join('・')} への返事）` : ''}`);
    }
    case 'log': {
      const rows = await history(env, repo, a.id ? 'item:' + String(a.id) : undefined, Math.min(100, Number(a.limit) || 20));
      if (!rows.length) return text('履歴はありません。');
      return text(rows.map(r => {
        const b = r.before ? JSON.parse(r.before) : null, f = r.after ? JSON.parse(r.after) : null;
        const ch = b && f && typeof b === 'object' && typeof f === 'object' && r.target.startsWith('item:') ? Object.keys({ ...b, ...f }).filter(k => JSON.stringify(b[k]) !== JSON.stringify(f[k])).map(k => `${k}: ${JSON.stringify(b[k]) ?? '—'} → ${JSON.stringify(f[k]) ?? '—'}`).join('、') : b ? '書き換え' : '新しく';
        return `${r.at.slice(0, 16).replace('T', ' ')} UTC ${r.by}${r.actor && r.actor !== '共有の合言葉' ? `［${r.actor}］` : ''} ${r.target}：${ch}${r.note ? `（${r.note}）` : ''}`;
      }).join('\n'));
    }
    case 'sync': {
      const r = await syncGh(env, repo, true);
      return text(`GitHub を読み直しました（${r.n} 件）`);
    }
    default:
      return text(`「${action}」という action はありません。\n` + Object.entries(ACTIONS).map(([k, v]) => `- ${k}：${v}`).join('\n'), true);
  }
}

async function handle(env: Env, m: Rpc) {
  const id = m.id;
  switch (m.method) {
    case 'initialize': {
      const want = String(m.params?.protocolVersion ?? '');
      return ok(id, { protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'idea-flow', version: '1.0.0' }, instructions: INSTRUCTIONS });
    }
    case 'ping': return ok(id, {});
    case 'tools/list': return ok(id, { tools: [ENTRY] });
    case 'tools/call': {
      const name = String(m.params?.name ?? '');
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
      // 前の道具の名前で呼ばれたとき（古い会話）：工程表に替わったことを伝える
      if (name !== ENTRY.name) return ok(id, text(`道具「${name}」は、idea-flow を工程表に置き換えたときに無くなりました。idea_flow の action="help" を使ってください。`, true));
      try { return ok(id, await callEntry(env, String(args.action ?? 'help'), (args.args ?? {}) as Record<string, unknown>)); }
      catch (e) { return ok(id, text(e instanceof Error ? e.message : String(e), true)); }
    }
    case 'resources/list': return ok(id, { resources: [] });
    case 'prompts/list': return ok(id, { prompts: [] });
    default: return err(id, -32601, `対応していない method です：${m.method}`);
  }
}

export async function handleMcp(req: Request, env0: Env, token: string): Promise<Response> {
  // 合言葉から身元を決める（as は名乗り。許可はこの身元で決まる）
  const who = await resolveToken(env0, token);
  if (!who) return new Response('Not found', { status: 404 });
  const env: Env = { ...env0, AUTH: who };
  if (req.method === 'GET') return new Response('Method Not Allowed', { status: 405, headers: { allow: 'POST' } });
  if (req.method === 'DELETE') return new Response(null, { status: 204 });
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  let msg: Rpc | Rpc[];
  try { msg = await req.json(); } catch { return Response.json(err(null, -32700, 'JSON として読めません'), { status: 400 }); }
  const list = Array.isArray(msg) ? msg : [msg];
  const out = [];
  for (const m of list) {
    if (!m || typeof m.method !== 'string') { out.push(err((m as Rpc | undefined)?.id ?? null, -32600, '不正なリクエストです')); continue; }
    if (m.id === undefined || m.id === null) continue; // 通知には返事をしない
    out.push(await handle(env, m));
  }
  if (!out.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(msg) ? out : out[0]);
}

