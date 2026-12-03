// 研究マップ（段階1）：枝を立てる・道筋・根拠と工程。#128 の信頼性ルール（再送・一括・件数で消さない）を研究カードでも確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED } from './fixture.ts';
import { history, importPlan } from '../src/plan.ts';
import { addRef, branch, cardText, createMap, getCard, listMaps, pathOf, readMap, RequestConflict } from '../src/research.ts';

const setup = async () => { const env = fakeEnv() as any; await importPlan(env, REPO, 'メイン', SEED as never); return env; };
const ROOT = { title: '高い太陽の下で、なぜ黒球温度を高めに推定する？', q: '太陽が高いときの過大推定はなぜ起きるか', scope: '高知、2026年4〜10月', note: 'Weather Note #725' };

test('研究を始める：研究・起点・最初の版を一括。同じ request_id・同じ中身は最初の研究、違う中身は競合', async () => {
  const env = await setup();
  await assert.rejects(createMap(env, REPO, '調査', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1' }), /メインと渡辺さん/);
  await assert.rejects(createMap(env, REPO, 'メイン', { project: 'nope', title: '黒球温度', root: ROOT, request_id: 'm1' }), /プロジェクト nope/);
  const a = await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  assert.deepEqual(a, { map: 'bg', card: 'bg-1', rev: 1, replayed: false });
  const b = await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg2' });
  assert.deepEqual(b, { map: 'bg', card: 'bg-1', rev: 1, replayed: true }, '送り直しは増やさず最初の ID と版');
  await assert.rejects(createMap(env, REPO, 'メイン', { project: 'moon', title: '別の研究', root: ROOT, request_id: 'm1' }), RequestConflict);
  assert.equal((await listMaps(env, REPO)).length, 1);
  const c = await getCard(env, REPO, 'bg-1');
  assert.equal(c!.kind, 'question'); assert.equal(c!.body.q, ROOT.q); assert.equal(c!.body.scope, ROOT.scope);
});

test('研究を始めるとき、履歴が書けなければ研究も起点も残さない（一括）', async () => {
  const env = await setup();
  await env.DB.prepare('ALTER TABLE plan_log RENAME TO plan_log_x').run();
  await assert.rejects(createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' }));
  await env.DB.prepare('ALTER TABLE plan_log_x RENAME TO plan_log').run();
  assert.equal((await listMaps(env, REPO)).length, 0);
  assert.equal(await getCard(env, REPO, 'bg-1'), null);
  // 失敗した request_id は使われていないので、同じ ID で作れる
  assert.equal((await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' })).replayed, false);
});

test('枝を立てる：照り返し・風・観測条件の 3 本。再送は同じ枝、違う中身は競合、ほかの枝は変わらない、担当は自分の枝の下に足せる', async () => {
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  const a = await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '照り返し', claim: '地面の照り返しを一定とする仮定が、偏りの一因', owner: '照り返し', request_id: 'b1' });
  const b = await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '風', claim: '対流の式と風の基準高さ', request_id: 'b2' });
  const c = await branch(env, REPO, '渡辺さん（画面）', { parent: 'bg-1', kind: 'survey', title: '観測条件', sources: '黒球の高さ・地面・移設の有無', request_id: 'b3' });
  assert.deepEqual([a.card, b.card, c.card], ['bg-2', 'bg-3', 'bg-4']);
  assert.deepEqual(await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '照り返し', claim: '地面の照り返しを一定とする仮定が、偏りの一因', owner: '照り返し', request_id: 'b1' }), { card: 'bg-2', map: 'bg', rev: 1, replayed: true });
  await assert.rejects(branch(env, REPO, 'メイン', { parent: 'bg-1', title: '種類なし', request_id: 'b9' }), /kind（種類）を明示/);
  await assert.rejects(branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '照り返し（別）', request_id: 'b1' }), RequestConflict);
  await assert.rejects(branch(env, REPO, 'メイン', { parent: '照り返し', kind: 'survey', title: 'x' }), /ID で指定/);
  await assert.rejects(branch(env, REPO, '風', { parent: 'bg-1', kind: 'survey', title: 'x' }), /親のカードの担当/);
  const d = await branch(env, REPO, '照り返し', { parent: 'bg-2', kind: 'verify', title: 'R3 を調整期間で試す', target: 'R3', criteria: '総合指標が 0.0100 K 以上よくなる', request_id: 'b4' });
  assert.equal(d.card, 'bg-5', '担当は自分の枝の下に足せる');
  const m = await readMap(env, REPO, 'bg');
  assert.equal(m.cards.length, 5);
  assert.equal(m.cards.find(x => x.id === 'bg-3')!.title, '風', '枝 A を足しても枝 B は変わらない');
  const p = pathOf(m.cards, 'bg-5');
  assert.deepEqual(p.path.map(x => x.id), ['bg-1', 'bg-2', 'bg-5']);
  assert.deepEqual(pathOf(m.cards, 'bg-2').siblings.map(x => x.id), ['bg-3', 'bg-4']);
});

