// 起案 → 影響評価 → ロードマップ（v3-d）：変える前と後を同じ決め方で比べ、承認のあとにメインが反映する
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEnv } from './fakeenv.ts';
import { REPO, SEED } from './fixture.ts';
import { addItem, answer, getItem, history, importPlan, interrupt, listQuestions, planView, setItem, setProject } from '../src/plan.ts';
import { applyProposal, impact, propose, proposalStates } from '../src/propose.ts';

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
  await assert.rejects(answer(env, REPO, r.id, '承認する'), /もう答えがあります：「待つ」/, '別の答えは断る（競合）');
  await answer(env, REPO, r.id, '待つ'); // 同じ答えの送り直しは何もしない
  await answer(env, REPO, r.id, '承認する', '渡辺さん', { replace: true });
  await assert.rejects(applyProposal(env, REPO, '調査', r.id), /メインだけ/);
  await applyProposal(env, REPO, 'メイン', r.id);
  assert.equal((await getItem(env, REPO, inb.id))!.project, 'moon');
  assert.match(String((await history(env, REPO, 'item:' + inb.id))[0].note), /提案 Q\d+ を反映（承認：渡辺さん）/);
  // 送り直しは二重に書かず、反映済みとして返す（rel-1）
  const again = await applyProposal(env, REPO, 'メイン', r.id);
  assert.equal(again.replayed, true);
  assert.equal((await history(env, REPO, 'item:' + inb.id)).filter(h => /提案 Q\d+ を反映/.test(String(h.note))).length, 1, '履歴も一度だけ');
  // 承認のあとに工程が動く
  const r2 = await propose(env, REPO, 'メイン', '月の工程のあとに 1日の画面', [{ op: 'project', id: 'ui', patch: { after: ['moon'] } }]);
  await answer(env, REPO, r2.id, '承認する');
  await setProject(env, REPO, 'メイン', 'moon', { goals: [['実機確認', 'done']] });
  await assert.rejects(applyProposal(env, REPO, 'メイン', r2.id), /影響が変わりました/);
  assert.equal((await planView(env, REPO, { sync: false })).projects.find(p => p.id === 'ui')!.after, undefined);
});

