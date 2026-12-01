// 工程表：取り込み・GitHub から決まる状態・書ける欄の決まり・履歴
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED, fakeGitHub } from './fixture.ts';
import { addItem, effective, history, importPlan, planView, setItem, setProject, tasksOf, type Item } from '../src/plan.ts';

const setup = async () => { const env = fakeEnv() as any; await importPlan(env, REPO, 'メイン', SEED as never); return env; };

test('取り込み：プロジェクトと項目が入り、つながりの id を確かめる', async () => {
  const env = fakeEnv() as any;
  await assert.rejects(importPlan(env, REPO, '調査', SEED as never), /メインだけ/);
  const bad = structuredClone(SEED); bad.projects[0].items[1].deps = ['無い'];
  await assert.rejects(importPlan(env, REPO, 'メイン', bad as never), /deps に無い項目/);
  const r = await importPlan(env, REPO, 'メイン', SEED as never);
  assert.deepEqual(r, { projects: 2, items: 5 });
});

test('GitHub から決まる状態：開いている PR はレビュー待ち、closes がマージ済みなら済み、手の状態は変えない', async () => {
  const undo = fakeGitHub();
  try {
    const env = await setup();
    const v = await planView(env, REPO);
    const by = Object.fromEntries(v.items.map(x => [x.id, x]));
    assert.equal(by['moon-1'].eff, 'review'); assert.match(by['moon-1'].why!, /#652.*下書き/);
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