test('根拠と工程へのリンク：URL・#番号・工程の項目。再送は同じリンク。カードの文に道筋・未確認・根拠・工程', async () => {
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '照り返し', claim: '照り返しを一定とする仮定', request_id: 'b1' });
  await branch(env, REPO, 'メイン', { parent: 'bg-2', kind: 'fact', title: '高い太陽の帯の偏り', value: '0.522 K 改善', cond: '太陽高度 55° 以上', unit: 'K', source: '#725', request_id: 'b2' });
  const r1 = await addRef(env, REPO, 'メイン', { card: 'bg-2', target: '#725', note: 'R3 の比較', request_id: 'f1' });
  assert.deepEqual(await addRef(env, REPO, 'メイン', { card: 'bg-2', target: '#725', note: 'R3 の比較', request_id: 'f1' }), { id: r1.id, replayed: true });
  await addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'plan', target: 'moon-2', request_id: 'f2' });
  await assert.rejects(addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'plan', target: 'nope' }), /工程の項目 nope/);
  await assert.rejects(addRef(env, REPO, 'メイン', { card: 'bg-1', target: 'javascript:alert(1)' }), /URL か #番号/);
  const sup = await addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'support', target: 'bg-3', note: '高い太陽の帯は改善', request_id: 'f3' });
  assert.ok(sup.id);
  await assert.rejects(addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'refute', target: 'bg-2' }), /自分自身/);
  await assert.rejects(addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'reserve', target: 'nope' }), /根拠のカード nope/);
  const t = cardText(await readMap(env, REPO, 'bg'), 'bg-2');
  assert.match(t, /道筋：\[bg-1\] 高い太陽[^\n]* → \[bg-2\] 照り返し/);
  assert.match(t, /説明：照り返しを一定とする仮定/); assert.match(t, /どうなれば支持：（書いていない）/); assert.match(t, /出典：#725（R3 の比較）/); assert.match(t, /支持の根拠：\[bg-3\] 高い太陽の帯の偏り（版 1）（高い太陽の帯は改善）/);
  assert.match(cardText(await readMap(env, REPO, 'bg'), 'bg-3'), /確認できた値・記述：0.522 K 改善[\s\S]*このカードを根拠にしている：\n  - \[bg-2\] 照り返し（支持の根拠）/);
  assert.match(cardText(await readMap(env, REPO, 'bg'), 'bg-1'), /工程：moon-2/);
  const notes = (await history(env, REPO, 'research:bg')).map(h => String(h.note));
  assert.ok(notes.includes('工程へのリンク') && notes.includes('支持の根拠をつないだ'), notes.join('|'));
});

test('済んだカードが 30 件を超えても、未判定のカードは読める（件数で消さない）', async () => {
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  for (let i = 0; i < 31; i++) await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'survey', title: `済む枝 ${i}`, request_id: `x${i}` });
  await env.DB.prepare("UPDATE research_cards SET work = 'closed', verdict = 'refute' WHERE repo = ? AND id != 'bg-1'").bind(REPO).run();
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: 'まだの枝', request_id: 'y' });
  const m = await readMap(env, REPO, 'bg');
  assert.ok(m.cards.some(c => c.title === 'まだの枝' && c.verdict === 'none'));
  assert.equal(m.cards.length, 33);
});

