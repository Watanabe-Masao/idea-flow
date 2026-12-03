// 工程表：取り込み・GitHub から決まる状態・書ける欄の決まり・履歴
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED, fakeGitHub } from './fixture.ts';
import { LIMITS, TooLong, addComment, addItem, answer, ask, Blocked, closeThread, confirmRequest, holdQuestion, listComments, listThreads, reopenThread, requestStates, ciResult, effective, history, importPlan, interrupt, listTalkSeen, markSeen, markTalkSeen, mergedSince, planView, resume, setItem, setProject, tasksOf, type Item } from '../src/plan.ts';

const setup = async () => { const env = fakeEnv() as any; await importPlan(env, REPO, 'メイン', SEED as never); return env; };

test('取り込み：プロジェクトと項目が入り、つながりの id を確かめる', async () => {
  const env = fakeEnv() as any;
  await assert.rejects(importPlan(env, REPO, '調査', SEED as never), /メインだけ/);
  const bad = structuredClone(SEED); bad.projects[0].items[1].deps = ['無い'];
  await assert.rejects(importPlan(env, REPO, 'メイン', bad as never), /deps に無い項目/);
  const r = await importPlan(env, REPO, 'メイン', SEED as never);
  assert.deepEqual(r, { projects: 2, items: 6 });
});

