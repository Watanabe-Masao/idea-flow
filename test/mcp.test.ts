// コネクタ：合言葉・入口は idea_flow ひとつ・読む・書く（ほかのスレッドは自分の状態だけ）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { handleMcp } from '../src/mcp.ts';
import { REPO, SEED, fakeGitHub } from './fixture.ts';

const rpc = async (env: never, body: unknown, token = 'tok') => {
  const r = await handleMcp(new Request('https://x/mcp/' + token, { method: 'POST', body: JSON.stringify(body) }), env, token);
  return { status: r.status, json: r.status === 200 ? await r.json() as any : null };
};
const call = async (env: never, action: string, args: Record<string, unknown> = {}) => {
  const r = (await rpc(env, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'idea_flow', arguments: { action, args } } })).json.result;
  return { text: r.content[0].text as string, error: !!r.isError };
};

test('MCP：合言葉・初期化・道具はひとつ', async () => {
  const env = fakeEnv();
  assert.equal((await rpc(env, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, 'bad')).status, 404);
  const init = await rpc(env, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.json.result.protocolVersion, '2025-06-18');
  assert.match(init.json.result.instructions, /工程表/);
  assert.equal((await rpc(env, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const tools = (await rpc(env, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json.result.tools;
  assert.deepEqual(tools.map((t: { name: string }) => t.name), ['idea_flow']);
  const old = (await rpc(env, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rules_overview', arguments: {} } })).json.result;
  assert.ok(old.isError); assert.match(old.content[0].text, /工程表に置き換えた/);
});

test('MCP：取り込み → 読む → 自分の担当 → 書く → 履歴', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    assert.match((await call(env, 'read')).text, /まだ工程がありません/);
    assert.ok((await call(env, 'import', { as: '調査', ...SEED })).error);
    assert.match((await call(env, 'import', { as: 'メイン', ...SEED })).text, /項目 6/);
    const all = (await call(env, 'read')).text;
    assert.match(all, /■ 1日の画面/); assert.match(all, /\[moon-1\] 払う試験を直す　レビュー待ち（自動：PR #652/);
    assert.doesNotMatch(all, /\[ui-1\]/, '済みは project を指定しないと出ない');
    assert.match((await call(env, 'read', { id: 'ui-3' })).text, /待っている工程：\n  ← \[ui-2\]/);
    assert.match((await call(env, 'mine', { as: '満月の物語' })).text, /担当（1）/);
    assert.match((await call(env, 'mine', { as: '渡辺さん' })).text, /お願い：気になる所/);
    assert.match((await call(env, 'today')).text, /レビュー待ち/);
    const no = await call(env, 'set', { as: '満月の物語', id: 'moon-1', from: '2026-12-02' });
    assert.ok(no.error); assert.match(no.text, /メインに頼む/);
    assert.match((await call(env, 'set', { as: '満月の物語', id: 'moon-1', s: 'review', note: 'PR を出した' })).text, /書きました/);
    // memo はほかの欄と一緒でもメモ欄に書く。note はそのとき履歴の理由（12/1）
    assert.match((await call(env, 'set', { as: 'メイン', id: 'moon-1', s: 'review', memo: '新しいメモ', note: '理由' })).text, /書きました.*s・note|書きました.*note・s/);
    assert.match((await call(env, 'read', { id: 'moon-1' })).text, /メモ：新しいメモ/);
    assert.match((await call(env, 'add', { as: 'メイン', project: 'moon', item: { t: '整理', kind: 'ops' } })).text, /\[moon-4\]/);
    assert.match((await call(env, 'log', { id: 'moon-1' })).text, /満月の物語 item:moon-1：s: "doing" → "review"/);
    assert.match((await call(env, 'fields')).text, /review=レビュー待ち/);
    assert.ok((await call(env, 'interrupt', { as: '調査', t: 'x' })).error);
    assert.match((await call(env, 'interrupt', { as: 'メイン', t: 'GitHub の新機能', pause: 'moon-1' })).text, /\[inbox-1\].*\[moon-1\] は中断/);
    // 形が足りない質問は断り、足りない欄を返す
    const bad = (await call(env, 'ask', { as: 'メイン', q: 'マージしてよいか', options: ['はい', 'いいえ'] })).text;
    assert.match(bad, /質問の形が足りません[\s\S]*why[\s\S]*impact[\s\S]*rec（勧め：はい／いいえ/);
    assert.match((await call(env, 'ask', { as: 'メイン', q: 'マージしてよいか', options: ['はい', 'いいえ'], notes: ['すぐ入る', 'あとで見る'], why: 'CI が通った', rec: 'はい', rec_why: '試験が全部通っている', impact: '本番に出る' })).text, /Q1/);
    assert.match((await call(env, 'ask', { as: 'メイン', q: '色は', options: ['緑', '青'], why: 'x', impact: 'y', rec: '赤', rec_why: 'z' })).text, /rec は 緑／青 のどれか/);
    // 承認（マージなど）は判断と分ける：カードの形は要らず、選択肢は「承認する／待つ」
    const ap = (await call(env, 'ask', { as: 'メイン', q: 'PR #104 をマージしてよいか', kind: 'approve', prs: [104], why: 'CI の test が success' })).text;
    assert.match(ap, /Q\d+/); assert.doesNotMatch(ap, /prs が無い/);
    // prs を付けずに #番号を書いたら、マージでは閉じないと知らせる（Q158 の再発防止）
    const ref = (await call(env, 'ask', { as: 'メイン', q: '評価を流してよいか（PR #104 の結果）', kind: 'approve', why: 'x' })).text;
    assert.match(ref, /prs が無いので、PR のマージでは自動で閉じません/);
    await call(env, 'answer', { as: 'メイン', id: Number((ref.match(/Q(\d+)/) ?? [])[1]), answer: '承認する' });
    const qs = (await call(env, 'questions', { as: 'メイン' })).text;
    assert.match(qs, /承認 Q\d+ PR #104 をマージしてよいか（承認する／待つ）［#104 のマージで閉じる］/);
    await call(env, 'answer', { as: 'メイン', id: Number((ap.match(/Q(\d+)/) ?? [])[1]), answer: '承認する' });
    await call(env, 'questions', { as: 'メイン' }); // 答えを読んだ（あとの「まだ読んでいない」の数に入れない）
    const td = (await call(env, 'today')).text;
    assert.match(td, /中断している/); assert.match(td, /差し込み/); assert.match(td, /答え待ち、1/);
    assert.match((await call(env, 'answer', { as: 'メイン', id: 1, answer: 'はい' })).text, /答えを残しました/);
    assert.match((await call(env, 'today')).text, /渡辺さんの答え（まだ読んでいない、1）/);
    assert.match((await call(env, 'questions', { as: 'メイン' })).text, /答え：はい/);
    assert.doesNotMatch((await call(env, 'today')).text, /まだ読んでいない/);
    assert.match((await call(env, 'resume', { as: 'メイン', id: 'moon-1' })).text, /戻しました/);
    const { addComment } = await import('../src/plan.ts');
    await addComment(env as never, REPO, 'ui-3', '渡辺さん', '統計値の欄が長い');
    assert.match((await call(env, 'today')).text, /渡辺さんからの書き込み（返事待ち、1）[\s\S]*統計値の欄が長い/);
    assert.match((await call(env, 'reply', { as: 'メイン', id: 'ui-3', text: '減らします' })).text, /書きました/);
    assert.doesNotMatch((await call(env, 'today')).text, /返事待ち、/);
    assert.match((await call(env, 'comments', { id: 'ui-3' })).text, /メイン（依頼 1 への返事）：減らします/);
    assert.ok((await call(env, 'nope')).error);
  } finally { undo(); }
});

test('MCP：差し込みの長文は read（id）で全文が読める', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    const long = 'UI がおもちゃっぽいので洗練させたい。まずはデザインエンジンから作り、見た目・細かいエフェクト・操作感を決める。\n二行目の話もある';
    const r = (await call(env, 'interrupt', { as: 'メイン', t: long })).text;
    const id = (r.match(/\[(inbox-\d+)\]/) ?? [])[1];
    assert.ok(id, r);
    const t = (await call(env, 'read', { id })).text;
    assert.ok(t.includes('全文：\n' + long), t);
  } finally { undo(); }
});

test('MCP：メインが today・comments で依頼を読むと「メインが拾った」印が付く（画面の「メイン未確認」が消える）', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    const { addComment, listComments } = await import('../src/plan.ts');
    await addComment(env, REPO, 'ui-3', '渡辺さん', '統計値の欄が長い');
    assert.equal((await listComments(env, REPO))[0].picked_at ?? null, null, '保存しただけでは未確認');
    const t = (await call(env, 'today', {})).text;
    assert.match(t, /依頼 1・渡辺さん/);
    assert.ok((await listComments(env, REPO))[0].picked_at, 'today で読んだら印');
    // 返事が付いた依頼・ほかの依頼は、読んでいないものだけに付く
    await addComment(env, REPO, 'ui-2', '渡辺さん', '色を見て');
    await call(env, 'comments', { id: 'ui-2' });
    assert.ok((await listComments(env, REPO)).find(c => c.item === 'ui-2')!.picked_at);
  } finally { undo(); }
});

test('MCP：着手条件は read に出て、満たさない着手は理由つきで断る。force で押し切れる', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    assert.match((await call(env, 'project', { as: 'メイン', id: 'moon', entry: [['素材がそろう', 'todo']] })).text, /書きました/);
    const r = (await call(env, 'read')).text;
    assert.match(r, /着手条件 ○ 素材がそろう/); assert.match(r, /⛔ まだ始められない：着手条件「素材がそろう」/);
    assert.doesNotMatch(r, /始められない：つながりの項目 \[ui-2\]/, 'ui-2 は closes のマージで済み（GitHub の写しで決まる）');
    const no = await call(env, 'set', { as: 'メイン', id: 'moon-2', s: 'doing' });
    assert.ok(no.error); assert.match(no.text, /まだ始められません/);
    assert.match((await call(env, 'set', { as: 'メイン', id: 'moon-2', s: 'doing', force: '日付が先に来る' })).text, /書きました/);
  } finally { undo(); }
});

test('MCP：渡辺さんの番は画面と同じ決め方（判断待ちも入る）、read の id に「次に動く」', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    await call(env, 'set', { as: 'メイン', id: 'moon-2', s: 'judge' });
    const mine = (await call(env, 'mine', { as: '渡辺さん' })).text;
    assert.match(mine, /\[ui-3\]/); assert.match(mine, /\[moon-2\]/);
    assert.match((await call(env, 'read', { id: 'ui-3' })).text, /次に動く：渡辺さん（実機で確かめる）/);
  } finally { undo(); }
});