test('同時に関係を足しても、返す ID は自分が入れた関係（「最後に入った行」ではない）', async () => {
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  // 自分の書き込みが済んだ直後、ID を読み直す前に、別の AI が同じカードへ関係を足す
  const real = env.DB.batch.bind(env.DB);
  let sneak = true;
  env.DB.batch = async (ss: unknown[]) => {
    const out = await real(ss);
    if (sneak) { sneak = false; await real([env.DB.prepare("INSERT INTO research_refs (repo, card, card_rev, role, target, target_rev, note, by, at) VALUES (?,?,?,?,?,?,?,?,?)").bind(REPO, 'bg-1', 1, 'source', '#999', null, '別の AI', '風', '2026-12-03T00:00:00Z')]); }
    return out;
  };
  const mine = await addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'source', target: '#725', note: '原本', request_id: 'r1' });
  env.DB.batch = real;
  const row = await env.DB.prepare('SELECT target FROM research_refs WHERE id = ?').bind(mine.id).first();
  assert.equal(row.target, '#725', '返した ID の関係は、自分が足した #725');
  assert.equal((await readMap(env, REPO, 'bg')).refs.length, 2, '両方残る');
  // 送り直しも同じ ID
  assert.deepEqual(await addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'source', target: '#725', note: '原本', request_id: 'r1' }), { id: mine.id, replayed: true });
});

test('本番の黒球温度と同じ形（18 枚・関係 31 本）を起こせる。番号・親・関係の数が本番の報告どおり', async () => {
  const { seedBlackGlobe, BK_CARDS } = await import('./research-fixture.ts');
  const env = await setup();
  await seedBlackGlobe(env, REPO, 'moon', 'bk', ['moon-1', 'moon-2', 'moon-3', 'ui-1']);
  const m = await readMap(env, REPO, 'bk');
  assert.equal(m.cards.length, 18); assert.equal(m.refs.length, 31);
  for (const [n, p] of BK_CARDS) assert.equal(m.cards.find(c => c.id === `bk-${n}`)!.parent, `bk-${p}`);
  assert.deepEqual(pathOf(m.cards, 'bk-12').path.map(c => c.id), ['bk-1', 'bk-2', 'bk-11', 'bk-12'], '照り返し → 2026年の比較 → 肩代わり');
  const roles = m.refs.reduce((o: Record<string, number>, r) => ({ ...o, [r.role]: (o[r.role] ?? 0) + 1 }), {});
  assert.deepEqual(roles, { support: 1, reserve: 11, plan: 4, source: 15 });
});

test('アイデアから始める：起点は「案」。1行が原文として版 1 に残る。旧来の研究（問い）の再送の照合は変わらない', async () => {
  const env = await setup();
  const line = '雨の予報が変わったとき、青果の発注判断をしやすくしたい';
  const a = await createMap(env, REPO, '渡辺さん（画面）', { project: 'moon', title: line, root: { title: line, kind: 'idea' }, request_id: 'n1', id: 'hz' });
  assert.deepEqual(a, { map: 'hz', card: 'hz-1', rev: 1, replayed: false });
  assert.equal((await getCard(env, REPO, 'hz-1'))!.kind, 'idea');
  assert.equal((await createMap(env, REPO, '渡辺さん（画面）', { project: 'moon', title: line, root: { title: line, kind: 'idea' }, request_id: 'n1' })).replayed, true);
  await assert.rejects(createMap(env, REPO, 'メイン', { project: 'moon', title: 'x', root: { title: 'x', kind: 'fact' }, request_id: 'n2' }), /起点の種類は/);
  assert.equal((await listMaps(env, REPO)).find(m => m.id === 'hz')!.root_kind, 'idea');
  // 3 案を並べ、1 枝だけに問いを立てる。案には分かれた理由・目的へのつながりを任意で
  for (const [t, r] of [['前日14時の予報と現在を比較', 'i1'], ['降り始めがずれたら通知', 'i2'], ['前年の似た日を出す', 'i3']]) await branch(env, REPO, 'メイン', { parent: 'hz-1', kind: 'idea', title: t, request_id: r });
  await branch(env, REPO, 'メイン', { parent: 'hz-2', kind: 'question', title: '受信遅れと予報の変更をどう見分ける？', fork: '予報の受信遅れも調べる', aim: '予報の変更を誤認しないための前提', request_id: 'q1' });
  const m = await readMap(env, REPO, 'hz');
  assert.deepEqual(m.cards.filter(c => c.parent === 'hz-1').map(c => c.kind), ['idea', 'idea', 'idea']);
  const t = cardText(m, 'hz-5');
  assert.match(t, /分かれた理由：予報の受信遅れも調べる/);
  assert.match(t, /元の目的：\[hz-1\] 雨の予報が変わったとき[\s\S]*目的へのつながり：予報の変更を誤認しないための前提/);
  assert.match(cardText(m, 'hz-3'), /目的へのつながり：（まだ書いていない）/, '書いていなければ、自動で貢献を決めない');
  // 旧来の研究（起点が問い）は今までどおり
  const b = await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  assert.equal((await getCard(env, REPO, b.card))!.kind, 'question');
});

