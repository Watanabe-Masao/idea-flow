// rel-3（12/4、Q141 の A）：完了の種類。PR のマージで言えるのは実装まで。検証・受入・目的達成は証拠を書いて済みにする
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED, fakeGitHub } from './fixture.ts';
import { actorOf, effective, importPlan, planView, projectState, proofProblem, setItem, setProject, type Item } from '../src/plan.ts';
import { impact } from '../src/propose.ts';

const merged = new Map([[9, { n: 9, pr: true, state: 'closed', draft: false, merged_at: '2026-12-04T00:00:00Z', created_at: null, closed_at: null, title: '', tasks: [] }]]);
const base = { id: 'a', project: 'p', ord: 0, t: 'x', s: 'doing', closes: [9] } as Item;

test('closes のマージ：種類なし・実装は済み、検証・受入・目的達成は「実装済み」で止まる', () => {
  assert.equal(effective(base, merged).s, 'done', '今まで通り（種類なしは実装）');
  assert.equal(effective({ ...base, need: 'impl' }, merged).s, 'done');
  for (const need of ['verify', 'accept', 'goal']) {
    const e = effective({ ...base, need }, merged);
    assert.equal(e.s, 'impl', need); assert.match(e.why!, /証拠が要る/);
  }
  assert.equal(effective({ ...base, need: 'accept', s: 'done', proof: '12/4 渡辺さんが画面で確認' }, merged).s, 'done', '証拠を書いて済みにしたものはそのまま');
});

test('実装済みの次に動く人：受入・目的達成は渡辺さん、検証は担当', () => {
  assert.equal(actorOf({ s: 'impl', need: 'accept' }).who, 'me');
  assert.equal(actorOf({ s: 'impl', need: 'goal' }).who, 'me');
  const a = actorOf({ s: 'impl', need: 'verify', owner: '満月の物語' });
  assert.equal(a.who, 'ai'); assert.equal(a.label, '満月の物語'); assert.match(a.how, /検証/);
});

test('証拠の決まり：検証は何か書けばよい、受入・目的達成は PR の番号だけでは断る', () => {
  assert.equal(proofProblem(undefined, undefined, 'x'), null);
  assert.equal(proofProblem('impl', undefined, 'x'), null);
  assert.match(proofProblem('verify', '', 'x')!, /検証の証拠/);
  assert.equal(proofProblem('verify', '#12 の CI と実機で確認', 'x'), null);
  assert.match(proofProblem('accept', '#12・#13', 'x')!, /PR のマージだけでは/);
  assert.match(proofProblem('goal', ' #12 ', 'x')!, /PR のマージだけでは/);
  assert.equal(proofProblem('accept', '#12、12/4 渡辺さんが受け入れ', 'x'), null);
});

test('項目を済みにする：証拠が要る種類は proof なしで断る。ほかのスレッドも proof は書ける', async () => {
  const env = fakeEnv() as any;
  await importPlan(env, REPO, 'メイン', SEED as never);
  await setItem(env, REPO, 'メイン', 'moon-1', { need: 'accept' });
  await assert.rejects(setItem(env, REPO, '満月の物語', 'moon-1', { s: 'done' }), /受入の証拠/);
  await assert.rejects(setItem(env, REPO, '満月の物語', 'moon-1', { s: 'done', proof: '#652' }), /PR のマージだけでは/);
  const it = await setItem(env, REPO, '満月の物語', 'moon-1', { s: 'done', proof: '12/4 渡辺さんが iPhone で受け入れ' });
  assert.equal(it.s, 'done');
  await assert.rejects(setItem(env, REPO, 'メイン', 'moon-1', { need: 'zzz' }), /need/);
});

test('完了条件：4つ目に種類。受入・目的達成は PR の番号だけで済みにできない。提案の差にも出る', async () => {
  const env = fakeEnv() as any;
  await importPlan(env, REPO, 'メイン', SEED as never);
  await assert.rejects(setProject(env, REPO, 'メイン', 'ops', { name: '運用', goals: [['使える', 'done', '#12', 'goal']] }), /PR のマージだけでは/);
  await assert.rejects(setProject(env, REPO, 'メイン', 'ops', { name: '運用', goals: [['使える', 'done', '#12', 'zzz']] }), /goals/);
  await setProject(env, REPO, 'メイン', 'ops', { name: '運用', goals: [['使える', 'doing', '', 'goal'], ['CI', 'done', '#12']] });
  const r = await impact(env, REPO, [{ op: 'project', id: 'ops', patch: { goals: [['使える', 'done', '#12', 'goal'], ['CI', 'done', '#12']] } }] as never).catch(e => e);
  assert.ok(r instanceof Error && /PR のマージだけでは/.test(r.message), '提案の時点で断る');
  const ok = await impact(env, REPO, [{ op: 'project', id: 'ops', patch: { goals: [['使える', 'done', '12/4 渡辺さんが一週間使って確認', 'goal'], ['CI', 'done', '#12', 'verify']] } }] as never);
  assert.match(JSON.stringify(ok), /完了の種類 実装 → 検証/);
});

test('プロジェクトの状態：実装済みの項目は進行中に数える。画面とコネクタに状態が届く', async () => {
  assert.equal(projectState({ id: 'p', ord: 0, name: 'p', goals: [['x', 'todo']] }, [{ project: 'p', eff: 'impl' }]), 'doing');
  const undo = fakeGitHub();
  try {
    const env = fakeEnv() as any;
    await importPlan(env, REPO, 'メイン', SEED as never);
    await setItem(env, REPO, 'メイン', 'ui-2', { need: 'verify' });
    const v = await planView(env, REPO);
    const x = v.items.find(y => y.id === 'ui-2')!;
    assert.equal(x.eff, 'impl'); assert.equal(v.states.impl, '実装済み');
    assert.equal(x.actor.who, 'ai'); assert.deepEqual(x.merged, [], '実装済みは「マージされたのに動いていない」に出さない');
  } finally { undo(); }
});