test('MCP：next で着手候補と根拠、まだ始められない予定と理由', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    await call(env, 'add', { as: 'メイン', project: 'moon', item: { id: 'a', t: '素材を集める', prio: 'mid' } });
    await call(env, 'add', { as: 'メイン', project: 'moon', item: { id: 'b', t: '絵を描く', deps: ['a'] } });
    const r = (await call(env, 'next')).text;
    assert.match(r, /1\. \[a\] 素材を集める（満月の物語）\n    根拠：優先度 中・済むと 1 件が動ける/);
    assert.match(r, /まだ始められない予定（1）\n- \[b\] 絵を描く：つながりの項目 \[a\]/);
    assert.match((await call(env, 'read', { id: 'b' })).text, /優先度：未評価/);
  } finally { undo(); }
});

test('MCP：pin で主要・止めるを書け、read に印、next は止めたものを出さない', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    await call(env, 'add', { as: 'メイン', project: 'moon', item: { id: 'a', t: '素材を集める' } });
    assert.ok((await call(env, 'pin', { as: '調査', id: 'moon', pin: 'stop' })).error);
    assert.match((await call(env, 'pin', { as: 'メイン', id: 'moon', pin: 'stop', why: '年明けまで' })).text, /止めました/);
    assert.match((await call(env, 'read')).text, /■ ⏸止めている 満月の物語/);
    assert.match((await call(env, 'next')).text, /いま始められる予定の項目はありません/);
    assert.match((await call(env, 'pin', { as: 'メイン', id: 'moon', pin: 'main' })).text, /主要にしました/);
    assert.match((await call(env, 'next')).text, /根拠：主要を進める（満月の物語）/);
  } finally { undo(); }
});