test('版の更新：期待する版が違えば上書きしない。初版は残り、当時の題名と中身で開ける。送り直しは同じ版', async () => {
  const { updateCard, readCardRev, RevConflict } = await import('../src/research.ts');
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'fact', title: '露場は芝', value: '芝、まわりに建物と木', request_id: 'b1' });
  await assert.rejects(updateCard(env, REPO, 'メイン', { card: 'bg-2', value: 'x', reason: '直す' }), /expected_rev/);
  await assert.rejects(updateCard(env, REPO, 'メイン', { card: 'bg-2', expected_rev: 1, value: 'x' }), /reason/);
  await assert.rejects(updateCard(env, REPO, '風', { card: 'bg-2', expected_rev: 1, value: 'x', reason: 'r' }), /メイン・渡辺さん・そのカードの担当/);
  const a = await updateCard(env, REPO, 'メイン', { card: 'bg-2', expected_rev: 1, title: '露場は芝（航空写真で見えたもの）', value: '芝、まわりに建物と木', interp: '黒球の正確な設置位置は未確認', reason: '見えたものと未確認を分ける', request_id: 'u1' });
  assert.deepEqual(a, { card: 'bg-2', rev: 2, replayed: false });
  assert.deepEqual(await updateCard(env, REPO, 'メイン', { card: 'bg-2', expected_rev: 1, title: '露場は芝（航空写真で見えたもの）', value: '芝、まわりに建物と木', interp: '黒球の正確な設置位置は未確認', reason: '見えたものと未確認を分ける', request_id: 'u1' }), { card: 'bg-2', rev: 2, replayed: true });
  // 版 1 を読んだまま直そうとした（同時に直された）：上書きしない
  await assert.rejects(updateCard(env, REPO, 'メイン', { card: 'bg-2', expected_rev: 1, value: '別の値', reason: '古い版から', request_id: 'u2' }), (e: unknown) => e instanceof RevConflict && (e as InstanceType<typeof RevConflict>).current === 2);
  const v1 = await readCardRev(env, REPO, 'bg-2', 1), v2 = await readCardRev(env, REPO, 'bg-2', 2);
  assert.equal(v1.title, '露場は芝'); assert.equal(v1.body.interp, undefined, '訂正前の記録が残る');
  assert.equal(v2.title, '露場は芝（航空写真で見えたもの）'); assert.equal(v2.body.interp, '黒球の正確な設置位置は未確認');
  assert.equal(v2.reason, '見えたものと未確認を分ける');
  // 空文字で欄を消す。変えるところが無ければ断る
  await updateCard(env, REPO, 'メイン', { card: 'bg-2', expected_rev: 2, interp: '', reason: '消す' });
  assert.equal((await getCard(env, REPO, 'bg-2'))!.body.interp, undefined);
  await assert.rejects(updateCard(env, REPO, 'メイン', { card: 'bg-2', expected_rev: 3, value: '芝、まわりに建物と木', reason: '同じ' }), /変えるところがありません/);
});

