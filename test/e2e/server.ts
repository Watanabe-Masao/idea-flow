// 画面のテスト用のサーバー：API は本物（src/api.ts）、D1 は test/fakeenv.ts、GitHub は test/fixture.ts の作り物で答える。
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fakeEnv } from '../fakeenv.ts';
import { handleApi } from '../../src/api.ts';
import { addComment, addItem, ask, importPlan, setItem, setProject } from '../../src/plan.ts';
import { REPO, SEED, fakeGitHub } from '../fixture.ts';
import { propose } from '../../src/propose.ts';
import { addRef, branch, createMap } from '../../src/research.ts';
import { seedBig, seedBlackGlobe } from '../research-fixture.ts';

export async function start(port = 8788): Promise<Server> {
  fakeGitHub();
  const env = fakeEnv() as any;
  await importPlan(env, REPO, 'メイン', SEED as never);
  // ブラウザごとに同じサーバーで答えるので、答え待ちが残るよう多めに置く
  // 承認（マージなど）。判断と分けて出す
  await ask(env, REPO, 'メイン', 'PR #104 をマージしてよいか', { kind: 'approve', why: 'CI の test が success' });
  // 形をそろえた質問（ux-2）をひとつ。ほかは前の形（目的などが無い）でも出せること
  await ask(env, REPO, 'メイン', '複雑さの測り方を決める', { options: ['既存の道具を組み合わせる', '独自の測り方を作る', '追加で調べる'], notes: ['実装が軽い', '自由だが保守が増える', '今は決めない'], why: '今の複雑さを数にして、PR ごとの増減を見つけるため', rec: '既存の道具を組み合わせる', rec_why: 'すぐ CI に入れられ、あとで足せる', impact: '測る仕組みと CI への組み込み方が決まる' });
  // ほかの作業を待っている工程（止まりで「待っていれば進む」に出る）
  await setItem(env, REPO, 'メイン', 'ui-1', { s: 'wait', wait: ['work', 'CI の見直し'] });
  // 前後のつながりがあるプロジェクト（Phase 0 → Phase 1）。ほかのプロジェクトとは切り離して一本の線になること
  await setProject(env, REPO, 'メイン', 'ui', { goals: [['ひと目が入る', 'done', '#645'], ['実機の手直し', 'doing']] });
  await setProject(env, REPO, 'メイン', 'wpe0', { name: 'WPE Phase 0', goals: [['調べる', 'done']] });
  await setProject(env, REPO, 'メイン', 'wpe1', { name: 'WPE Phase 1', goals: [['土台', 'doing']], after: ['wpe0'], entry: [['素材がそろう', 'todo']] });
  // 着手候補（v3-c）：始められる予定（優先度あり）と、着手条件で止まっている予定
  await addItem(env, REPO, 'メイン', 'wpe0', { id: 'cand-1', t: '候補になる項目', prio: 'high' });
  // 着手に必要な判断：今日始める予定の前工程が中止された（ホームの「あなたの番」に出る）
  await setProject(env, REPO, 'メイン', 'dec', { name: '判断の試験', goals: [['決める', 'todo']] });
  await addItem(env, REPO, 'メイン', 'dec', { id: 'dec-p', t: '中止になる前工程' });
  await addItem(env, REPO, 'メイン', 'dec', { id: 'dec-q', t: '前工程が中止された予定', deps: ['dec-p'], from: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10) });
  await setItem(env, REPO, 'メイン', 'dec-p', { s: 'stop' });
  // 研究マップ（段階1）：黒球温度の起点から 3 つの視点
  await createMap(env, REPO, 'メイン', { project: 'moon', id: 'bg', title: '黒球温度', root: { title: '高い太陽の下で、なぜ高めに推定する？', q: 'どの要因で説明できるか' }, request_id: 'seed-m' });
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '照り返し', claim: '地面の照り返しを一定とする仮定が偏りの一因', request_id: 'seed-1' });
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '風', claim: '対流の式と風の基準高さ', request_id: 'seed-2' });
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'survey', title: '観測条件', sources: '黒球の高さ・地面・移設', unknown: '高知の黒球の設置面', request_id: 'seed-3' });
  await addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'source', target: '#645', note: '比較の記録', request_id: 'seed-f1' });
  await addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'plan', target: 'moon-2', request_id: 'seed-f2' });
  // 実例の形：起点の直下の事実、照り返し → 2026年の検証 → そこから生まれた仮説、関係（支持・留保）
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'fact', title: '2026年も高い太陽で高め', value: '+0.97 K', cond: '太陽の高さ 55° 以上', request_id: 'seed-4' });
  await branch(env, REPO, 'メイン', { parent: 'bg-2', kind: 'verify', title: '2026年で C0 と R3 を比べた', target: 'R3', request_id: 'seed-5' });
  await branch(env, REPO, 'メイン', { parent: 'bg-6', kind: 'hypothesis', title: 'R3 の改善は肩代わり', claim: '別のずれを照り返しの項が肩代わりした', request_id: 'seed-6' });
  await addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'support', target: 'bg-6', note: '55° 以上で縮んだ', request_id: 'seed-f3' });
  await addRef(env, REPO, 'メイン', { card: 'bg-7', role: 'reserve', target: 'bg-6', request_id: 'seed-f4' });
  // 同じ2枚のあいだに関係が2本（支持と留保）：全体図で片方が消えないこと
  await addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'reserve', target: 'bg-6', part: '照り返しの項だけで説明できるか', request_id: 'seed-f5' });
  // 本番の黒球温度と同じ形（18 枚・31 本）
  await seedBlackGlobe(env, REPO, 'moon', 'bk', ['moon-1', 'moon-2', 'moon-3', 'ui-1']);
  // 負荷の確かめ（段階4）：300 枚・深さ 20
  await seedBig(env, REPO, 'moon', 'big');
  // 青果発注の例（アイデアマップ）：起点の案から 3 案
  await createMap(env, REPO, 'メイン', { project: 'moon', id: 'hz', title: '雨予報と発注', root: { title: '雨の予報が変わったとき、青果の発注判断をしやすくしたい', kind: 'idea' }, request_id: 'seed-hz' });
  for (const [t, r] of [['14時の予報と現在を並べる', 'hz-a'], ['降り始めがずれたら通知', 'hz-b'], ['前年の似た日を出す', 'hz-c']]) await branch(env, REPO, 'メイン', { parent: 'hz-1', kind: 'idea', title: t, desc: t, request_id: r });
  await addItem(env, REPO, 'メイン', 'wpe1', { id: 'cand-2', t: '条件待ちの項目', from: '2026-01-05' });
  // 完了条件が 0 件の工程（時系列で「条件未設定」になり、済みにならないこと）
  await setProject(env, REPO, 'メイン', 'empty', { name: '条件の無い工程', goals: [] });
  for (const q of ['見本の B 案でよいか', '#651 をマージしてよいか', '色は緑でよいか', '字幕を大きくするか']) await ask(env, REPO, 'メイン', q, { options: ['はい', 'あとで'] });
  const pub = new URL('../../public/', import.meta.url);
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    // 試験だけの入口：メインから質問を1つ足す（既読は D1 で共有されるので、ブラウザごとの回に新しい未読を置く）
    if (req.url!.startsWith('/__test/')) {
      const u = new URL(req.url!, 'http://x'), item = u.searchParams.get('item') || undefined;
      let made: { id: number } | undefined;
      if (u.pathname === '/__test/ask' && u.searchParams.get('prop')) await propose(env, REPO, 'メイン', `条件の無い工程に完了条件 ${Date.now()}`, [{ op: 'project', id: 'empty', patch: { goals: [['決める', 'todo']] } }], { why: '条件が無いと済みにできない' });
      if (u.pathname === '/__test/ask' && u.searchParams.get('appr')) made = await ask(env, REPO, 'メイン', `PR #104 をマージしてよいか ${Date.now()}`, { kind: 'approve', why: 'CI の test が success' });
      else if (u.pathname === '/__test/ask' && u.searchParams.get('card')) await ask(env, REPO, 'メイン', `複雑さの測り方を決める ${Date.now()}`, { options: ['既存の道具を組み合わせる', '独自の測り方を作る', '追加で調べる'], notes: ['実装が軽い', '自由だが保守が増える', '今は決めない'], why: '今の複雑さを数にして、PR ごとの増減を見つけるため', rec: '既存の道具を組み合わせる', rec_why: 'すぐ CI に入れられ、あとで足せる', impact: '測る仕組みと CI への組み込み方が決まる' });
      else if (u.pathname === '/__test/ask') made = await ask(env, REPO, 'メイン', `試験の質問 ${Date.now()}`, { options: ['はい', 'あとで'], item });
      if (u.pathname === '/__test/reply') await addComment(env, REPO, item!, 'メイン', '見ました。直しておきます');
      res.writeHead(200); res.end(made ? String(made.id) : 'ok'); return;
    }
    if (req.url!.startsWith('/api/')) {
      const r = new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers as HeadersInit, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
      const out = await handleApi(r, env);
      res.writeHead(out.status, { 'content-type': 'application/json', ...(out.headers.get('set-cookie') ? { 'set-cookie': out.headers.get('set-cookie')! } : {}) }); res.end(Buffer.from(await out.arrayBuffer())); return;
    }
    const f = req.url!.split('?')[0].match(/^\/([\w.-]+\.(js|webmanifest|png))$/);
    if (f) { res.writeHead(200, { 'content-type': { js: 'text/javascript', webmanifest: 'application/manifest+json', png: 'image/png' }[f[2]]! }); res.end(readFileSync(new URL(f[1], pub))); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(readFileSync(new URL('index.html', pub)));
  });
  await new Promise<void>(r => srv.listen(port, r));
  return srv;
}
