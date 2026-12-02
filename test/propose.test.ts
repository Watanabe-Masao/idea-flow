// 起案 → 影響評価 → ロードマップ（v3-d）：変える前と後を同じ決め方で比べ、承認のあとにメインが反映する
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED } from './fixture.ts';
import { addItem, answer, getItem, history, importPlan, interrupt, listQuestions, planView, setProject } from '../src/plan.ts';
import { applyProposal, impact, propose } from '../src/propose.ts';

const setup = async () => { const env = fakeEnv() as any; await importPlan(env, REPO, 'メイン', SEED as never); return env; };

test('影響評価：書かずに、着手候補・止まり・プロジェクト・日付の差を出す', async () => {
  const env = await setup();
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める', to: '2026-12-20' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'b', t: '絵を描く', from: '2026-12-25' });
  const im = await impact(env, REPO, [
    { op: 'set', id: 'b', patch: { deps: ['a'], from: '2026-12-10' } },
    { op: 'project', id: 'moon', patch: { entry: [['予算が通る', 'todo']] } },
  ]);
  assert.match(im.text, /\[b\] 絵を描く：deps （無し） → \["a"\]/);
  assert.match(im.text, /− 候補から外れる：\[a\] 素材を集める/);
  assert.match(im.text, /⛔ 始められなくなる：\[b\] 絵を描く（着手条件「予算が通る」、つながりの項目 \[a\]/);
  assert.match(im.text, /⚠ 進行中に影響：\[moon-1\]/, '進行中の項目にも響くことを出す');
  assert.match(im.text, /満月の物語：⛔ 着手条件「予算が通る」/);
  assert.match(im.text, /・満月の物語：着手条件を足す「予算が通る」○/, '条件は一行ずつ、JSON を並べない');
  const g = await impact(env, REPO, [{ op: 'project', id: 'ui', patch: { goals: [['ひと目が入る', 'done'], ['実機の手直し', 'done'], ['新しい条件', 'todo']] } }]);
  assert.match(g.text, /1日の画面：完了条件「実機の手直し」◐ → ✓/); assert.match(g.text, /1日の画面：完了条件を足す「新しい条件」○/); assert.doesNotMatch(g.text, /\[\[/);
  assert.match(im.text, /⚠ ぶつかる：\[b\] 絵を描く は 12\/10 に始める予定。待っている \[a\] 素材を集める は 12\/20 に終わる/);
  assert.equal((await getItem(env, REPO, 'b'))!.deps, undefined, '書いていない');
  await assert.rejects(impact(env, REPO, [{ op: 'set', id: 'zz', patch: { s: 'plan' } }]), /項目 zz/);
  await assert.rejects(impact(env, REPO, [{ op: 'project', id: 'ui', patch: { after: ['moon'] } }, { op: 'project', id: 'moon', patch: { after: ['ui'] } }]), /輪/);
  await assert.rejects(impact(env, REPO, [{ op: 'project', id: 'ui', patch: { pin: 'main' } }]), /ピンは渡辺さん/);
});

test('起案 → 承認 → 反映。承認前・承認でない答え・二度目は断る。承認のあとに工程が動いて影響が変わったら反映しない', async () => {
  const env = await setup();
  const inb = await interrupt(env, REPO, '渡辺さん（画面）', '満月の後日談を作る');
  await assert.rejects(propose(env, REPO, '調査', 'x', [{ op: 'set', id: inb.id, patch: { project: 'moon' } }]), /メインが出す/);
  const r = await propose(env, REPO, 'メイン', '差し込みを満月の物語へ', [{ op: 'set', id: inb.id, patch: { project: 'moon', prio: 'mid' } }], { why: '素材がそろったので', item: inb.id });
  const q = (await listQuestions(env, REPO)).find(x => x.id === r.id)!;
  assert.equal(q.kind, 'approve'); assert.equal(q.proposal, true); assert.match(String(q.impact), /＋ 候補に入る：\[inbox-\d+\] 満月の後日談を作る（優先度 中）/);
  assert.equal((q as Record<string, unknown>).change, undefined, '提案の中身は画面に返さない');
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /まだ承認されていません/);
  await answer(env, REPO, r.id, '待つ');
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /承認ではない/);
  await answer(env, REPO, r.id, '承認する');
  await assert.rejects(applyProposal(env, REPO, '調査', r.id), /メインだけ/);
  await applyProposal(env, REPO, 'メイン', r.id);
  assert.equal((await getItem(env, REPO, inb.id))!.project, 'moon');
  assert.match(String((await history(env, REPO, 'item:' + inb.id))[0].note), /提案 Q\d+ を反映（承認：渡辺さん）/);
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /もう反映/);
  // 承認のあとに工程が動く
  const r2 = await propose(env, REPO, 'メイン', '月の工程のあとに 1日の画面', [{ op: 'project', id: 'ui', patch: { after: ['moon'] } }]);
  await answer(env, REPO, r2.id, '承認する');
  await setProject(env, REPO, 'メイン', 'moon', { goals: [['実機確認', 'done']] });
  await assert.rejects(applyProposal(env, REPO, 'メイン', r2.id), /影響が変わりました/);
  assert.equal((await planView(env, REPO, { sync: false })).projects.find(p => p.id === 'ui')!.after, undefined);
});