test('承認依頼は prs の PR の状態で閉じる：マージで承認済み、マージされずに閉じたら承認されずに閉じた。開いている・PR でない番号は決めない', async () => {
  const env = await setup();
  const put = (n: number, pr: number, state: string, merged: string | null) => env.DB.prepare('INSERT INTO gh_items (repo, n, pr, state, draft, merged_at, created_at, closed_at, title, tasks, updated_at) VALUES (?,?,?,?,0,?,?,?,?,?,?)').bind(REPO, n, pr, state, merged, '2026-12-01T00:00:00Z', merged, 't', '[]', '2026-12-01T00:00:00Z').run();
  await put(700, 1, 'closed', '2026-12-02T00:00:00Z'); await put(701, 1, 'open', null); await put(702, 1, 'closed', null); await put(703, 0, 'open', null); await put(704, 1, 'closed', '2026-12-02T00:00:00Z');
  const { ask } = await import('../src/plan.ts');
  const a = await ask(env, REPO, 'メイン', 'PR #700 をマージしてよいか', { kind: 'approve', prs: [700] });
  const b = await ask(env, REPO, 'メイン', 'PR #701 をマージしてよいか', { kind: 'approve', prs: ['#701'] });
  const c = await ask(env, REPO, 'メイン', 'PR #702 をマージしてよいか', { kind: 'approve', prs: [702] });
  const d = await ask(env, REPO, 'メイン', 'PR #704 と issue #703 の件', { kind: 'approve', prs: [704, 703] });
  const e = await ask(env, REPO, 'メイン', 'PR #700 と #701 をマージしてよいか', { kind: 'approve', prs: [700, 701] });
  // 12/5 weather-note-cf Q158：マージ以外の承認で、文に参照の PR（マージ済み）があっても閉じない
  const f = await ask(env, REPO, 'メイン', '評価の期間を一度だけ流す（候補は PR #700 の調整の結果.md）', { kind: 'approve' });
  const v = await planView(env, REPO, { sync: false });
  const q = (id: number) => v.questions.find(x => x.id === id)!;
  assert.equal(q(a.id).answer, '承認済み（#700 のマージで確認）'); assert.equal(q(a.id).answered_by, 'GitHub（自動）'); assert.ok(q(a.id).seen_at, 'メインの「まだ読んでいない答え」に出さない');
  assert.equal(q(b.id).answer, null); assert.deepEqual(q(b.id).prs, [701], '"#701" の形でも番号に');
  assert.equal(q(c.id).answer, '承認されずに閉じた（#702 はマージされずに閉じた）');
  assert.equal(q(d.id).answer, null, 'PR でない番号が混じれば決めない');
  assert.equal(q(e.id).answer, null, '全部マージされるまで決めない');
  assert.equal(q(f.id).answer, null, '文の #番号は参照。prs が無ければ自動では閉じない');
  await assert.rejects(ask(env, REPO, 'メイン', '色を決める', { prs: [700] }), /承認依頼（kind="approve"）だけ/);
  await assert.rejects(ask(env, REPO, 'メイン', 'x', { kind: 'approve', prs: ['abc'] }), /prs は PR の番号/);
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

test('提案の状態（P2）：答え待ち・承認済み・反映済み・承認されなかった・再提示が必要・反映に失敗。差は承認したときの形のまま', async () => {
  const env = await setup();
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'b', t: '絵を描く' });
  const p1 = await propose(env, REPO, 'メイン', '待つ', [{ op: 'set', id: 'a', patch: { prio: 'high' } }]);
  const p2 = await propose(env, REPO, 'メイン', '承認', [{ op: 'set', id: 'a', patch: { prio: 'mid' } }]);
  const p3 = await propose(env, REPO, 'メイン', '反映', [{ op: 'set', id: 'b', patch: { prio: 'low' } }]);
  const p4 = await propose(env, REPO, 'メイン', '断る', [{ op: 'set', id: 'b', patch: { prio: 'high' } }]);
  const p5 = await propose(env, REPO, 'メイン', '動く', [{ op: 'set', id: 'a', patch: { deps: ['b'] } }]);
  const p6 = await propose(env, REPO, 'メイン', '失敗', [{ op: 'set', id: 'b', patch: { s: 'doing' } }]);
  await answer(env, REPO, p2.id, '承認する'); await answer(env, REPO, p3.id, '承認する'); await applyProposal(env, REPO, 'メイン', p3.id);
  await answer(env, REPO, p4.id, '待つ'); await answer(env, REPO, p5.id, '承認する'); await answer(env, REPO, p6.id, '承認する');
  await setItem(env, REPO, 'メイン', 'b', { s: 'done' }); // p5 の影響が変わる（b が済むと a は止まらない）
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['予算', 'todo']] }); // p6 は着手条件で断られる
  await assert.rejects(applyProposal(env, REPO, 'メイン', p6.id), /反映に失敗|影響が変わりました/);
  const st = Object.fromEntries((await proposalStates(env, REPO)).map(x => [x.id, x]));
  assert.equal(st[p1.id].state, 'wait'); assert.equal(st[p2.id].state, 'approved'); assert.equal(st[p3.id].state, 'applied');
  assert.equal(st[p4.id].state, 'declined'); assert.equal(st[p5.id].state, 'stale'); assert.match(String(st[p5.id].note), /影響が変わった/);
  assert.ok(['stale', 'failed'].includes(st[p6.id].state));
  assert.equal(st[p1.id].diff[0][0], '着手候補', '差は見出しと行の形');
  await assert.rejects(answer(env, REPO, p3.id, '待つ', '渡辺さん', { replace: true }), /もう反映/);
});

test('反映の途中で断られたら「反映に失敗」と理由・何件目までを残す', async () => {
  const env = await setup();
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['予算', 'todo']] });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める' });
  const r = await propose(env, REPO, 'メイン', '二つ', [{ op: 'set', id: 'a', patch: { prio: 'high' } }, { op: 'set', id: 'a', patch: { s: 'doing' } }]);
  await answer(env, REPO, r.id, '承認する');
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /反映に失敗：2 件のうち 2 件目で止まった：.*着手条件「予算」.*書いた 1 件は元に戻した/);
  const st = (await proposalStates(env, REPO)).find(x => x.id === r.id)!;
  assert.equal(st.state, 'failed'); assert.match(String(st.note), /2 件目で止まった/);
  assert.equal((await getItem(env, REPO, 'a'))!.prio, undefined, '1 件目（優先度）も戻っている');
});