test('GitHub から決まる状態：開いている PR はレビュー待ち、closes がマージ済みなら済み、手の状態は変えない', async () => {
  const undo = fakeGitHub();
  try {
    const env = await setup();
    const v = await planView(env, REPO);
    const by = Object.fromEntries(v.items.map(x => [x.id, x]));
    assert.equal(by['moon-1'].eff, 'review'); assert.match(by['moon-1'].why!, /#652/);
    assert.equal(by['moon-3'].eff, 'date', '下書きの PR（#601）はレビュー待ちに数えない');
    assert.equal(by['moon-1'].s, 'doing', '手の状態はそのまま');
    assert.equal(by['ui-2'].eff, 'done'); assert.match(by['ui-2'].why!, /#649/);
    assert.equal(by['ui-1'].eff, 'done');
    assert.equal(by['ui-2'].pr!.length, 2, 'PR の日付は GitHub から（作った日・マージした日）');
    assert.deepEqual(v.gh[652].tasks, [[true, '調べる'], [false, '直す']]);
  } finally { undo(); }
});

test('effective：済み・中止はそのまま、PR が無ければ手の状態', () => {
  const it = { id: 'a', project: 'p', ord: 0, t: 'x', s: 'stop', ref: '#1' } as Item;
  const G = new Map([[1, { n: 1, pr: true, state: 'open', draft: false, merged_at: null, created_at: null, closed_at: null, title: '', tasks: [] }]]);
  assert.equal(effective(it, G).s, 'stop');
  assert.equal(effective({ ...it, s: 'plan', ref: '#2' }, G).s, 'plan');
  assert.equal(effective({ ...it, s: 'plan' }, G).s, 'review');
});

test('書ける欄：ほかのスレッドは状態・メモ・待ち・お願いだけ、メインはすべて。書いたら履歴に残る', async () => {
  const env = await setup();
  await assert.rejects(setItem(env, REPO, '', 'moon-1', { s: 'review' }), /as/);
  await assert.rejects(setItem(env, REPO, '満月の物語', 'moon-1', { to: '2026-12-05' }), /メインに頼む/);
  await assert.rejects(setItem(env, REPO, '満月の物語', 'moon-1', { s: 'zzz' }), /状態「zzz」/);
  const it = await setItem(env, REPO, '満月の物語', 'moon-1', { s: 'review', note: 'PR #652 を出した' }, '出した');
  assert.equal(it.s, 'review');
  await setItem(env, REPO, 'メイン', 'moon-1', { to: '2026-12-05', prem: null });
  const v = await planView(env, REPO, { sync: false });
  const m = v.items.find(x => x.id === 'moon-1')!;
  assert.equal(m.to, '2026-12-05'); assert.equal(m.prem, undefined, 'null を渡した欄は消える');
  const h = await history(env, REPO, 'item:moon-1');
  assert.equal(h.length, 2); assert.equal(h[1].by, '満月の物語'); assert.equal(h[1].note, '出した');
});

test('項目とプロジェクトを足すのはメインだけ。id は「プロジェクト-番号」', async () => {
  const env = await setup();
  await assert.rejects(addItem(env, REPO, '調査', 'ui', { t: 'x' }), /メインだけ/);
  const it = await addItem(env, REPO, 'メイン', 'ui', { t: '新しい工程', kind: 'feat' });
  assert.equal(it.id, 'ui-4'); assert.equal(it.s, 'plan');
  await assert.rejects(addItem(env, REPO, 'メイン', 'zz', { t: 'x' }), /プロジェクト zz/);
  await assert.rejects(setProject(env, REPO, 'メイン', 'ops', { name: '運用', goals: [['x', 'maybe']] }), /goals/);
  await setProject(env, REPO, 'メイン', 'ops', { name: '運用', goals: [['CI', 'todo']], ord: 2 });
  const v = await planView(env, REPO, { sync: false });
  assert.deepEqual(v.projects.map(p => p.id), ['ui', 'moon', 'ops']);
});

test('本文のチェックボックス', () => {
  assert.deepEqual(tasksOf('前\n- [ ] a\n* [x] b\n- [X] c\n- 普通の行'), [[false, 'a'], [true, 'b'], [true, 'c']]);
});

test('差し込み：受け口のプロジェクトを作り、止めた項目を中断にして、戻すと前の状態', async () => {
  const env = await setup();
  const it = await interrupt(env, REPO, 'メイン', 'GitHub の新しい機能を見る', { pause: 'moon-1' });
  assert.equal(it.id, 'inbox-1'); assert.equal(it.project, 'inbox');
  let v = await planView(env, REPO, { sync: false });
  const m = v.items.find(x => x.id === 'moon-1')!;
  assert.equal(m.s, 'hold'); assert.equal(m.paused!.for, 'inbox-1');
  assert.ok(v.projects.some(p => p.id === 'inbox'));
  await interrupt(env, REPO, '渡辺さん（画面）', '字幕を大きく');
  v = await planView(env, REPO, { sync: false });
  assert.equal(v.items.filter(x => x.project === 'inbox').length, 2);
  const back = await resume(env, REPO, 'メイン', 'moon-1');
  assert.equal(back.s, 'doing'); assert.equal(back.paused, undefined);
  await assert.rejects(resume(env, REPO, 'メイン', 'moon-1'), /中断していません/);
});

test('質問と答え：同じ質問は増やさない、答えは履歴に、読んだら既読', async () => {
  const env = await setup();
  const a = await ask(env, REPO, 'メイン', '#651 をマージしてよいか', { options: ['はい', 'あとで'], item: 'ui-2' });
  assert.equal((await ask(env, REPO, '調査', '#651 をマージしてよいか')).dup, true);
  await assert.rejects(ask(env, REPO, 'メイン', 'x', { item: 'zz' }), /項目 zz/);
  let v = await planView(env, REPO, { sync: false });
  assert.equal(v.questions.length, 1); assert.deepEqual(v.questions[0].options, ['はい', 'あとで']);
  await answer(env, REPO, a.id, 'はい');
  v = await planView(env, REPO, { sync: false });
  assert.equal(v.questions[0].answer, 'はい'); assert.equal(v.questions[0].seen_at, null);
  await markSeen(env, REPO);
  v = await planView(env, REPO, { sync: false });
  assert.ok(v.questions[0].seen_at);
  assert.equal((await history(env, REPO, 'question:' + a.id))[0].by, '渡辺さん');
});

test('マージされたのに動いていない：項目を書いたあとにマージされた PR', () => {
  const G = new Map([[5, { n: 5, pr: true, state: 'closed', draft: false, merged_at: '2026-12-01T03:00:00Z', created_at: null, closed_at: null, title: '', tasks: [] }]]);
  const it = { id: 'a', project: 'p', ord: 0, t: 'x', s: 'judge', ref: '#5', updated_at: '2026-12-01T01:00:00Z' } as Item;
  assert.deepEqual(mergedSince(it, G), [5]);
  assert.deepEqual(mergedSince({ ...it, updated_at: '2026-12-01T04:00:00Z' }, G), []);
});

test('項目への書き込み：渡辺さんが最後なら返事待ち、返事をすると消える', async () => {
  const { addComment, listComments, awaitingReply } = await import('../src/plan.ts');
  const env = await setup();
  await assert.rejects(addComment(env, REPO, 'zz', '渡辺さん', 'x'), /項目 zz/);
  await addComment(env, REPO, 'ui-3', '渡辺さん', '統計値の欄が長い');
  await addComment(env, REPO, 'ui-3', '渡辺さん', '平均と中央値だけでよいかも');
  let w = awaitingReply(await listComments(env, REPO));
  assert.equal(w.get('ui-3')!.length, 2);
  // 返事待ちが 2 件あるのに返事先を省くと断る（「両方に返事あり」が付かないように）
  await assert.rejects(addComment(env, REPO, 'ui-3', 'メイン', '平均と中央値だけにします'), /返事待ちの依頼が 2 件[\s\S]*依頼 1：統計値の欄が長い/);
  await addComment(env, REPO, 'ui-3', 'メイン', '平均と中央値だけにします', [1, 2]);
  w = awaitingReply(await listComments(env, REPO));
  assert.equal(w.size, 0);
  assert.equal((await planView(env, REPO, { sync: false })).comments.length, 3);
});

test('品質確認を CI から：auto="ci" の項目は、終わらせる PR のマージ時の CI がすべて success なら合格', async () => {
  const undo = fakeGitHub();
  try {
    const env = await setup();
    const v = await planView(env, REPO);
    const it = v.items.find(x => x.id === 'ui-2')!;
    assert.deepEqual(it.qa, [['Q7', '合格']]);
    assert.match(it.qaWhy.Q7.why, /#649 の CI：2 本すべて success/);
    const row = await env.DB.prepare('SELECT result FROM gh_checks WHERE n = 649').first();
    assert.equal(row.result, '合格', 'マージ済みの結果は写しに残す（次は読まない）');
  } finally { undo(); }
});

test('CI の結果のまとめ方', () => {
  assert.equal(ciResult([{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'completed', conclusion: 'failure' }]).result, '不合格');
  assert.equal(ciResult([{ name: 'a', status: 'in_progress', conclusion: null }]).result, '未確認');
  assert.equal(ciResult([{ name: 'a', status: 'completed', conclusion: 'skipped' }]).result, '未確認');
  assert.equal(ciResult([{ name: 'a', status: 'completed', conclusion: 'cancelled' }]).result, '不合格');
});

test('トークの既読：スレッドごとに大きい方を残し、読み手ごとに分ける。先の日時・変な thread は断る', async () => {
  const env = fakeEnv();
  await markTalkSeen(env, REPO, 'ui', '2026-12-01T10:00:00.000Z');
  await markTalkSeen(env, REPO, 'ui', '2026-12-01T09:00:00.000Z'); // 遅れて届いた古い既読では戻らない
  await markTalkSeen(env, REPO, '@main', '2026-12-01T08:00:00.000Z');
  await markTalkSeen(env, REPO, 'ui', '2026-12-01T07:00:00.000Z', 'ほかの人');
  const xs = (await listTalkSeen(env)).map((r) => ({ ...r }));
  assert.deepEqual(xs.sort((a, b) => a.thread.localeCompare(b.thread)), [{ repo: REPO, thread: '@main', upto: '2026-12-01T08:00:00.000Z' }, { repo: REPO, thread: 'ui', upto: '2026-12-01T10:00:00.000Z' }]);
  assert.equal((await listTalkSeen(env, 'ほかの人'))[0].upto, '2026-12-01T07:00:00.000Z');
  await assert.rejects(markTalkSeen(env, REPO, 'ui', '2099-01-01T00:00:00.000Z'), /先の日時/);
  await assert.rejects(markTalkSeen(env, REPO, 'a b', '2026-12-01T10:00:00.000Z'), /thread/);
  await assert.rejects(markTalkSeen(env, REPO, 'ui', 'きのう'), /ISO/);
});

test('依頼と返事：reply_to で一つだけ、省くとまだ返事の無い依頼すべて。返事で要確認、確認で対応済み', async () => {
  const env = fakeEnv();
  await importPlan(env, REPO, 'メイン', SEED as never);
  await addComment(env, REPO, 'ui-3', '渡辺さん', 'A を直して');
  await addComment(env, REPO, 'ui-3', '渡辺さん', 'B も');
  let cs = await listComments(env, REPO);
  const [a, b] = cs.map(c => c.id);
  await addComment(env, REPO, 'ui-3', 'メイン', 'A は直しました', a);
  let st = requestStates(await listComments(env, REPO));
  assert.deepEqual(st.map(r => r.st), ['check', 'wait']);
  await assert.rejects(confirmRequest(env, REPO, b), /まだ返事/);
  await assert.rejects(addComment(env, REPO, 'ui-2', 'メイン', 'x', a), /ではありません/);
  await addComment(env, REPO, 'ui-3', 'メイン', 'B も見ます');
  st = requestStates(await listComments(env, REPO));
  assert.deepEqual(st.map(r => r.st), ['check', 'check']);
  await confirmRequest(env, REPO, a);
  st = requestStates(await listComments(env, REPO));
  assert.deepEqual(st.map(r => r.st), ['done', 'check']);
});

test('スレッドの閉じる：未回答（保留も）・返事待ち・要確認が残れば断る。閉じた所へ依頼・質問が来たら開き直す。再開しても履歴は残る', async () => {
  const env = fakeEnv();
  await importPlan(env, REPO, 'メイン', SEED as never);
  const q = await ask(env, REPO, 'メイン', '[ui-2] 重みはこれでよいか', { options: ['はい'] });
  await holdQuestion(env, REPO, q.id, '2026-12-05');
  await assert.rejects(closeThread(env, REPO, 'ui', '渡辺さん'), (e: unknown) => e instanceof Blocked && /未回答 Q\d+.*保留/.test((e as Error).message));
  await answer(env, REPO, q.id, 'はい');
  await addComment(env, REPO, 'ui-3', '渡辺さん', '照合を見て');
  await assert.rejects(closeThread(env, REPO, 'ui', '渡辺さん'), /返事待ち/);
  await addComment(env, REPO, 'ui-3', 'メイン', '見ました');
  await assert.rejects(closeThread(env, REPO, 'ui', '渡辺さん'), /要確認/);
  await confirmRequest(env, REPO, (await listComments(env, REPO))[0].id);
  await closeThread(env, REPO, 'ui', '渡辺さん', '実機 OK。再開は次の PR で');
  assert.equal((await listThreads(env, REPO)).find(t => t.thread === 'ui')!.state, 'closed');
  await assert.rejects(closeThread(env, REPO, '@main', '渡辺さん'), /工程グループだけ/);
  // 閉じた所に新しい依頼 → 開き直す
  await addComment(env, REPO, 'ui-2', '渡辺さん', 'もう一つ');
  assert.equal((await listThreads(env, REPO)).find(t => t.thread === 'ui')!.state, 'open');
  await addComment(env, REPO, 'ui-2', 'メイン', 'はい'); await confirmRequest(env, REPO, (await listComments(env, REPO)).find(c => c.text === 'もう一つ')!.id);
  await closeThread(env, REPO, 'ui', '渡辺さん');
  await ask(env, REPO, 'メイン', '色は？', { item: 'ui-1' });
  assert.equal((await listThreads(env, REPO)).find(t => t.thread === 'ui')!.state, 'open', '質問でも開き直す');
  assert.equal(await reopenThread(env, REPO, 'ui', '渡辺さん'), false, '開いているものは何もしない');
  const lg = await history(env, REPO, 'thread:ui', 20);
  assert.ok(lg.some(l => /閉じた：実機 OK/.test(l.note ?? '')), '終了メモは履歴に残る');
  assert.ok(lg.some(l => /再開：新しい依頼/.test(l.note ?? '')));
});

test('差し込みの長文：題は1行目を60字まで、全文は body に切らずに残す', async () => {
  const env = fakeEnv();
  await importPlan(env, REPO, 'メイン', SEED as never);
  const long = '風速・湿度・気温の時系列から、ガラス温度と水分量を更新すると、夜露が付いてから凍る過程を数式化できます。\n' + 'T_* = T_a - A/(1+Bu) '.repeat(200);
  const r = await interrupt(env, REPO, '渡辺さん', long);
  const v = await planView(env, REPO, { sync: false });
  const x = v.items.find(i => i.id === r.id)!;
  assert.ok(x.t.length <= 61 && x.t.endsWith('…'));
  assert.equal(x.body, long.trim());
  const r2 = await interrupt(env, REPO, '渡辺さん', '短い話');
  assert.equal(v.items.length + 1, (await planView(env, REPO, { sync: false })).items.length);
  const y = (await planView(env, REPO, { sync: false })).items.find(i => i.id === r2.id)!;
  assert.equal(y.t, '短い話'); assert.equal(y.body, undefined);
});

test('書く文の上限：上限ちょうどは全文を残し、1字でも超えたら切らずに断る（書き込み・答え・質問・差し込み・終了メモ）', async () => {
  const env = fakeEnv();
  await importPlan(env, REPO, 'メイン', SEED as never);
  const just = (n: number) => 'あ'.repeat(n - 1) + '末';
  // 書き込み（依頼）
  await addComment(env, REPO, 'ui-3', '渡辺さん', just(LIMITS.comment));
  assert.equal((await listComments(env, REPO)).at(-1)!.text, just(LIMITS.comment));
  await assert.rejects(addComment(env, REPO, 'ui-3', '渡辺さん', just(LIMITS.comment + 1)), (e: unknown) => e instanceof TooLong && /20,001字・上限 20,000字/.test((e as Error).message));
  assert.equal((await listComments(env, REPO)).length, 1, '超えたものは入っていない');
  // 絵文字は1字と数える（コードポイント）
  await addComment(env, REPO, 'ui-3', '渡辺さん', '😀'.repeat(LIMITS.comment));
  // 質問と答え
  await assert.rejects(ask(env, REPO, 'メイン', just(LIMITS.question + 1)), TooLong);
  const q = await ask(env, REPO, 'メイン', just(LIMITS.question));
  await assert.rejects(answer(env, REPO, q.id, just(LIMITS.answer + 1)), TooLong);
  await answer(env, REPO, q.id, just(LIMITS.answer));
  const v = await planView(env, REPO, { sync: false });
  const qq = v.questions.find(x => x.id === q.id)!;
  assert.equal(qq.q, just(LIMITS.question)); assert.equal(qq.answer, just(LIMITS.answer));
  // 差し込み
  await assert.rejects(interrupt(env, REPO, '渡辺さん', just(LIMITS.inbox + 1)), TooLong);
  await assert.rejects(interrupt(env, REPO, '渡辺さん', '短い', { note: just(LIMITS.note + 1) }), TooLong);
  // 終了メモ
  await assert.rejects(closeThread(env, REPO, 'moon', '渡辺さん', just(LIMITS.memo + 1)), TooLong);
  assert.equal((await listThreads(env, REPO)).length, 0, '断ったときは閉じていない');
  assert.deepEqual(v.limits, LIMITS, '画面は同じ表を受け取る');
});

test('返事先：返事待ちが 2 件なら必ず決める。1 件なら省いてもそれへ。複数はまとめて明示。宛先の無い返事は前の依頼を巻き込まない', async () => {
  const env = fakeEnv();
  await importPlan(env, REPO, 'メイン', SEED as never);
  const a = await addComment(env, REPO, 'ui-3', '渡辺さん', 'iPhone で確認して');
  const b = await addComment(env, REPO, 'ui-3', '渡辺さん', '手順を直して');
  // 渡辺さんの再現：返事先を省いた「iPhone を確認しました」で両方が返事ありになっていた → 断る
  await assert.rejects(addComment(env, REPO, 'ui-3', 'メイン', 'iPhone を確認しました'), /reply_to/);
  assert.deepEqual(requestStates(await listComments(env, REPO)).map(r => r.st), ['wait', 'wait'], '断ったときは何も変わらない');
  await addComment(env, REPO, 'ui-3', 'メイン', 'iPhone を確認しました', a.id);
  assert.deepEqual(requestStates(await listComments(env, REPO)).map(r => r.st), ['check', 'wait'], 'その依頼だけ返事あり');
  // 残り 1 件なら省いてもそれへ（返事先は表に残る）
  const r = await addComment(env, REPO, 'ui-3', 'メイン', '手順を直しました');
  assert.deepEqual(r.to, [b.id]);
  assert.deepEqual((await listComments(env, REPO)).at(-1)!.to, [b.id]);
  // 文字列の "12,13" も受ける・ほかの項目の依頼は断る
  const c = await addComment(env, REPO, 'ui-3', '渡辺さん', 'A'), d = await addComment(env, REPO, 'ui-3', '渡辺さん', 'B');
  await assert.rejects(addComment(env, REPO, 'ui-2', 'メイン', 'x', c.id), /ではありません/);
  await addComment(env, REPO, 'ui-3', 'メイン', '両方やりました', `${c.id},${d.id}` as never);
  assert.deepEqual(requestStates(await listComments(env, REPO)).map(r => r.st), ['check', 'check', 'check', 'check']);
  // 返事待ちが 0 件のときの返事（ひとこと）は、あとから来る依頼を巻き込まない
  await addComment(env, REPO, 'ui-3', 'メイン', '補足です');
  await addComment(env, REPO, 'ui-3', '渡辺さん', '新しい依頼');
  assert.equal(requestStates(await listComments(env, REPO)).at(-1)!.st, 'wait');
});

test('プロジェクトの前後（after）：あるプロジェクトだけ・自分は入れない・輪は断る・[] で外す', async () => {
  const env = fakeEnv();
  await importPlan(env, REPO, 'メイン', SEED as never);
  await setProject(env, REPO, 'メイン', 'p0', { name: 'Phase 0', goals: [] });
  await setProject(env, REPO, 'メイン', 'p1', { name: 'Phase 1', goals: [], after: ['p0'] });
  await assert.rejects(setProject(env, REPO, 'メイン', 'p2', { name: 'Phase 2', goals: [], after: ['zz'] }), /zz はありません/);
  await assert.rejects(setProject(env, REPO, 'メイン', 'p0', { after: ['p0'] }), /自分/);
  await assert.rejects(setProject(env, REPO, 'メイン', 'p0', { after: ['p1'] }), /輪/);
  await setProject(env, REPO, 'メイン', 'p2', { name: 'Phase 2', goals: [], after: ['p1'] });
  await assert.rejects(setProject(env, REPO, 'メイン', 'p0', { after: ['p2'] }), /輪/, '回って戻る輪も断る');
  const v = await planView(env, REPO, { sync: false });
  assert.deepEqual(v.projects.find(p => p.id === 'p2')!.after, ['p1']);
  await setProject(env, REPO, 'メイン', 'p2', { after: [] });
  assert.equal((await planView(env, REPO, { sync: false })).projects.find(p => p.id === 'p2')!.after, undefined);
});

test('着手条件：満たすまで進行中にできない（理由つき）。メインは理由を書けば押し切れ、履歴に残る', async () => {
  const env = await setup();
  await assert.rejects(setProject(env, REPO, 'メイン', 'moon', { entry: [['x', 'maybe']] }), /entry/);
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['素材がそろう', 'todo']] });
  // ui-3 は deps に ui-2（まだ済んでいない）
  await assert.rejects(setItem(env, REPO, '渡辺さん', 'ui-3', { s: 'doing' }), (e: unknown) => e instanceof Blocked && /\[ui-2\]/.test((e as Error).message));
  // プロジェクトの着手条件
  await setItem(env, REPO, 'メイン', 'moon-2', { s: 'plan' });
  await assert.rejects(setItem(env, REPO, '満月の物語', 'moon-2', { s: 'doing' }), /着手条件「素材がそろう」/);
  await assert.rejects(setItem(env, REPO, '満月の物語', 'moon-2', { s: 'doing' }, undefined, { force: '急ぎ' }), /メインだけ/);
  await setItem(env, REPO, 'メイン', 'moon-2', { s: 'doing' }, undefined, { force: '急ぎ' });
  assert.match(String((await history(env, REPO, 'item:moon-2'))[0].note), /押し切った：急ぎ/);
  // すでに進行中の項目は、書き換えても断らない
  await setItem(env, REPO, '満月の物語', 'moon-1', { note: 'メモ' });
  // 条件を満たせば始められる
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['素材がそろう', 'done']] });
  await setItem(env, REPO, 'メイン', 'moon-3', { s: 'doing' });
  // 先のプロジェクト（after）が済んでいなければ、画面と AI に同じ理由が出る
  await setProject(env, REPO, 'メイン', 'moon', { after: ['ui'] });
  const v = await planView(env, REPO, { sync: false });
  const moon = v.projects.find(p => p.id === 'moon')!;
  assert.deepEqual(moon.blockers.map(b => b.kind), ['after']);
  assert.match(moon.blockers[0].why, /先のプロジェクト ui/);
  assert.ok(v.items.find(x => x.id === 'ui-3')!.blockers.some(b => b.ref === 'ui-2'));
});