test('承認依頼は PR の状態で閉じる：マージで承認済み、マージされずに閉じたら承認されずに閉じた。開いている・PR でない番号は決めない', async () => {
  const env = await setup();
  const put = (n: number, pr: number, state: string, merged: string | null) => env.DB.prepare('INSERT INTO gh_items (repo, n, pr, state, draft, merged_at, created_at, closed_at, title, tasks, updated_at) VALUES (?,?,?,?,0,?,?,?,?,?,?)').bind(REPO, n, pr, state, merged, '2026-12-01T00:00:00Z', merged, 't', '[]', '2026-12-01T00:00:00Z').run();
  await put(700, 1, 'closed', '2026-12-02T00:00:00Z'); await put(701, 1, 'open', null); await put(702, 1, 'closed', null); await put(703, 0, 'open', null); await put(704, 1, 'closed', '2026-12-02T00:00:00Z');
  const { ask } = await import('../src/plan.ts');
  const a = await ask(env, REPO, 'メイン', 'PR #700 をマージしてよいか', { kind: 'approve' });
  const b = await ask(env, REPO, 'メイン', 'PR #701 をマージしてよいか', { kind: 'approve' });
  const c = await ask(env, REPO, 'メイン', 'PR #702 をマージしてよいか', { kind: 'approve' });
  const d = await ask(env, REPO, 'メイン', 'PR #704 と issue #703 の件', { kind: 'approve' });
  const e = await ask(env, REPO, 'メイン', 'PR #700 と #701 をマージしてよいか', { kind: 'approve' });
  const v = await planView(env, REPO, { sync: false });
  const q = (id: number) => v.questions.find(x => x.id === id)!;
  assert.equal(q(a.id).answer, '承認済み（#700 のマージで確認）'); assert.equal(q(a.id).answered_by, 'GitHub（自動）'); assert.ok(q(a.id).seen_at, 'メインの「まだ読んでいない答え」に出さない');
  assert.equal(q(b.id).answer, null);
  assert.equal(q(c.id).answer, '承認されずに閉じた（#702 はマージされずに閉じた）');
  assert.equal(q(d.id).answer, null, 'PR でない番号が混じれば決めない');
  assert.equal(q(e.id).answer, null, '全部マージされるまで決めない');
});

test('apply に approved：チャットで承認をもらったら、答えの記録と反映を一度に', async () => {
  const env = await setup();
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める' });
  const r = await propose(env, REPO, 'メイン', '素材を先に', [{ op: 'set', id: 'a', patch: { prio: 'high' } }]);
  await applyProposal(env, REPO, 'メイン', r.id, 'チャットで「オッケー」12/3');
  const q = (await listQuestions(env, REPO)).find(x => x.id === r.id)!;
  assert.equal(q.answer, '承認する（チャットで「オッケー」12/3）'); assert.ok(q.applied_at); assert.ok(q.seen_at);
  assert.equal((await getItem(env, REPO, 'a'))!.prio, 'high');
});

test('完了条件に済ませた PR を残せる：形を確かめ、差に「（#…）」、PR だけを付けた差も出す', async () => {
  const env = await setup();
  await assert.rejects(setProject(env, REPO, 'メイン', 'ui', { goals: [['x', 'done', 103]] }), /goals は/);
  const im = await impact(env, REPO, [{ op: 'project', id: 'ui', patch: { goals: [['ひと目が入る', 'done', '#645'], ['実機の手直し', 'done', '#649']] } }]);
  assert.match(im.text, /完了条件「ひと目が入る」の済ませたもの （無し） → #645/);
  assert.match(im.text, /完了条件「実機の手直し」◐ → ✓（#649）/);
  await setProject(env, REPO, 'メイン', 'ui', { goals: [['ひと目が入る', 'done', '#645'], ['実機の手直し', 'doing']] });
  assert.deepEqual((await planView(env, REPO, { sync: false })).projects.find(p => p.id === 'ui')!.goals[0], ['ひと目が入る', 'done', '#645']);
});