test('反映は全件そろうか何もしないか（rel-1）：足した項目・変えた項目・プロジェクトを、途中で失敗したら全部元に戻す。ほかの人がその間に書いた行には触れない', async () => {
  const env = await setup();
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['予算', 'todo']] });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'b', t: '絵を描く', note: '前から' });
  const before = await planView(env, REPO, { sync: false });
  const r = await propose(env, REPO, 'メイン', '三つと失敗', [
    { op: 'add', project: 'moon', item: { id: 'c', t: '新しい工程' } },
    { op: 'set', id: 'a', patch: { prio: 'high', note: '書き換え' } },
    { op: 'project', id: 'ui', patch: { after: ['moon'] } },
    { op: 'set', id: 'a', patch: { s: 'doing' } }, // 着手条件で断られる
  ]);
  await answer(env, REPO, r.id, '承認する');
  // 反映の途中で、ほかのスレッドが b を書く（この行は戻さない）
  const raw = (env as { DB: { prepare: (q: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } } }).DB;
  const orig = raw.prepare; let hooked = false;
  raw.prepare = (q: string) => {
    const st = orig(q);
    if (!hooked && /INSERT INTO plan_items/.test(q)) { hooked = true; const b0 = st.bind; st.bind = (...a: unknown[]) => { const bs = b0.apply(st, a); const r0 = bs.run; bs.run = async () => { const x = await r0.apply(bs); await orig("UPDATE plan_items SET data = json_set(data, '$.note', 'ほかが書いた'), updated_by = '調査', updated_at = ? WHERE repo = ? AND id = 'b'").bind(new Date().toISOString(), REPO).run(); return x; }; return bs; }; }
    return st;
  };
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /4 件のうち 4 件目で止まった.*書いた 3 件は元に戻した/);
  raw.prepare = orig;
  assert.equal(await getItem(env, REPO, 'c'), null, '足した項目は消えている');
  const a = (await getItem(env, REPO, 'a'))!; assert.equal(a.prio, undefined); assert.equal(a.note, undefined);
  assert.equal((await planView(env, REPO, { sync: false })).projects.find(p => p.id === 'ui')!.after, before.projects.find(p => p.id === 'ui')!.after);
  assert.equal((await getItem(env, REPO, 'b'))!.note, 'ほかが書いた', 'ほかの人の書き込みは残る');
  assert.match(String((await history(env, REPO, 'question:' + r.id))[0].note), /反映をやめて元に戻した/);
  // 直して出し直せば、反映できる（印は残っていない）
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['予算', 'done']] });
  const r2 = await propose(env, REPO, 'メイン', '出し直し', [{ op: 'set', id: 'a', patch: { s: 'doing' } }]);
  await answer(env, REPO, r2.id, '承認する');
  assert.equal((await applyProposal(env, REPO, 'メイン', r2.id)).replayed, false);
});

test('工程の版で競合を見つける（rel-1）：影響を確かめてから書き終えるまでに、ほかが工程を書いたら（同じメインでも）反映せず、この反映の分だけ戻す', async () => {
  const env = await setup();
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める' });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'b', t: '絵を描く' });
  const r = await propose(env, REPO, 'メイン', '二つ', [{ op: 'set', id: 'a', patch: { prio: 'high' } }, { op: 'add', project: 'moon', item: { id: 'c', t: '新しい' } }]);
  await answer(env, REPO, r.id, '承認する');
  const DB = (env as { DB: { prepare: (q: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } } }).DB;
  const orig = DB.prepare; let hooked = false;
  DB.prepare = (q: string) => {
    const st = orig(q);
    if (!hooked && /INSERT INTO plan_items/.test(q)) { hooked = true; const b0 = st.bind; st.bind = (...a: unknown[]) => { const bs = b0.apply(st, a); const r0 = bs.run; bs.run = async () => { const x = await r0.apply(bs); await setItem(env, REPO, 'メイン', 'b', { prio: 'low' }, '別の話で'); return x; }; return bs; }; }
    return st;
  };
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /反映のあいだに、ほかが工程を書いた（メイン が b）.*書いた 2 件は元に戻した/);
  DB.prepare = orig;
  assert.equal((await getItem(env, REPO, 'a'))!.prio, undefined, 'この反映の分は戻す');
  assert.equal(await getItem(env, REPO, 'c'), null);
  assert.equal((await getItem(env, REPO, 'b'))!.prio, 'low', '同じメインでも、ほかの書き込みは残す');
  assert.equal((await proposalStates(env, REPO)).find(x => x.id === r.id)!.state, 'failed');
});

test('同じ提案を同時に二度反映しない（rel-1）：反映中の印があれば断る。5 分たった印は切れている', async () => {
  const env = await setup();
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材を集める' });
  const r = await propose(env, REPO, 'メイン', '一つ', [{ op: 'set', id: 'a', patch: { prio: 'high' } }]);
  await answer(env, REPO, r.id, '承認する');
  const DB = (env as { DB: { prepare: (q: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } } }).DB;
  await DB.prepare('UPDATE plan_questions SET applying_at = ? WHERE id = ?').bind(new Date().toISOString(), r.id).run();
  await assert.rejects(applyProposal(env, REPO, 'メイン', r.id), /ほかで反映中/);
  assert.equal((await getItem(env, REPO, 'a'))!.prio, undefined);
  await DB.prepare('UPDATE plan_questions SET applying_at = ? WHERE id = ?').bind(new Date(Date.now() - 6 * 60e3).toISOString(), r.id).run();
  await applyProposal(env, REPO, 'メイン', r.id);
  assert.equal((await getItem(env, REPO, 'a'))!.prio, 'high');
});

