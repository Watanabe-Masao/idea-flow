// AI の身元と許可（rel-2）：合言葉ごとに役割。as は名乗りで、許可は合言葉で決まる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { handleMcp } from '../src/mcp.ts';
import { handleApi } from '../src/api.ts';
import { REPO, SEED, fakeGitHub } from './fixture.ts';
import { history, importPlan } from '../src/plan.ts';

const call = async (env: never, token: string, action: string, args: Record<string, unknown> = {}) => {
  const r = await handleMcp(new Request('https://x/mcp/' + token, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'idea_flow', arguments: { action, args: { repo: REPO, ...args } } } }) }), env, token);
  if (r.status !== 200) return { status: r.status, text: '', error: true };
  const j = (await r.json() as any).result;
  return { status: 200, text: j.content[0].text as string, error: !!j.isError };
};
const api = async (env: never, method: string, path: string, body?: unknown) => {
  const r = await handleApi(new Request('https://x' + path, { method, headers: { authorization: 'Bearer adm' }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, json: await r.json() as any };
};

test('合言葉を役割つきで出す：メイン・作業スレッド・読むだけ。一覧に合言葉そのものは出さない。取り消すと入れない', async (t) => {
  const env = fakeEnv() as never; const undo = fakeGitHub(); t.after(undo);
  await importPlan(env, REPO, 'メイン', SEED as never);
  assert.equal((await api(env, 'POST', '/api/tokens', { label: 'x', role: 'admin' })).status, 400);
  const main = (await api(env, 'POST', '/api/tokens', { label: 'Claude メイン', role: 'main' })).json;
  const work = (await api(env, 'POST', '/api/tokens', { label: 'Claude 作業', role: 'worker' })).json;
  const read = (await api(env, 'POST', '/api/tokens', { label: '読むだけ', role: 'read', repos: [REPO] })).json;
  assert.match(main.token, /^[A-Za-z0-9_-]{43}$/);
  const list = (await api(env, 'GET', '/api/tokens')).json;
  assert.equal(list.tokens.length, 3); assert.equal(list.legacy, true);
  assert.ok(!JSON.stringify(list).includes(main.token), '一覧に合言葉は出さない');

  // メイン：すべて書ける。履歴に名乗り（by）と身元（actor）
  assert.equal((await call(env, main.token, 'set', { as: 'メイン', id: 'ui-2', note: 'メインの合言葉で' })).error, false);
  const h = (await history(env, REPO, 'item:ui-2'))[0];
  assert.equal(h.by, 'メイン'); assert.equal(h.actor, 'Claude メイン');
  assert.match((await call(env, main.token, 'log', { id: 'ui-2' })).text, /メイン［Claude メイン］ item:ui-2/);

  // 作業スレッド：メインと名乗っても書けない。読むのはよい
  const w = await call(env, work.token, 'set', { as: 'メイン', id: 'ui-2', note: 'なりすまし' });
  assert.equal(w.error, true); assert.match(w.text, /作業スレッド用です。「メイン」（メイン）としては書けません/);
  assert.equal((await call(env, work.token, 'read', { as: 'メイン' })).error, false);
  assert.equal((await history(env, REPO, 'item:ui-2'))[0].note, 'メインの合言葉で', '書かれていない');

  // 読むだけ：書く action は断る。決めたリポジトリのほかは使えない
  assert.match((await call(env, read.token, 'set', { as: '調査', id: 'ui-2', s: 'doing' })).text, /読むだけです/);
  assert.match((await call(env, read.token, 'comments')).text, /読むだけです/, '「見た」印を付ける action も断る');
  assert.equal((await call(env, read.token, 'read')).error, false);
  assert.match((await call(env, read.token, 'read', { repo: 'someone/else' })).text, /someone\/else に使えません/);

  // 取り消すと 404（入口ごと見えない）。共有の合言葉は今まで通りメイン（移行用）
  const id = list.tokens.find((t: any) => t.label === 'Claude 作業').id;
  assert.deepEqual((await api(env, 'POST', '/api/tokens/revoke', { id })).json, { revoked: id });
  assert.equal((await call(env, work.token, 'read')).status, 404);
  assert.equal((await api(env, 'POST', '/api/tokens/revoke', { id })).status, 400, '二度目は断る');
  assert.equal((await call(env, 'tok', 'set', { as: 'メイン', id: 'ui-2', note: '共有' })).error, false);
  assert.equal((await history(env, REPO, 'item:ui-2'))[0].actor, '共有の合言葉');
  assert.equal((await call(env, 'nope-nope-nope-nope-nope', 'read')).status, 404);
});

test('画面から書いたものは、身元「画面（管理の合言葉）」で履歴に残る', async (t) => {
  const env = fakeEnv() as never; const undo = fakeGitHub(); t.after(undo);
  await importPlan(env, REPO, 'メイン', SEED as never);
  const r = await api(env, 'POST', `/api/inbox?repo=${REPO}`, { t: '画面から差し込み' });
  assert.ok(r.status < 300, JSON.stringify(r.json));
  const h = (await history(env, REPO))[0];
  assert.equal(h.actor, '画面（管理の合言葉）');
});