test('状態の決め方はサーバーに一つ：次に動く人・プロジェクトの状態・依頼の状態が /api/plan に載る', async () => {
  const env = await setup();
  await addComment(env, REPO, 'ui-3', '渡辺さん', '見ました');
  const v = await planView(env, REPO, { sync: false });
  const it = (id: string) => v.items.find(x => x.id === id)!;
  assert.deepEqual(it('ui-3').actor, { who: 'me', label: '渡辺さん', how: '実機で確かめる' });
  assert.equal(it('moon-2').actor.who, 'ai');
  assert.equal(v.projects.find(p => p.id === 'ui')!.state, 'doing');
  assert.equal(v.projects.find(p => p.id === 'moon')!.state, 'doing');
  assert.deepEqual(v.requests.map(r => r.st), ['wait']);
  await setItem(env, REPO, 'メイン', 'moon-2', { s: 'judge' });
  const w = await planView(env, REPO, { sync: false });
  assert.equal(w.projects.find(p => p.id === 'moon')!.state, 'judge');
  assert.equal(w.items.find(x => x.id === 'moon-2')!.actor.how, '決める');
});

test('着手候補：割り込み（過ぎた期限・3日以内の決まった日）→ 優先度 → 期限の近さ → 済むと動く数 → 計画の順。優先度の無いものは未評価', async () => {
  const env = await setup();
  const d = (n: number) => new Date(Date.now() + 9 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: 'A 未評価' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'b', t: 'B 高', prio: 'high' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'c', t: 'C 期限が2日後（自分の期限は割り込まない）', due: d(2), prio: 'low' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'h', t: 'H 決まった日が2日後', mile: d(2), prio: 'low' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'i', t: 'I 期限が過ぎた', due: d(-1) });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'j', t: 'J 未評価・期限あり', due: d(5) });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'e', t: 'E 未評価・2件を動かす' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'f', t: 'F Eのあと', deps: ['e'] });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'g', t: 'G Fのあと', deps: ['f'] });
  await assert.rejects(setItem(env, REPO, 'メイン', 'a', { prio: 'top' }), /prio は/);
  await assert.rejects(setItem(env, REPO, '満月の物語', 'a', { prio: 'high' }), /メインに頼む/);
  const v = await planView(env, REPO, { sync: false });
  assert.deepEqual(v.candidates.map(c => c.id), ['i', 'h', 'b', 'j', 'e', 'a', 'c']);
  const w = (id: string) => v.candidates.find(x => x.id === id)!.why;
  assert.match(w('i')[0], /割り込み：期限 .*（過ぎている）/);
  assert.match(w('h')[0], /割り込み：決まった日 .*（あと 2 日）/);
  assert.deepEqual(w('c').slice(0, 1), ['優先度 低']); assert.match(w('c')[1], /期限 .*（あと 2 日）/);
  assert.deepEqual(w('e'), ['優先度 未評価', '済むと 2 件が動ける']);
});