test('MCP：impact は書かずに差、propose は承認依頼、today に承認済み・未反映、apply で反映', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    await call(env, 'add', { as: 'メイン', project: 'moon', item: { id: 'a', t: '素材を集める' } });
    const ch = [{ op: 'set', id: 'a', patch: { prio: 'high' } }];
    assert.match((await call(env, 'impact', { changes: ch })).text, /\[a\] 素材を集める：prio （無し） → high/);
    const p = (await call(env, 'propose', { as: 'メイン', t: '素材を先に', changes: ch })).text;
    const id = Number(p.match(/Q(\d+)/)![1]);
    assert.match((await call(env, 'questions', { as: '調査' })).text, new RegExp(`承認 Q${id} \\[提案\\] 素材を先に`));
    await call(env, 'answer', { as: 'メイン', id, answer: '承認する（渡辺さん）' });
    assert.match((await call(env, 'today')).text, /承認された提案（まだ反映していない、1）/);
    assert.match((await call(env, 'apply', { as: 'メイン', id })).text, /反映しました/);
    assert.match((await call(env, 'read', { id: 'a' })).text, /優先度：高/);
  } finally { undo(); }
});

test('MCP：today と mine（渡辺さん）に「着手に必要な判断」', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    await call(env, 'add', { as: 'メイン', project: 'moon', item: { id: 'p', t: '前の工程' } });
    await call(env, 'add', { as: 'メイン', project: 'moon', item: { id: 'q', t: '今日始める工程', deps: ['p'], from: d } });
    await call(env, 'set', { as: 'メイン', id: 'p', s: 'stop' });
    const t = (await call(env, 'today')).text;
    assert.match(t, /着手に必要な判断（渡辺さん）（1）\n- \[q\] 今日始める工程[\s\S]*渡辺さんの判断：前工程 \[p\]「前の工程」が中止された（判断が要る） → 中止された前工程の代わりを決める/);
    assert.match((await call(env, 'mine', { as: '渡辺さん' })).text, /\[q\]/);
  } finally { undo(); }
});