test('作業の状態と判定は版とは別。判定を変えるには理由。人が確かめた出典・留保の効く部分・検証の続き', async () => {
  const { setState } = await import('../src/research.ts');
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '黒球温度', root: ROOT, request_id: 'm1', id: 'bg' });
  await branch(env, REPO, 'メイン', { parent: 'bg-1', kind: 'hypothesis', title: '照り返し', request_id: 'b1' });
  await branch(env, REPO, 'メイン', { parent: 'bg-2', kind: 'verify', title: 'R1・R2・R3', request_id: 'b2' });
  await branch(env, REPO, 'メイン', { parent: 'bg-2', kind: 'verify', title: '2026年で R3', request_id: 'b3' });
  assert.deepEqual(await setState(env, REPO, 'メイン', { card: 'bg-3', work: 'result' }), { card: 'bg-3', work: 'result', verdict: 'none', changed: true });
  await assert.rejects(setState(env, REPO, 'メイン', { card: 'bg-2', verdict: 'partial' }), /理由/);
  await setState(env, REPO, 'メイン', { card: 'bg-2', verdict: 'partial', reason: '55°以上は縮んだが肩代わりの疑い' });
  assert.equal((await getCard(env, REPO, 'bg-2'))!.rev, 1, '状態を変えても版は増えない');
  // 人が確かめた出典（URL なし）
  await assert.rejects(addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'source', target: 'human', seen: { who: '渡辺さん' } }), /seen\.date/);
  await addRef(env, REPO, 'メイン', { card: 'bg-1', role: 'source', target: 'human', seen: { who: '渡辺さん', date: '2026-12-03', what: 'Google アースの航空写真で露場', limits: '黒球の正確な位置は見えない' }, request_id: 'h1' });
  // 留保の効く部分、検証の続き
  await addRef(env, REPO, 'メイン', { card: 'bg-2', role: 'reserve', target: 'bg-4', part: '照り返しの項だけで説明できるか', request_id: 'p1' });
  await addRef(env, REPO, 'メイン', { card: 'bg-4', role: 'continues', target: 'bg-3', request_id: 'c1' });
  await assert.rejects(addRef(env, REPO, 'メイン', { card: 'bg-4', role: 'adopt', target: 'bg-3' }), /比較・判断から作ります/);
  const m = await readMap(env, REPO, 'bg');
  assert.match(cardText(m, 'bg-1'), /出典（人の確認）：渡辺さん・2026-12-03：Google アースの航空写真で露場（限界：黒球の正確な位置は見えない）/);
  assert.match(cardText(m, 'bg-2'), /留保：\[bg-4\] 2026年で R3（版 1）（効く部分：照り返しの項だけで説明できるか）/);
  assert.match(cardText(m, 'bg-4'), /検証の続き：\[bg-3\] R1・R2・R3（版 1）/);
});