test('ピン：主要は1つだけで着手候補の割り込みの次に、止めるピンは候補に出さず進行中を断る。外せば戻る', async () => {
  const env = await setup();
  const { pinProject } = await import('../src/plan.ts');
  await setProject(env, REPO, 'メイン', 'p0', { name: 'Phase 0', goals: [['調べる', 'todo']] });
  await setProject(env, REPO, 'メイン', 'p1', { name: 'Phase 1', goals: [['作る', 'todo']] });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'm', t: '満月の予定', prio: 'high' });
  await addItem(env, REPO, 'メイン', 'p0', { id: 'z', t: 'Phase 0 の予定' });
  await addItem(env, REPO, 'メイン', 'p1', { id: 'y', t: 'Phase 1 の予定' });
  await assert.rejects(setProject(env, REPO, 'メイン', 'p1', { pin: 'main' }), /action="pin"/);
  await assert.rejects(pinProject(env, REPO, '調査', 'p1', 'main'), /渡辺さんとメインだけ/);
  await pinProject(env, REPO, '渡辺さん（画面）', 'moon', 'main');
  await pinProject(env, REPO, '渡辺さん（画面）', 'p1', 'main', '年内に出す');
  await setProject(env, REPO, 'メイン', 'p1', { after: ['p0'] });
  let v = await planView(env, REPO, { sync: false });
  assert.deepEqual(v.projects.filter(p => p.pin === 'main').map(p => p.id), ['p1'], '主要は1つだけ（前の主要は外れる）');
  // p1 は p0 のあと（止められている）ので、p0 の予定が「主要の前に済ませる」で優先度 高 より先
  assert.deepEqual(v.candidates.map(c => c.id), ['z', 'm']);
  assert.match(v.candidates[0].why[0], /主要の前に済ませる（Phase 1）/);
  // 止める：候補から消え、進行中を断る。状態は停止中
  await pinProject(env, REPO, 'メイン', 'moon', 'stop', '素材待ち');
  v = await planView(env, REPO, { sync: false });
  assert.deepEqual(v.candidates.map(c => c.id), ['z']);
  assert.equal(v.projects.find(p => p.id === 'moon')!.state, 'stop');
  await assert.rejects(setItem(env, REPO, 'メイン', 'm', { s: 'doing' }), /いまは止めている（素材待ち）/);
  await pinProject(env, REPO, '渡辺さん（画面）', 'moon', null);
  v = await planView(env, REPO, { sync: false });
  assert.ok(v.candidates.some(c => c.id === 'm'));
  assert.match(String((await history(env, REPO, 'project:moon'))[0].note), /ピンを外した/);
});