test('MCP：研究を始め、枝を 3 本立て、カードを読むと道筋・未確認・根拠・工程が出る。送り直しは同じ枝', async () => {
  const undo = fakeGitHub();
  try {
    const env = fakeEnv();
    await call(env, 'import', { as: 'メイン', ...SEED });
    assert.match((await call(env, 'research_map', { as: 'メイン', project: 'moon', id: 'bg', title: '黒球温度', root: { title: '高い太陽の下で、なぜ高めに推定する？' }, request_id: 'm1' })).text, /研究を始めました：bg（起点 bg-1）/);
    for (const [t, k, r] of [['照り返し', 'hypothesis', 'b1'], ['風', 'hypothesis', 'b2'], ['観測条件', 'survey', 'b3']]) await call(env, 'research_branch', { as: 'メイン', parent: 'bg-1', kind: k, title: t, request_id: r });
    assert.match((await call(env, 'research_branch', { as: 'メイン', parent: 'bg-1', kind: 'hypothesis', title: '風', request_id: 'b2' })).text, /同じ送り直しなので、最初の枝を返します：bg-3/);
    assert.ok((await call(env, 'research_branch', { as: 'メイン', parent: 'bg-1', kind: 'hypothesis', title: '風（別）', request_id: 'b2' })).error);
    await call(env, 'research_ref', { as: 'メイン', card: 'bg-2', target: '#725', request_id: 'f1' });
    await call(env, 'research_ref', { as: 'メイン', card: 'bg-1', role: 'plan', target: 'moon-2', request_id: 'f2' });
    const tree = (await call(env, 'research_read', { map: 'bg' })).text;
    assert.match(tree, /- \[bg-1\][\s\S]*  - \[bg-2\] 照り返し[\s\S]*  - \[bg-3\] 風[\s\S]*  - \[bg-4\] 観測条件/);
    const card = (await call(env, 'research_read', { card: 'bg-2' })).text;
    assert.match(card, /道筋：\[bg-1\][^\n]* → \[bg-2\] 照り返し/); assert.match(card, /どうなれば反証：（書いていない）/); assert.match(card, /出典：#725/); assert.match(card, /並んでいる枝：[\s\S]*bg-3[\s\S]*bg-4/);
    assert.match((await call(env, 'research')).text, /\[bg\] 黒球温度（工程グループ moon・カード 4/);
  } finally { undo(); }
});