test('段階はプロジェクトでなく項目に：プロジェクトを消す（drop_project）は、項目と after が残っていれば断り、消した中身は履歴に残る', async () => {
  const env = await setup();
  await setProject(env, REPO, 'メイン', 'p0', { name: 'P0', goals: [['a', 'done']] });
  await setProject(env, REPO, 'メイン', 'p1', { name: 'P1', goals: [['b', 'done']], after: ['p0'] });
  await addItem(env, REPO, 'メイン', 'p1', { id: 'x', t: 'P1 の項目' });
  await assert.rejects(impact(env, REPO, [{ op: 'drop_project', id: 'p1', why: 'x' }]), /まだ項目があります/);
  await assert.rejects(impact(env, REPO, [{ op: 'drop_project', id: 'p0', why: 'x' }]), /P1 の after に無いプロジェクト p0/);
  await assert.rejects(impact(env, REPO, [{ op: 'set', id: 'x', patch: { project: 'p0' } }, { op: 'drop_project', id: 'p1', why: '' }]), /why/);
  const ch = [{ op: 'set' as const, id: 'x', patch: { project: 'p0' } }, { op: 'drop_project' as const, id: 'p1', why: '渡辺さん 12/3「そちらでお願いします」' }];
  const im = await impact(env, REPO, ch);
  assert.match(im.text, /プロジェクトを消す：P1（p1）/); assert.match(im.text, /− プロジェクトがなくなる：P1/);
  const r = await propose(env, REPO, 'メイン', 'まとめる', ch);
  await applyProposal(env, REPO, 'メイン', r.id, 'チャットで OK');
  const v = await planView(env, REPO, { sync: false });
  assert.ok(!v.projects.some(p => p.id === 'p1')); assert.equal(v.items.find(x => x.id === 'x')!.project, 'p0');
  const h = await history(env, REPO, 'project:p1');
  assert.match(String(h[0].note), /消した：渡辺さん 12\/3/); assert.ok(h[0].before);
});

test('プロジェクトを消すのと履歴は一緒に：履歴が書けなければ消さない', async () => {
  const env = await setup();
  await setProject(env, REPO, 'メイン', 'p9', { name: 'P9', goals: [['a', 'done']] });
  const { removeProject } = await import('../src/plan.ts');
  await env.DB.prepare('ALTER TABLE plan_log RENAME TO plan_log_x').run();
  await assert.rejects(removeProject(env, REPO, 'メイン', 'p9', '試験'));
  await env.DB.prepare('ALTER TABLE plan_log_x RENAME TO plan_log').run();
  assert.ok((await planView(env, REPO, { sync: false })).projects.some(p => p.id === 'p9'), '履歴が書けなかったので消えていない');
  await removeProject(env, REPO, 'メイン', 'p9', '試験');
  assert.ok(!(await planView(env, REPO, { sync: false })).projects.some(p => p.id === 'p9'));
  assert.match(String((await history(env, REPO, 'project:p9'))[0].note), /消した：試験/);
});

test('未解決の提案は、済んだ提案が 30 件を超えても質問の一覧と提案の状態から落ちない', async () => {
  const env = await setup();
  await setProject(env, REPO, 'メイン', 'moon', { entry: [['予算', 'todo']] });
  await addItem(env, REPO, 'メイン', 'moon', { id: 'a', t: '素材' });
  const bad = await propose(env, REPO, 'メイン', '失敗する', [{ op: 'set', id: 'a', patch: { prio: 'high' } }, { op: 'set', id: 'a', patch: { s: 'doing' } }]);
  await answer(env, REPO, bad.id, '承認する');
  await assert.rejects(applyProposal(env, REPO, 'メイン', bad.id));
  for (let i = 0; i < 31; i++) {
    const r = await propose(env, REPO, 'メイン', `済む ${i}`, [{ op: 'set', id: 'a', patch: { note: `メモ ${i}` } }]);
    await applyProposal(env, REPO, 'メイン', r.id, 'OK');
  }
  const st = await proposalStates(env, REPO);
  assert.equal(st.find(x => x.id === bad.id)?.state, 'failed', '失敗した提案は残る');
  assert.equal(st.filter(x => x.state === 'applied').length, 30, '済んだものは 30 件まで');
  assert.ok((await listQuestions(env, REPO)).some(q => q.id === bad.id), '質問の一覧にも残る（ホームが拾う）');
});