test('GitHub の読み直しは、前回見た一番新しい更新から 30 分さかのぼる（反映の遅れで境目の PR を取りこぼさない）', async () => {
  const env = await setup();
  const { syncGh } = await import('../src/plan.ts');
  await env.DB.prepare('INSERT INTO gh_sync (repo, synced_at, since) VALUES (?,?,?) ON CONFLICT(repo) DO UPDATE SET since=excluded.since').bind(REPO, '2026-12-02T17:47:00Z', '2026-12-02T17:46:00Z').run();
  const real = globalThis.fetch; const seen: string[] = [];
  globalThis.fetch = (async (u: string | URL | Request) => { seen.push(String(u)); return Response.json([]); }) as typeof fetch;
  try { await syncGh(env, REPO, true); } finally { globalThis.fetch = real; }
  assert.match(decodeURIComponent(seen[0]), /since=2026-12-02T17:16:00\.000Z/);
});

test('前工程が中止なら止めたまま「判断が要る」、理由ごとに次の対応（渡辺さん 12/3）', async () => {
  const env = await setup();
  await addItem(env, REPO, 'メイン', 'moon', { id: 'p', t: '前の工程' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'q', t: '後の工程', deps: ['p'] });
  await setItem(env, REPO, 'メイン', 'p', { s: 'stop' });
  const v = await planView(env, REPO, { sync: false });
  const b = v.items.find(x => x.id === 'q')!.blockers;
  assert.deepEqual(b.map(x => x.kind), ['dep_stop']);
  assert.equal(b[0].why, '前工程 [p]「前の工程」が中止された（判断が要る）');
  assert.equal(b[0].next.who, 'me');
  assert.ok(!v.candidates.some(c => c.id === 'q'), '候補に出さない');
  await assert.rejects(setItem(env, REPO, 'メイン', 'q', { s: 'doing' }), /中止された（判断が要る）/);
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['素材', 'todo']] });
  const w = await planView(env, REPO, { sync: false });
  const e = w.items.find(x => x.id === 'q')!.blockers.find(x => x.kind === 'entry')!;
  assert.equal(e.next.label, 'メイン'); assert.match(e.next.how, /着手条件を満たし/);
});