test('比較と判断：同じ問いの候補を同じ基準で比べ、採用・保留・見送りを理由と見直しの条件つきで残す。版は当時のまま、前の判断は消さない、工程は動かない', async () => {
  const { createCompare, createDecision, updateCard, latestOutcome } = await import('../src/research.ts');
  const { loadPlan } = await import('../src/plan.ts');
  const env = await setup();
  const before = JSON.stringify((await loadPlan(env, REPO)).items);
  await createMap(env, REPO, 'メイン', { project: 'moon', title: '雨予報と発注', root: { title: '雨の予報が変わったとき、青果の発注判断をしやすくしたい', kind: 'idea' }, request_id: 'm1', id: 'hz' });
  for (const [t, r] of [['14時の予報と現在を並べる', 'a'], ['降り始めがずれたら通知', 'b'], ['前年の似た日を出す', 'c']]) await branch(env, REPO, 'メイン', { parent: 'hz-1', kind: 'idea', title: t, request_id: r });
  await assert.rejects(createCompare(env, REPO, 'メイン', { parent: 'hz-1', criteria: '発注時点からの変化が一目で分かる', candidates: [{ card: 'hz-2' }] }), /2 つ以上/);
  const cmp = await createCompare(env, REPO, 'メイン', { parent: 'hz-1', criteria: '発注時点からの変化が一目で分かる', candidates: [{ card: 'hz-2', fact: '14時の予報は保存している' }, { card: 'hz-3', view: '役立つ可能性', unknown: '通知を出す条件' }, { card: 'hz-4' }], request_id: 'cmp' });
  assert.equal(cmp.card, 'hz-5');
  const outs = [
    { card: 'hz-2', verdict: 'adopt', reason: '発注時点からどこが変わったか一目で確認できる' },
    { card: 'hz-3', verdict: 'hold', reason: '通知の条件が未確認', revisit: 'ずれが実際に発注判断を変えた例が集まったら' },
    { card: 'hz-4', verdict: 'drop', reason: '直近の変更を知る目的には遠い', revisit: '売れ方の比較を別の問いとして扱うとき' },
  ];
  await assert.rejects(createDecision(env, REPO, 'メイン', { parent: 'hz-1', compare: 'hz-5', outcomes: [{ card: 'hz-3', verdict: 'hold', reason: 'x' }] }), /見直しの条件/);
  await assert.rejects(createDecision(env, REPO, 'メイン', { parent: 'hz-1', compare: 'hz-5', outcomes: [{ card: 'hz-1', verdict: 'adopt', reason: 'x' }] }), /候補ではありません/);
  await assert.rejects(createDecision(env, REPO, '風', { parent: 'hz-1', compare: 'hz-5', outcomes: outs }), /メインと渡辺さん/);
  // 選ばなかった案を記録から漏らさない：3 案のうち 1 案の採用だけでは保存しない
  await assert.rejects(createDecision(env, REPO, 'メイン', { parent: 'hz-1', compare: 'hz-5', outcomes: [outs[0]] }), /候補は全部[^（]*（まだ：hz-3・hz-4）/);
  // 判断の前に候補が直されても、採否は比較で固定した版につく
  await updateCard(env, REPO, 'メイン', { card: 'hz-2', expected_rev: 1, desc: '前日14時と今を2列で', reason: '具体に' });
  const d = await createDecision(env, REPO, 'メイン', { parent: 'hz-1', compare: 'hz-5', outcomes: outs, why: '直近の変化を誤認しない', request_id: 'd1' });
  assert.equal(d.card, 'hz-6');
  let m = await readMap(env, REPO, 'hz');
  assert.equal(m.refs.find(r => r.card === 'hz-6' && r.role === 'adopt')!.target_rev, 1, '当時の版（比較で固定した版）');
  assert.equal(m.refs.find(r => r.card === 'hz-6' && r.role === 'compared')!.target, 'hz-5');
  // 照らした問いの版も固定する：あとで目的を書き直しても、判断と比較は当時の問いの版を指す
  assert.deepEqual([m.refs.find(r => r.card === 'hz-6' && r.role === 'about')!.target, m.refs.find(r => r.card === 'hz-6' && r.role === 'about')!.target_rev], ['hz-1', 1]);
  assert.equal(m.refs.find(r => r.card === 'hz-5' && r.role === 'about')!.target_rev, 1);
  await updateCard(env, REPO, 'メイン', { card: 'hz-1', expected_rev: 1, aim: '発注の判断を誤らない', reason: '目的を書き足す' });
  m = await readMap(env, REPO, 'hz');
  assert.equal(m.refs.find(r => r.card === 'hz-6' && r.role === 'about')!.target_rev, 1, '書き直しても判断は版 1 のまま');
  assert.match(cardText(m, 'hz-6'), /照らした問い：\[hz-1\] [^（]*（版 1・今は版 2）/);
  assert.equal(latestOutcome(m, 'hz-4')!.role, 'drop');
  const t = cardText(m, 'hz-1');
  assert.match(t, /判断の履歴：\n  - \[hz-6\] 判断：雨の予報[^：]*：14時の予報と現在を並べる＝採用・降り始めがずれたら通知＝保留・前年の似た日を出す＝見送り/);
  assert.match(cardText(m, 'hz-4'), /判断：見送り（\[hz-6\]・直近の変更を知る目的には遠い・見直しの条件：売れ方の比較を別の問いとして扱うとき）/);
  // 結論を変える：前の判断を指す新しい判断。前は消えない
  await createDecision(env, REPO, 'メイン', { parent: 'hz-1', compare: 'hz-5', outcomes: [outs[0], { card: 'hz-3', verdict: 'adopt', reason: '例が集まった' }, outs[2]], supersedes: 'hz-6', request_id: 'd2' });
  m = await readMap(env, REPO, 'hz');
  assert.equal(latestOutcome(m, 'hz-3')!.role, 'adopt');
  assert.equal(latestOutcome(m, 'hz-4')!.card, 'hz-7', '置き換えた判断の採否は「最新」に数えない（新しい判断の見送り）');
  assert.ok(m.cards.some(c => c.id === 'hz-6'), '前の判断は残る');
  assert.match(cardText(m, 'hz-1'), /\[hz-6\][^\n]*（置き換え済み）/);
  assert.equal(JSON.stringify((await loadPlan(env, REPO)).items), before, '判断を書いても工程は動かない');
  // 比較・判断は枝を立てるだけでは作らない
  await assert.rejects(branch(env, REPO, 'メイン', { parent: 'hz-1', kind: 'decide', title: 'x' }), /ひとまとまりで作ります/);
});

