// 12/11：weather-note-cf で closes に並びでない値が入り、工程全体（画面・read）が「(x.closes ?? []).forEach is not a function」で読めなくなった。
// ref も [897,898] の並びで書かれると番号を拾えなかった。番号の欄は、読むときにそろえ（壊れた分は捨てる）、書くときにそろえて形が違えば断る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED } from './fixture.ts';
import { getItem, importPlan, planView, setItem, shapeItem, toNums } from '../src/plan.ts';

test('番号の並びにそろえる：数・"#938"・"938,939"・並び。番号でないものは書くときは断り、読むときは捨てる', () => {
  assert.deepEqual(toNums(938, true, 'closes'), [938]);
  assert.deepEqual(toNums('#938', true, 'closes'), [938]);
  assert.deepEqual(toNums('938, #939・938', true, 'closes'), [938, 939]);
  assert.deepEqual(toNums(['#938', 939], true, 'closes'), [938, 939]);
  assert.throws(() => toNums(['abc'], true, 'closes'), /closes は PR・issue の番号の並び/);
  assert.deepEqual(toNums(['abc', 5], false, 'closes'), [5]);
  assert.deepEqual(shapeItem({ ref: [897, 898] }, true), { ref: '#897・#898' }, 'ref の並びは #つきの文に（番号を拾えるように）');
  assert.deepEqual(shapeItem({ ref: '#900 の続き' }, true), { ref: '#900 の続き' }, '文の ref はそのまま');
  assert.deepEqual(shapeItem({ ref: '938' }, true), { ref: '#938' }, '番号だけの文も #つきに（12/11 wpe-r-20）');
  assert.deepEqual(shapeItem({ ref: '869,870,871' }, true), { ref: '#869・#870・#871' });
  assert.deepEqual(shapeItem({ ref: '#897・#898' }, true), { ref: '#897・#898' }, '#つきはそのまま');
  assert.deepEqual(shapeItem({ closes: {} }, false), {}, '読むときは壊れた値を捨てる');
});

test('壊れた closes・並びの ref が保存されていても、工程を読めて、PR のつながりも拾える', async () => {
  const env = fakeEnv() as any;
  await importPlan(env, REPO, 'メイン', SEED as never);
  // 前の版で書かれた形を、保存の行に直接入れる（書くときの確かめを通らない）
  const row = await env.DB.prepare('SELECT data FROM plan_items WHERE repo = ? AND id = ?').bind(REPO, 'moon-1').first();
  await env.DB.prepare('UPDATE plan_items SET data = ? WHERE repo = ? AND id = ?').bind(JSON.stringify({ ...JSON.parse(row.data), closes: '#938', ref: [897, 898] }), REPO, 'moon-1').run();
  const v = await planView(env, REPO, { sync: false });
  const x = v.items.find(y => y.id === 'moon-1')!;
  assert.deepEqual(x.closes, [938]); assert.equal(x.ref, '#897・#898');
  assert.deepEqual((await getItem(env, REPO, 'moon-1'))!.closes, [938]);
});

test('書くとき：closes は並びにそろえて保存し、番号でなければ断る', async () => {
  const env = fakeEnv() as any;
  await importPlan(env, REPO, 'メイン', SEED as never);
  assert.deepEqual((await setItem(env, REPO, 'メイン', 'moon-1', { closes: '#938' })).closes, [938]);
  assert.equal((await setItem(env, REPO, 'メイン', 'moon-1', { ref: [900, 901] })).ref, '#900・#901');
  await assert.rejects(setItem(env, REPO, 'メイン', 'moon-1', { closes: ['次の PR'] }), /closes は PR・issue の番号の並び/);
});