test('始める日が来た予定が、中止された前工程で止まっていれば、次に動くのは渡辺さん（ホーム・mine・today）', async () => {
  const env = await setup();
  const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  await addItem(env, REPO, 'メイン', 'moon', { id: 'p', t: '前の工程' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'q', t: '今日始める工程', deps: ['p'], from: d });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'r', t: 'まだ先の工程', deps: ['p'], from: '2099-01-01' });
  await setItem(env, REPO, 'メイン', 'p', { s: 'stop' });
  const v = await planView(env, REPO, { sync: false });
  const q = v.items.find(x => x.id === 'q')!, r = v.items.find(x => x.id === 'r')!;
  assert.equal(q.actor.who, 'me'); assert.match(q.actor.how, /中止された前工程の代わりを決める/);
  assert.notEqual(r.actor.who, 'me', '始める日がまだなら渡辺さんの番にしない');
});

test('同時に質問しても、返す番号は自分の質問（MAX(id) ではない）', async () => {
  const env = fakeEnv() as any; await importPlan(env, REPO, 'メイン', SEED as never);
  const prep = env.DB.prepare.bind(env.DB);
  let sneak = true;
  env.DB.prepare = (sql: string) => {
    const st = prep(sql);
    if (!sneak || !/^INSERT INTO plan_questions/.test(sql)) return st;
    const bind = st.bind.bind(st);
    st.bind = (...args: unknown[]) => { const b = bind(...args); const run = b.run.bind(b); b.run = async () => { const r = await run(); sneak = false; await prep("INSERT INTO plan_questions (repo, q, options, asked_by, asked_at, kind) VALUES (?,?,?,?,?,?)").bind(REPO, '別のスレッドの質問', '[]', '風', '2026-12-03T00:00:00Z', 'decide').run(); return r; }; return b; };
    return st;
  };
  const mine = await ask(env, REPO, 'メイン', '自分の質問', { kind: 'approve', why: 'CI', impact: 'なし' });
  env.DB.prepare = prep;
  const row = await env.DB.prepare('SELECT q FROM plan_questions WHERE id = ?').bind(mine.id).first();
  assert.equal(row.q, '自分の質問');
});