test('負荷の確かめ用の 300 枚：深さ 20（L21）の一本道と、幅の広い枝が作れる', async () => {
  const { seedBig } = await import('./research-fixture.ts');
  const env = await setup();
  const r = await seedBig(env, REPO, 'moon', 'big');
  assert.equal(r.total, 300); assert.equal(r.deepest, 'big-26');
  const m = await readMap(env, REPO, 'big');
  assert.equal(m.cards.length, 300);
  assert.equal(pathOf(m.cards, 'big-26').path.length, 21);
});

test('今の見立て：案・仮説に5段階（有力・採用を検討・追加調査・根拠不足・まだ見ていない）。理由が要り、履歴に残る。親では有力の順に並び、判断があれば判断も出す', async () => {
  const { setStance, standings } = await import('../src/research.ts');
  const env = await setup();
  await createMap(env, REPO, 'メイン', { project: 'moon', id: 'hz', title: '雨予報と発注', root: { title: '発注判断をしやすく', kind: 'idea' }, request_id: 'm' });
  for (const [t, r] of [['A 案', 'a'], ['B 案', 'b'], ['C 案', 'c'], ['D 案', 'd']]) await branch(env, REPO, 'メイン', { parent: 'hz-1', kind: 'idea', title: t, request_id: r });
  await branch(env, REPO, 'メイン', { parent: 'hz-4', kind: 'survey', title: 'C 案の調べ', request_id: 's' });
  await branch(env, REPO, 'メイン', { parent: 'hz-4', kind: 'fact', title: 'C 案の事実', request_id: 'f' });
  await assert.rejects(setStance(env, REPO, 'メイン', { card: 'hz-2', stance: 'weak' }), /why/);
  await assert.rejects(setStance(env, REPO, 'メイン', { card: 'hz-6', stance: 'strong', why: 'x' }), /案と仮説/);
  await assert.rejects(setStance(env, REPO, 'メイン', { card: 'hz-2', stance: 'best', why: 'x' }), /stance/);
  await setStance(env, REPO, 'メイン', { card: 'hz-2', stance: 'weak', why: '根拠不足', next: '前年の例を集める' });
  await setStance(env, REPO, 'メイン', { card: 'hz-4', stance: 'consider', why: '採用を検討', next: '並行して調査' });
  await setStance(env, REPO, 'メイン', { card: 'hz-3', stance: 'strong', why: '今のところ妥当' });
  await addRef(env, REPO, 'メイン', { card: 'hz-3', role: 'support', target: 'hz-7', request_id: 'r1' });
  assert.deepEqual(await setStance(env, REPO, 'メイン', { card: 'hz-3', stance: 'strong', why: '今のところ妥当' }), { card: 'hz-3', stance: 'strong', changed: false });
  const m = await readMap(env, REPO, 'hz');
  const ss = standings(m, 'hz-1');
  assert.deepEqual(ss.map(x => [x.card.id, x.stance]), [['hz-3', 'strong'], ['hz-4', 'consider'], ['hz-2', 'weak'], ['hz-5', 'none']], '有力が先、まだ見ていないは最後');
  assert.deepEqual([ss[0].support, ss[1].open], [1, 1], '支持の本数・済んでいない調べ');
  const t = cardText(m, 'hz-1');
  assert.match(t, /今の見立て（案ごと、有力が先）：\n  - \[hz-3\] B 案：有力（今のところ妥当）・今のところ妥当（支持 1[^\n]*\n  - \[hz-4\] C 案：採用を検討（並行して調査）・採用を検討・次：並行して調査[^\n]*\n  - \[hz-2\] A 案：根拠不足（見送り候補）[^\n]*\n  - \[hz-5\] D 案：まだ見ていない/);
  assert.match(cardText(m, 'hz-2'), /今の見立て：根拠不足（見送り候補）（根拠不足）\n次に確かめること：前年の例を集める/);
  assert.equal((await getCard(env, REPO, 'hz-2'))!.rev, 1, '見立てでは版は増えない');
  assert.ok((await history(env, REPO, 'research:hz')).some(h => /見立て：まだ見ていない → 有力/.test(String(h.note))), '履歴に前と後');
});
