// 画面のテスト：工程表を、スマホの幅と PC の幅で開き、ページのエラーが無いことと、主な流れを確かめる。
// WebKit は iPhone の Safari・Chrome と同じ中身。E2E_BROWSERS で選ぶ（既定 chromium,webkit）。入っていないものは飛ばす
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit, type Browser } from 'playwright';
import { start } from './server.ts';

const PORT = 8790, URL0 = `http://localhost:${PORT}/`;
const kinds = (process.env.E2E_BROWSERS || 'chromium,webkit').split(',');
let srv: Awaited<ReturnType<typeof start>>;
before(async () => { srv = await start(PORT); });
after(() => srv.close());

// noSW：送信を止めて確かめるテスト用。WebKit では、サービスワーカーのついたページの送信を page.route で止められない
/** 共有 URL（#research/…）から開く：履歴も保存状態もない新しいページ */
async function openAt(b: Browser, hash: string) {
  const pg = await b.newPage({ viewport: { width: 390, height: 844 } }), errs: string[] = [];
  pg.on('pageerror', e => errs.push(String(e)));
  await pg.goto(URL0 + hash);
  await pg.waitForSelector('#gate:not([hidden])');
  await pg.fill('#tok', 'adm'); await pg.click('#saveTok');
  await pg.waitForSelector('#rsv .rs-path');
  return { pg, errs };
}
async function open(b: Browser, width: number, noSW = false) {
  const pg = await b.newPage({ viewport: { width, height: 844 }, ...(noSW ? { serviceWorkers: 'block' as const } : {}) }), errs: string[] = [];
  pg.on('pageerror', e => errs.push(String(e)));
  await pg.goto(URL0);
  await pg.waitForSelector('#gate:not([hidden])');
  await pg.fill('#tok', 'adm'); await pg.click('#saveTok');
  await pg.waitForSelector('.room');
  return { pg, errs };
}

for (const k of kinds) {
  const launcher = k === 'webkit' ? webkit : chromium;
  let b: Browser | null = null;
  try { b = await launcher.launch(); } catch { test(`${k}：ブラウザが入っていないので飛ばす`, { skip: true }, () => {}); continue; }
  after(() => b!.close());

  test(`${k}：トーク：アプリ → スレッド → メインで答える。未読と未回答は別、探す・済み・対応一覧`, async () => {
    await fetch(`${URL0}__test/ask`); await fetch(`${URL0}__test/ask?card=1`); await fetch(`${URL0}__test/ask?appr=1`); await fetch(`${URL0}__test/ask?prop=1`);
    const { pg, errs } = await open(b!, 390);
    assert.match(await pg.locator('#nb-talk').innerText(), /^\d+$/, '下のタブに未読の数');
    assert.match(await pg.locator('#talk').innerText(), /あなたの番[\s\S]*承認[\s\S]*承認待ち[\s\S]*PR #104 をマージしてよいか[\s\S]*判断・確認/, 'ホームで承認は判断と分ける');
    const app = pg.locator('[data-app]').first();
    assert.match(await app.innerText(), /未回答/);
    await app.click();
    const main = pg.locator('[data-room="@main"]');
    assert.ok(await main.locator('.badge').count() === 1, '届いた質問は、開くまで未読');
    const open0 = Number((await main.locator('.t-q').innerText()).replace(/\D/g, ''));
    await main.click();
    assert.ok(await pg.locator('#room').isVisible(), 'スレッドが開く');
    // 承認（マージなど）は判断と分けたカード：確かめたこと・承認する／待つ
    const ap = pg.locator('#room .bb:has([data-appr])', { hasText: 'PR #104 をマージしてよいか' }).last();
    const apDone = 1;
    {
      assert.match(await ap.innerText(), /承認依頼 Q\d+[\s\S]*確かめたこと[\s\S]*CI の test が success[\s\S]*承認する[\s\S]*待つ/);
      await ap.locator('[data-appr][data-v="承認する"]').click();
      await pg.waitForFunction(() => /に答えました/.test(document.querySelector('#msg')?.textContent ?? ''));
    }
    // 工程の変更の提案：なぜ変えるか・変える前 → 後（影響評価）を見て承認する
    const pr = pg.locator('#room .bb:has([data-appr])', { hasText: '条件の無い工程に完了条件' }).last();
    assert.ok(await pr.locator('.pdiff h5').count() >= 4, '差は見出し（着手候補・止まり・ロードマップ・日付）ごと');
    assert.match(await pr.innerText(), /工程の変更の承認 Q\d+[\s\S]*なぜ変えるか[\s\S]*条件が無いと済みにできない[\s\S]*変える前 → 後（影響）[\s\S]*条件の無い工程：条件未設定 → 未着手/);
    // 質問のカード：目的・選択肢と一言・勧め・根拠・影響。選んだだけでは送らず、確定で送る
    const card = pg.locator('#room .bb:has([data-ans-go])', { hasText: '複雑さの測り方を決める' }).last();
    const ct = await card.innerText();
    assert.match(ct, /判断依頼 Q\d+[\s\S]*判断が必要な理由[\s\S]*既存の道具を組み合わせる[\s\S]*勧め[\s\S]*実装が軽い[\s\S]*勧めの根拠[\s\S]*この判断による影響/);
    assert.ok(await card.locator('[data-ans-go]').isDisabled(), '選ぶまで確定できない');
    await card.locator('[data-ans]').first().click();
    await pg.waitForTimeout(300);
    assert.ok(await card.locator('[data-ans-go]').isEnabled(), '選ぶと確定できる');
    const n1 = await pg.locator('#room .m.r', { hasText: '既存の道具' }).count();
    await card.locator('[data-ans-go]').click();
    await pg.waitForFunction((n) => document.querySelectorAll('#room .m.r').length > 0 && [...document.querySelectorAll('#room .m.r')].filter((e) => e.textContent?.includes('既存の道具')).length > n, n1);
    await pg.waitForFunction(() => /に答えました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.ok(await pg.locator('#room .m.r').count() >= 1, '答えは右の吹き出し');
    await pg.locator('#room [data-free]').first().click();
    assert.match(await pg.locator('#rmT').getAttribute('placeholder') ?? '', /にことばで答える/);
    await pg.fill('#rmT', 'B 案で'); await pg.click('#rmGo');
    await pg.waitForFunction(() => document.querySelector('#room')?.textContent?.includes('B 案で'));
    await pg.click('#rmBack');
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'));
    assert.equal(await main.locator('.badge').count(), 0, '開いたので未読は 0');
    // 答えたあとの読み直しが CI で遅れることがある（12/3 に一度落ちた）。数が落ち着くまで 3 秒まで待つ
    const want = open0 - 2 - apDone;
    await pg.waitForFunction((w) => { const e = document.querySelector('[data-room="@main"] .t-q'); return (e ? Number(e.textContent!.replace(/\D/g, '')) : 0) === w; }, want, { timeout: 3000 }).catch(() => {});
    const left = await main.locator('.t-q').count() ? Number((await main.locator('.t-q').innerText()).replace(/\D/g, '')) : 0;
    assert.equal(left, open0 - 2 - apDone, '未回答は答えた分だけ減り、読んだだけでは減らない');
    // 探す：スレッド名・項目・#番号
    await pg.fill('#tq', '#652');
    assert.ok(await pg.locator('[data-room="moon"]').isVisible()); assert.equal(await pg.locator('[data-room="ui"]').count(), 0);
    await pg.fill('#tq', '');
    await pg.click('[data-done="1"]'); assert.match(await pg.locator('#talk').innerText(), /閉じたスレッドも/); await pg.click('[data-done="0"]');
    // ホームに戻る：あなたの番（質問・依頼と工程を分けて）・待っていれば進む・プロジェクト
    await pg.click('#tvBack');
    await pg.waitForSelector('#h-me');
    const home = await pg.locator('#talk').innerText();
    assert.match(home, /あなたの番[\s\S]*判断・確認[\s\S]*工程[\s\S]*プロジェクト[\s\S]*待っていれば進む/);
    assert.match(home, /渡辺さんの番（工程）/);
    assert.doesNotMatch(home.split('判断・確認')[0].split('承認')[1] ?? '', /複雑さの測り方/, '承認の欄に判断は入らない');
    assert.match(await pg.locator('.hsum').innerText(), /あなたの番 \d+/);
    // 表紙（H01）：見出しは「今日の進行」、いま見る件を最大3件、押すとその件へ
    assert.match(await pg.locator('.hhead').innerText(), /\d+月\d+日（.）\s*今日の進行/);
    const cv = pg.locator('.covers .cover');
    assert.ok(await cv.count() >= 1 && await cv.count() <= 3, '表紙は1〜3件');
    assert.match(await cv.first().innerText(), /あなたの番 ／ [\s\S]*(承認内容を見る|判断の理由を見る|返事を見る|工程詳細を見る)/);
    await pg.locator('#h-me ~ .act [data-act-thread="ui"]').first().click();
    assert.ok(await pg.locator('#room').isVisible(), '対応からスレッドへ');
    assert.match(await pg.locator('#room .pin').innerText(), /スクリーンショット/);
    await pg.click('#rmBack');
    // ほかの端末（別の画面）で開いても、読んだところまでは未読にならない（既読は D1 で共有）
    await pg.waitForTimeout(300);
    const other = await open(b!, 1024);
    await other.pg.locator('[data-app]').first().click();
    assert.equal(await other.pg.locator('[data-room="@main"] .badge').count(), 0, '別の端末でもメインは既読');
    assert.ok(await other.pg.locator('[data-room="@main"] .t-q').count() === 1, '未回答の札は残る');
    assert.deepEqual(other.errs, []); await other.pg.close();
    const over = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `横にはみ出していない（${over}px）`);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：スレッドの保留・閉じる（残りがあれば断る）・依頼の返事を確認・閉じる・再開`, async () => {
    await fetch(`${URL0}__test/ask?item=moon-1`);
    const { pg, errs } = await open(b!, 390);
    const toMoon = async () => { await pg.locator('[data-app]').first().click(); await pg.click('[data-room="moon"]'); };
    await toMoon();
    // 保留：未回答のまま、再確認の日が付く
    await pg.locator('#room [data-hold]').last().click();
    await pg.locator('#room [data-hold-go]').click();
    await pg.waitForFunction(() => /保留（再確認/.test(document.querySelector('#room')?.textContent ?? ''));
    // 閉じる：未回答が残っているので、閉じるボタンが出ず残りが並ぶ
    await pg.click('#rmOC');
    assert.match(await pg.locator('.closep').innerText(), /未回答[\s\S]*担当 渡辺さん/); assert.equal(await pg.locator('#clGo').count(), 0);
    await pg.click('#clNo');
    await pg.locator('#room [data-ans]').last().click(); await pg.locator('#room [data-ans-go]:not([disabled])').last().click();
    await pg.waitForFunction(() => /に答えました/.test(document.querySelector('#msg')?.textContent ?? ''));
    // 依頼を書く → メインの返事 → 要確認 → 確認した → 対応済み
    await pg.selectOption('#rmItem', 'moon-1');
    await pg.fill('#rmT', '払う試験の結果を見せて'); await pg.click('#rmGo');
    await pg.waitForFunction(() => /依頼・保存済み・メイン未確認/.test(document.querySelector('#room')?.textContent ?? ''));
    assert.match(await pg.locator('#room [data-copy]').last().getAttribute('data-copy') ?? '', /\[moon-1\] に依頼 \d+ を書きました。today を読んで/);
    await fetch(`${URL0}__test/reply?item=moon-1`);
    await pg.reload(); await toMoon();
    assert.match(await pg.locator('#room').innerText(), /依頼・返事あり・要確認/);
    assert.match(await pg.locator('#room .quote').last().innerText(), /払う試験の結果/);
    await pg.click('#room [data-confirm]');
    await pg.waitForFunction(() => /依頼・対応済み/.test(document.querySelector('#room')?.textContent ?? ''));
    // 閉じる（終了メモ）→ 普段の一覧から外れ、閉じた一覧に出る → 再開
    await pg.click('#rmOC'); await pg.fill('#clMemo', '結果を見て OK'); await pg.click('#clGo');
    await pg.waitForFunction(() => /閉じた/.test(document.querySelector('#room .closedp')?.textContent ?? ''));
    await pg.waitForFunction(() => /閉じた：結果を見て OK/.test(document.querySelector('#room')?.textContent ?? ''), null, { timeout: 5000 });
    await pg.click('#rmBack');
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'));
    assert.equal(await pg.locator('[data-room="moon"]').count(), 0, '開いている一覧から外れる');
    await pg.click('[data-done="1"]');
    assert.match(await pg.locator('[data-room="moon"]').innerText(), /終了メモ：結果を見て OK/);
    await pg.click('[data-room="moon"]'); await pg.click('#rmOC');
    await pg.waitForFunction(() => !document.querySelector('#room .closedp'));
    await pg.waitForFunction(() => /再開/.test(document.querySelector('#room .msgs')?.textContent ?? ''), null, { timeout: 5000 });
    await pg.click('#rmBack'); await pg.click('[data-done="0"]');
    assert.ok(await pg.locator('[data-room="moon"]').isVisible());
    assert.deepEqual(errs, []);
    await pg.close();
  });

  // 指の動きを作る Touch は Chromium だけで試す（WebKit の desktop 版は Touch を作れない）
  if (k === 'chromium') test(`${k}：払う操作（部屋を右へ払って戻る・時系列を横に払って週を動かす・カードを下へ払って閉じる）と知らせの帯`, async () => {
    const pg = await b!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: k === 'chromium' }), errs: string[] = [];
    pg.on('pageerror', e => errs.push(String(e)));
    await pg.goto(URL0); await pg.waitForSelector('#gate:not([hidden])');
    await pg.fill('#tok', 'adm'); await pg.click('#saveTok'); await pg.waitForSelector('.room');
    // 指の動きを送る（touchstart → move → end）
    const drag = (sel: string, x0: number, y0: number, dx: number, dy: number) => pg.evaluate(([sel, x0, y0, dx, dy]) => {
      const el = document.querySelector(sel as string)!;
      const mk = (x: number, y: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
      const fire = (type: string, x: number, y: number) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [mk(x, y)], changedTouches: [mk(x, y)] }));
      fire('touchstart', x0 as number, y0 as number);
      for (let i = 1; i <= 6; i++) fire('touchmove', (x0 as number) + (dx as number) * i / 6, (y0 as number) + (dy as number) * i / 6);
      fire('touchend', (x0 as number) + (dx as number), (y0 as number) + (dy as number));
    }, [sel, x0, y0, dx, dy]);
    await pg.locator('[data-app]').first().click(); await pg.click('[data-room="@main"]');
    assert.ok(await pg.locator('#room').isVisible());
    await drag('#rmMsgs', 40, 400, 200, 4);
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'), null, { timeout: 3000 });
    // 時系列（1週）：左へ払うと次の週
    await pg.click('#t-time'); await pg.click('[data-tview="gantt"]');
    if (await pg.locator('[data-range="w1"][aria-selected="true"]').count() === 0) await pg.click('[data-range="w1"]');
    const before = await pg.locator('#rlabel').innerText();
    await drag('.tcard', 300, 300, -160, 6);
    await pg.waitForFunction((b) => document.querySelector('#rlabel')?.textContent !== b, before, { timeout: 3000 });
    assert.ok(await pg.locator('#tToday').isVisible(), '動かすと「今日へ」が出る');
    await pg.click('#tToday');
    // カード：下へ払うと閉じる
    // 工程の流れ（縦のタイムライン）：undefined が出ない・条件 0 件は条件未設定で済みにしない・進行中の条件だけを示す・差し込みは別
    await pg.click('[data-tview="flow"]');
    const steps = await pg.locator('#steps').innerText();
    assert.ok(!/undefined/.test(steps), 'undefined が出ない');
    assert.match(await pg.locator('.rm-i', { hasText: '条件の無い工程' }).innerText(), /条件未設定/);
    assert.match(await pg.locator('.rm-head').innerText(), /1\s*\/\s*6/);
    // 系統：つながりのあるもの（Phase 0 → Phase 1）だけ一本の線。ほかは切り離す
    const lane = pg.locator('.lane:not(.solo)');
    assert.equal(await lane.count(), 1);
    assert.match(await lane.innerText(), /つながっている工程[\s\S]*WPE Phase 0[\s\S]*WPE Phase 1[\s\S]*前：WPE Phase 0/);
    assert.match(await lane.innerText(), /⛔ まだ始められない：着手条件「素材がそろう」/, '着手条件はサーバーの決めた理由のまま出る');
    const solo = await pg.locator('.lane.solo').innerText();
    assert.match(solo, /ほかとつながっていない工程[\s\S]*1日の画面/); assert.doesNotMatch(solo, /WPE/);
    // 着手候補（つながりのタブ）：サーバーの並びと根拠のまま。止まっている予定は理由つきで別に
    await pg.click('#t-link');
    const cand = await pg.locator('.cand').innerText();
    assert.match(cand, /着手候補[\s\S]*候補になる項目[\s\S]*優先 高/); assert.doesNotMatch(cand.split('まだ始められない')[0], /条件待ちの項目/);
    assert.match(await pg.locator('.cand-b').innerText(), /条件待ちの項目[\s\S]*⛔ 着手条件「素材がそろう」/);
    // 工程詳細（W01）：着手を止めている理由・次の対応・工程グループの条件（サーバーの判定のまま）
    await pg.locator('.cand-b [data-id="cand-2"]').click();
    const blk = await pg.locator('#sheet .box.blk').innerText();
    assert.match(blk, /着手を止めている理由[\s\S]*着手条件「素材がそろう」[\s\S]*次の対応：メインが着手条件を満たし/);
    assert.match(await pg.locator('#sheet').innerText(), /工程グループ「WPE Phase 1」の着手条件 0 \/ 1[\s\S]*○素材がそろう|工程グループ「WPE Phase 1」の着手条件[\s\S]*素材がそろう/);
    await pg.locator('#sheet .close').click();
    // 止まり：始める日が来た予定は「着手の妨げ」に、同じ理由で出る
    await pg.click('#t-stop');
    assert.match(await pg.locator('#stop-body').innerText(), /着手の妨げ[\s\S]*条件待ちの項目[\s\S]*着手条件「素材がそろう」/);
    await pg.click('#t-time'); await pg.click('[data-tview="flow"]');
    const ui = await pg.locator('.rm-i', { hasText: '1日の画面' }).innerText();
    assert.match(ui, /進行中[\s\S]*1\/2[\s\S]*◉ 実機の手直し[\s\S]*いま取り組んでいる完了条件/);
    assert.equal(await pg.locator('.rm-i', { hasText: '1日の画面' }).locator('.rm-goals .g-ref a.gl', { hasText: '#645' }).count(), 1, '済ませた PR が完了条件の横にリンクで出る');
    // ピン：主要にする → 今は止める（理由）→ 再開 → 主要を外す（ブラウザの2周目のため元に戻す）
    const uiCard = () => pg.locator('.rm-i', { hasText: '1日の画面' });
    await uiCard().locator('[data-pin="main"]').click();
    await uiCard().locator('.pin-main').waitFor();
    await uiCard().locator('[data-pinstop]').click();
    await uiCard().locator('.pin-f input').fill('実機の結果待ち');
    await uiCard().locator('[data-pin="stop"]').click();
    await uiCard().locator('.pin-stop').waitFor();
    assert.match(await uiCard().innerText(), /停止中[\s\S]*意図して止めている：実機の結果待ち/);
    await uiCard().locator('[data-pin=""]', { hasText: '再開する' }).click();
    await uiCard().locator('[data-pin="main"]').waitFor();
    assert.equal(await uiCard().locator('.pin').count(), 0, '止めるピンを外すと、主要のピンも外れている（ピンは1つの欄）');
    // 押すとたたむ・ひらく（業務の状態とは別に、この端末に残す）
    const moonBody = () => pg.locator('.rm-i', { hasText: '満月の物語' }).locator('.rm-body').count();
    const b0 = await moonBody();
    await pg.locator('[data-rmp="moon"]').click();
    assert.equal(await moonBody(), b0 ? 0 : 1, '押すと切り替わる');
    await pg.locator('[data-rmp="moon"]').click();
    assert.equal(await moonBody(), b0, 'もう一度押すと戻る');
    assert.equal(await pg.locator('.rm .rm-name', { hasText: '差し込み' }).count(), 0, '差し込みは流れに混ぜない');
    await pg.click('[data-tview="gantt"]'); await pg.click('.gr[data-id="moon-1"]');
    assert.ok(await pg.locator('#sheet').isVisible());
    await drag('#sheet-in', 200, 600, 2, 180);
    await pg.waitForFunction(() => document.querySelector('#sheet')?.hasAttribute('hidden'), null, { timeout: 3000 });
    // 知らせの帯は出て、しばらくすると消える
    await pg.evaluate(() => { document.querySelector('#msg')!.textContent = '試しの知らせ'; });
    await pg.waitForFunction(() => document.querySelector('#msg')?.classList.contains('on'));
    await pg.waitForFunction(() => !document.querySelector('#msg')?.classList.contains('on'), null, { timeout: 7000 });
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：上限を超えた書き込みは送らず、入力欄に残す。上限ちょうどは全文が残る`, async () => {
    const { pg, errs } = await open(b!, 390);
    // 閉じる試験（満月）に依頼を残さないよう、閉じない「1日の画面」で試す（ブラウザごとに同じサーバーを使う）
    await pg.locator('[data-app]').first().click(); await pg.click('[data-room="ui"]');
    await pg.selectOption('#rmItem', 'ui-2');
    const over = 'あ'.repeat(20000) + '超';
    await pg.fill('#rmT', over);
    assert.ok(await pg.locator('#rmCount.over').isVisible(), '数が赤く出る');
    const n0 = await pg.locator('#room .m.r').count();
    await pg.click('#rmGo');
    await pg.waitForFunction(() => /長すぎます（20,001字・上限 20,000字）/.test(document.querySelector('#room')?.textContent ?? ''));
    assert.equal(await pg.locator('#rmT').inputValue(), over, '入力欄に原文が残る');
    assert.equal(await pg.locator('#room .m.r').count(), n0, '送っていない');
    // 画面の確かめが古くても（すり抜けても）、サーバーが断り、入力欄は残る
    await pg.evaluate('window.__lim.comment = 99999');
    await pg.click('#rmGo');
    await pg.waitForFunction(() => /書き込みが長すぎます/.test(document.querySelector('#room')?.textContent ?? ''));
    assert.equal(await pg.locator('#rmT').inputValue(), over, 'サーバーが断っても原文が残る');
    assert.equal(await pg.locator('#room .m.r').count(), n0);
    await pg.evaluate('window.__lim.comment = 20000');
    const just = 'い'.repeat(19999) + '末';
    await pg.fill('#rmT', just); await pg.click('#rmGo');
    await pg.waitForFunction(() => /に書き込みました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.equal(await pg.locator('#rmT').inputValue(), '', '送れたら空に');
    const last = await pg.locator('#room .m.r .bb').last().innerText();
    assert.equal(last.length, 20000); assert.ok(last.endsWith('末'), '末尾まで残る');
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：遅れて届いた古い既読で、画面の既読が巻き戻らない`, async () => {
    await fetch(`${URL0}__test/ask`);
    const { pg, errs } = await open(b!, 390);
    await pg.locator('[data-app]').first().click();
    assert.equal(await pg.locator('[data-room="@main"] .badge').count(), 1, '新しい質問は未読');
    // 開く前の古い既読（空）を、次の読み込みで返す（遅れて届いた古い応答のかわり）
    await pg.route('**/api/seen', (r) => r.request().method() === 'GET' ? r.fulfill({ json: [] }) : r.continue());
    await pg.click('[data-room="@main"]'); await pg.click('#rmBack');
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'));
    assert.equal(await pg.locator('[data-room="@main"] .badge').count(), 0, '開いたので既読');
    // 画面に戻ってきたとき（読み直し）に古い既読が届く
    await pg.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await pg.waitForTimeout(800);
    await pg.locator('[data-room="@main"]').waitFor();
    assert.equal(await pg.locator('[data-room="@main"] .badge').count(), 0, '古い応答で未読に戻らない');
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：スマホの細部（下書きが残る・戻るとスクロール位置が戻る・最後に読んだ時刻と読み直し）`, async () => {
    // 画面の service worker を止めて開く（試験の「読めない」を画面まで届けるため）
    const ctx = await b!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const pg = await ctx.newPage(), errs: string[] = [];
    pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.goto(URL0); await pg.waitForSelector('#gate:not([hidden])');
    await pg.fill('#tok', 'adm'); await pg.click('#saveTok'); await pg.waitForSelector('.room');
    // 最後に読んだ時刻と読み直し
    await pg.waitForFunction(() => /\d\d:\d\d ↻/.test(document.querySelector('#sync')?.textContent ?? ''));
    await pg.click('#sync');
    await pg.waitForFunction(() => /\d\d:\d\d ↻/.test(document.querySelector('#sync')?.textContent ?? ''));
    // 読めなかったら知らせ、最後に読めた時刻は残す
    await pg.route('**/api/repos', (r) => r.fulfill({ status: 500, json: { error: 'x' } }));
    await pg.click('#sync');
    await pg.waitForFunction(() => /読めませんでした・\d\d:\d\d ↻/.test(document.querySelector('#sync')?.textContent ?? ''));
    await pg.unroute('**/api/repos');
    // 下書き：書きかけで画面を読み直しても残り、送れたら消える
    await pg.locator('[data-app]').first().click(); await pg.click('[data-room="ui"]');
    await pg.fill('#rmT', '書きかけの依頼');
    await pg.reload(); await pg.waitForSelector('.room');
    await pg.locator('[data-app]').first().click(); await pg.click('[data-room="ui"]');
    assert.equal(await pg.locator('#rmT').inputValue(), '書きかけの依頼', '下書きが残る');
    await pg.click('#rmGo');
    await pg.waitForFunction(() => /に書き込みました/.test(document.querySelector('#msg')?.textContent ?? ''));
    await pg.click('#rmBack'); await pg.click('[data-room="ui"]');
    assert.equal(await pg.locator('#rmT').inputValue(), '', '送れたら下書きは消える');
    await pg.click('#rmBack');
    // 戻るとスクロール位置が戻る（ホーム → アプリ → 戻る、タブを切り替えて戻る）
    await pg.click('#tvBack'); await pg.waitForSelector('#h-me');
    // 押す行が見える所まで動かしてから、その位置を覚える（押すときの位置に戻るのが正しい）
    await pg.locator('[data-app]').first().scrollIntoViewIfNeeded(); await pg.waitForTimeout(100);
    const y0 = await pg.evaluate(() => window.scrollY);
    assert.ok(y0 > 50, `下の方まで動いている（${y0}）`);
    await pg.locator('[data-app]').first().click(); await pg.click('#tvBack'); await pg.waitForTimeout(200);
    const y1 = await pg.evaluate(() => window.scrollY);
    assert.ok(Math.abs(y1 - y0) < 5, `アプリから戻ると元の位置（${y0} → ${y1}）`);
    await pg.click('#t-time'); await pg.click('#t-talk');
    // WebKit は CI で描画が遅れることがある（12/2 に main で2回落ちた）。2秒まで待って確かめる
    await pg.waitForFunction((y) => Math.abs(window.scrollY - y) < 5, y0, { timeout: 2000 }).catch(() => {});
    assert.ok(Math.abs(await pg.evaluate(() => window.scrollY) - y0) < 5, `タブを切り替えて戻ると元の位置（${y0} → ${await pg.evaluate(() => window.scrollY)}）`);
    assert.deepEqual(errs, []);
    await ctx.close();
  });

  for (const width of [390, 1024]) test(`${k}・${width}：時系列 → 行を押すとカード（自動の状態・種類・つながり）→ 止まり・つながり・品質項目`, async () => {
    const { pg, errs } = await open(b!, width);
    await pg.click('#t-time');
    // 見方（C01）：スマホは「流れ」が先、PC は「日程」。押すと切り替わる
    assert.equal(await pg.locator('#tFlow').isVisible(), width < 760, 'スマホは流れが先');
    await pg.click('[data-tview="gantt"]');
    assert.ok(await pg.locator('#gantt').isVisible() && !(await pg.locator('#tFlow').isVisible()));
    assert.ok(await pg.locator('.gr').count() >= 6, '項目が6つ以上（ほかの試験の差し込みが足されることがある）');
    await pg.click('.gr[data-id="moon-1"]');
    const card = await pg.locator('#sheet-in').innerText();
    assert.match(card, /レビュー待ち/); assert.match(card, /自動：PR #652/); assert.match(card, /不具合/); assert.match(card, /担当 満月の物語/);
    await pg.click('#sheet-in .close');
    await pg.click('.gr[data-id="ui-3"]');
    assert.match(await pg.locator('#sheet-in').innerText(), /待っている：気温の立ち位置/);
    // カードからスレッドへ（工程グループ「1日の画面」）。送り先は ui-3、書くと右の吹き出しに項目の札、一覧に「返事待ち」
    await pg.click('#sheet-in [data-talk]');
    assert.ok(await pg.locator('#room').isVisible());
    assert.equal(await pg.locator('#rmItem').inputValue(), 'ui-3');
    assert.match(await pg.locator('#room .pin').innerText(), /スクリーンショット/);
    await pg.fill('#rmT', `統計値の欄が長い ${width}`); await pg.click('#rmGo');
    await pg.waitForFunction((w) => document.querySelector('#room')?.textContent?.includes(`統計値の欄が長い ${w}`), width);
    // 項目の札は、前の吹き出しと項目が変わったときだけ付く（同じ ui-3 が続けば付かない）
    assert.ok(await pg.locator('#room .m.r .itag', { hasText: 'ui-3' }).count() >= 1, '書いた項目の札がある');
    await pg.click('#rmBack');
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'));
    // ホーム：書いた依頼は「保存済み・メイン未確認」で、メインへの一言をコピーできる（メインが読むまで）
    await pg.click('#t-talk');
    assert.match(await pg.locator('#talk').innerText(), /保存済み・メイン未確認/);
    assert.ok(await pg.locator('.copyb[data-copy*="[ui-3]"]').count() >= 1, 'ui-3 の一言をコピーできる');
    await pg.click('#t-stop'); assert.match(await pg.locator('#kpis').innerText(), /レビュー待ち/);
    // 止まり：理由・解除条件・次の対応者。自分が動けば進むものと、待っていれば進むものを分ける
    const sb = await pg.locator('#stop-body').innerText();
    assert.match(sb, /自分の対応[\s\S]*実機で見る：ひと目[\s\S]*止まっている理由[\s\S]*実機での確認[\s\S]*解除条件[\s\S]*気になる所をスクリーンショットで[\s\S]*次の対応者[\s\S]*渡辺さん[\s\S]*外部の待ち[\s\S]*着手の妨げ/);
    assert.doesNotMatch(sb, /日前から/, '待ちの始まりの根拠が無いので「何日前から」と言わない');
    assert.match(await pg.locator('#h1').innerText(), /止まり\s*weather-note-cf/, 'タブの見出しに対象のアプリ');
    const wtSec = sb.split('外部の待ち')[1];
    assert.match(wtSec, /CI の見直し[\s\S]*渡辺さんの対応は不要/);
    assert.doesNotMatch(wtSec.split('マージされた')[0], /実機で見る：ひと目/, '自分の番は待ちの欄に入らない');
    for (const t of ['stop', 'link', 'qa']) { await pg.click('#t-' + t); assert.ok(await pg.locator('#v-' + t).isVisible()); }
    const over = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `横にはみ出していない（${over}px）`);
    // 差し込みの部屋に書くと、受け口に出る
    await pg.click('#t-talk'); await pg.locator('[data-app]').first().click(); await pg.click('[data-room="@inbox"]');
    await pg.fill('#rmT', `字幕を大きく ${width}`); await pg.click('#rmGo');
    await pg.waitForFunction((w) => document.querySelector('#room')?.textContent?.includes(`字幕を大きく ${w}`), width);
    await pg.click('#rmBack'); await pg.click('#t-time');
    assert.ok(await pg.locator('.gr', { hasText: `字幕を大きく ${width}` }).count() >= 1, '差し込みは時系列にも出る');
    // PWA：マニフェストとアイコン
    const mf = await pg.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
    assert.equal(mf.display, 'standalone');
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：ホームの承認・判断は、質問の番号でその吹き出しまで直接開く（U01）`, async () => {
    const a1 = Number(await (await fetch(`${URL0}__test/ask?appr=1`)).text());
    const a2 = Number(await (await fetch(`${URL0}__test/ask?appr=1`)).text());
    await fetch(`${URL0}__test/ask?card=1`);
    const { pg, errs } = await open(b!, 390);
    await pg.locator(`.act [data-act-to="q-${a1}"]`).click();
    await pg.waitForSelector('#room:not([hidden])');
    const el = pg.locator(`#m-q-${a1}`);
    await el.waitFor();
    assert.ok(await el.evaluate((e) => e.classList.contains('focus')), '押した承認の吹き出しが示される');
    assert.ok(!(await pg.locator(`#m-q-${a2}`).evaluate((e) => e.classList.contains('focus'))), 'ほかの承認ではない');
    const inView = await el.evaluate((e) => { const r = e.getBoundingClientRect(), b = document.getElementById('rmMsgs')!.getBoundingClientRect(); return r.top >= b.top - 1 && r.top < b.bottom; });
    assert.ok(inView, '押した承認が見える位置にある');
    assert.match(await el.innerText(), new RegExp(`承認依頼 Q${a1}[\\s\\S]*承認する`));
    // 答えて片づける（ブラウザの2周目のため）
    await el.locator('[data-appr][data-v="承認する"]').click(); await pg.waitForFunction(() => /に答えました/.test(document.querySelector('#msg')?.textContent ?? ''));
    await pg.locator(`#m-q-${a2} [data-appr][data-v="承認する"]`).click();
    // 競合（P2）：別の端末が違う答えを送ると断られ、同じ答えの送り直しは通る
    const post = (ans: string) => pg.evaluate(async ([id, a]) => (await fetch(`/api/answer?repo=${encodeURIComponent(localStorage.getItem('idea-flow-repo') || '')}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer adm' }, body: JSON.stringify({ id, answer: a }) })).status, [a1, ans] as [number, string]);
    assert.equal(await post('待つ'), 409, '違う答えは断る');
    assert.equal(await post('承認する'), 200, '同じ答えの送り直しは通る');
    assert.deepEqual(errs, []);
    await pg.close();
  });
  test(`${k}：保存できたのに表示の更新に失敗したら「保存しました」のまま、送り直しを促さない。結果不明は入力欄を残す（U07）`, async () => {
    const ctx = await b!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const pg = await ctx.newPage(), errs: string[] = [];
    pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.goto(URL0); await pg.waitForSelector('#gate:not([hidden])');
    await pg.fill('#tok', 'adm'); await pg.click('#saveTok'); await pg.waitForSelector('.room');
    await pg.locator('[data-app]').first().click(); await pg.click('[data-room="ui"]');
    await pg.selectOption('#rmItem', 'ui-2');
    // 保存結果が分からない（通信が途切れた）：入力欄は残す
    const t1 = `途切れる書き込み ${Date.now()}`;
    await pg.fill('#rmT', t1);
    await pg.route('**/api/comment*', (r) => r.abort());
    await pg.click('#rmGo');
    await pg.waitForFunction(() => /保存結果を確認できません/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.equal(await pg.locator('#rmT').inputValue(), t1, '結果が分からないときは入力欄を残す');
    await pg.unroute('**/api/comment*');
    // 保存できたが、読み直しに失敗
    const t2 = `保存はできる書き込み ${Date.now()}`;
    await pg.fill('#rmT', t2);
    await pg.route('**/api/plan*', (r) => r.abort());
    await pg.click('#rmGo');
    await pg.waitForFunction(() => /表示を更新できませんでした/.test(document.querySelector('#msg')?.textContent ?? ''));
    const m = await pg.locator('#msg').innerText();
    assert.match(m, /ui-2 に書き込みました（保存済み[\s\S]*送り直す必要はありません/);
    assert.equal(await pg.locator('#rmT').inputValue(), '', '保存できたので入力欄は空');
    await pg.unroute('**/api/plan*');
    // 読み直すと出ている
    await pg.click('#rmBack'); await pg.click('#sync');
    await pg.click('[data-room="ui"]');
    await pg.waitForFunction((t) => document.querySelector('#room')?.textContent?.includes(t), t2);
    assert.deepEqual(errs, []);
    await ctx.close();
  });
  test(`${k}：工程詳細の「次の操作」と「この項目を待つ工程」、表紙の前後（W01・H01）`, async () => {
    const qid = Number(await (await fetch(`${URL0}__test/ask?item=ui-3`)).text());
    await fetch(`${URL0}__test/ask?appr=1`);
    const { pg, errs } = await open(b!, 390);
    // 表紙が2件以上なら前後のボタンで送れる
    if (await pg.locator('.covers .cover').count() > 1) {
      await pg.locator('[data-cv="1"]').click();
      await pg.waitForFunction(() => /^2 \//.test(document.querySelector('#cvNow')?.textContent ?? ''));
    }
    // この項目を待つ工程
    await pg.evaluate(() => (window as unknown as { __open: (id: string) => void }).__open('ui-2'));
    assert.match(await pg.locator('#sheet').innerText(), /この項目を待つ工程 1[\s\S]*実機で見る：ひと目/);
    await pg.locator('#sheet .waits [data-open="ui-3"]').click();
    // 次の操作：この項目に結び付いた質問が 1 件なら、その吹き出しへ
    const nx = pg.locator('#sheet .nexta [data-next-to]');
    if (await nx.count()) {
      assert.equal(await nx.getAttribute('data-next-to'), `q-${qid}`);
      await nx.click();
      await pg.waitForSelector('#room:not([hidden])');
      assert.ok(await pg.locator(`#m-q-${qid}`).evaluate((e) => e.classList.contains('focus')), '次の操作でその質問が示される');
    } else assert.match(await pg.locator('#sheet .nexta').innerText(), /対応する \d+ 件をスレッドで見る/);
    assert.deepEqual(errs, []);
    await pg.close();
  });
  test(`${k}：送った部屋の下書きだけを消す（返事を待つ間に別の部屋で書いた文は残る）・着手に必要な判断はホームに出る`, async () => {
    const { pg, errs } = await open(b!, 390);
    assert.match(await pg.locator('#h-me').locator('..').innerText().catch(() => pg.locator('body').innerText()), /前工程が中止された予定[\s\S]*前工程 \[dec-p\]「中止になる前工程」が中止された（判断が要る）/);
    await pg.locator('[data-app]').first().click(); await pg.click('[data-room="ui"]');
    await pg.selectOption('#rmItem', 'ui-2');
    const tA = `A の書き込み ${Date.now()}`, tB = `B で書きかけ ${Date.now()}`;
    await pg.fill('#rmT', tA);
    let release!: () => void; const gate = new Promise<void>((r) => (release = r));
    await pg.route('**/api/comment*', async (r) => { await gate; await r.continue(); });
    await pg.click('#rmGo');
    await pg.click('#rmBack'); await pg.click('[data-room="moon"]');
    await pg.fill('#rmT', tB);
    release();
    await pg.waitForFunction(() => /ui-2 に書き込みました/.test(document.querySelector('#msg')?.textContent ?? ''));
    await pg.unroute('**/api/comment*');
    assert.equal(await pg.locator('#rmT').inputValue(), tB, 'B の書きかけは消えない');
    const kept = await pg.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('idea-flow-draft|')).map((k) => localStorage.getItem(k)));
    assert.ok(kept.includes(tB), 'B の下書きは残る'); assert.ok(!kept.includes(tA), 'A の下書きは消える');
    assert.deepEqual(errs, []);
    await pg.close();
  });
  test(`${k}：研究マップ（起点 → 3 つの枝 → 道筋・根拠・工程、戻ると元の位置、保存中に別のカードの下書きが残る）`, async () => {
    const { pg, errs } = await open(b!, 390, true);
    await pg.click('#t-research');
    await pg.locator('.rs-entry [data-rs-open="bg"]').click();
    await pg.waitForSelector('#rsv:not([hidden])');
    // 開くとまず全体図：起点から3本の枝と、起点に直接つながる事実のまとまり。選んで「カードを開く」
    assert.match(await pg.locator('#rsv .rs-map').innerText(), /起点の問い[\s\S]*なぜ高めに推定する？[\s\S]*仮説[^\n]*\s*照り返し[\s\S]*仮説[^\n]*\s*風[\s\S]*調査[^\n]*\s*観測条件[\s\S]*観測・事実 1件/);
    assert.equal(await pg.locator('#rsv .rs-map > ul > li').count(), 4, '起点の下に3本と事実のまとまり');
    assert.equal(await pg.evaluate(() => location.hash), '#research/bg');
    await pg.locator('#rsv .rs-map .rs-root').click();
    await pg.locator('#rsv .rs-bar [data-rc="bg-1"]').click();
    let t = await pg.locator('#rsv').innerText();
    assert.match(t, /研究：黒球温度[\s\S]*高い太陽の下で、なぜ高めに推定する？[\s\S]*この先の枝\s*4[\s\S]*照り返し[\s\S]*風[\s\S]*観測条件/);
    assert.match(t, /工程[\s\S]*moon-2/);
    await pg.locator('#rsv .rs-list [data-rc="bg-2"]').click();
    t = await pg.locator('#rsv').innerText();
    assert.match(t, /高い太陽の下で、なぜ高めに推定する？\s*›\s*照り返し/, '道筋');
    assert.match(t, /仮説・[\s\S]*説明\s*地面の照り返し/); assert.match(t, /どうなれば反証\s*書いていない/); assert.match(t, /並んでいる枝\s*3/); assert.match(t, /出典[\s\S]*#645/);
    assert.match(await pg.evaluate(() => location.hash), /^#research\/bg\/bg-2$/);
    // 保存中に別のカードへ移っても、そちらの下書きが残る。戻ると A の結果（新しい枝）がある
    await pg.locator('#rsv [data-rform="branch"]').click();
    await pg.selectOption('#rsKind', 'verify');
    await pg.fill('#rsF_criteria', '総合指標が良くなる');
    const tA = `R3 を試す ${Date.now()}`, tB = `地面の種類 ${Date.now()}`;
    await pg.fill('#rsTitle', tA);
    let release!: () => void; const gate = new Promise<void>((r) => (release = r));
    let hit!: () => void; const held = new Promise<void>((r) => (hit = r));
    await pg.route(/\/api\/research\/branch/, async (r) => { hit(); await gate; await r.continue(); });
    await pg.click('#rsSend');
    // 保存が本当に止まっている（返っていない）ことを確かめてから移る
    await Promise.race([held, new Promise((_, no) => setTimeout(() => no(new Error('保存の送信を止められなかった')), 10000))]);
    assert.doesNotMatch(await pg.locator('#msg').textContent() ?? '', /枝を足しました/, 'まだ保存は返っていない');
    const h2 = (re: RegExp, where: string) => pg.waitForFunction((src) => new RegExp(src).test(document.querySelector('#rsv .rs-card h2')?.textContent ?? ''), re.source, { timeout: 10000 })
      .catch(async (e) => { throw new Error(`${where}：${await pg.locator('#rsv .rs-card h2').textContent().catch(() => '?')}・${await pg.evaluate(() => location.hash)}・${await pg.locator('#msg').textContent()}（${e.message}）`); });
    await pg.click('#rsBack');
    await h2(/なぜ高めに推定/, '保存中に戻った先');
    await pg.locator('#rsv .rs-list [data-rc="bg-4"]').click();
    await h2(/観測条件/, '別の枝を開いた先');
    await pg.locator('#rsv [data-rform="branch"]').click();
    await pg.selectOption('#rsKind', 'survey');
    await pg.fill('#rsTitle', tB);
    release();
    await pg.waitForFunction(() => /枝を足しました/.test(document.querySelector('#msg')?.textContent ?? ''));
    await pg.unroute(/\/api\/research\/branch/);
    assert.equal(await pg.locator('#rsTitle').inputValue(), tB, 'B の下書きは消えない');
    await pg.click('#rsBack');
    // 失敗したときに、どのカードにいたかを残す
    await pg.waitForFunction(() => /なぜ高めに推定/.test(document.querySelector('#rsv .rs-card h2')?.textContent ?? ''), null, { timeout: 10000 })
      .catch(async (e) => { throw new Error(`戻った先：${await pg.locator('#rsv .rs-card h2').textContent().catch(() => '?')}・${await pg.evaluate(() => location.hash)}・${await pg.locator('#msg').textContent()}（${e.message}）`); });
    await pg.locator('#rsv .rs-list [data-rc="bg-2"]').click();
    await pg.waitForFunction(() => /照り返し/.test(document.querySelector('#rsv .rs-card h2')?.textContent ?? ''));
    assert.match(await pg.locator('#rsv').innerText(), new RegExp(`この先の枝[\\s\\S]*${tA}[\\s\\S]*検証`), 'A の保存結果がある');
    // 工程へ戻る
    await pg.click('#rsBack');
    await pg.locator('#rsv [data-ritem="moon-2"]').click();
    assert.ok(await pg.locator('#sheet').isVisible());
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：比較と判断：3案を同じ基準で比べ、採用・保留・見送りを理由つきで残す。見送りは畳む。直すと版が増え、判断は当時の版を開ける。版のずれは上書きしない`, async () => {
    const { pg, errs } = await openAt(b!, '#research/hz/hz-1');
    const run = Date.now();
    const h2 = () => pg.locator('#rsv .rs-card h2').textContent();
    // 2 回目の実行（同じサーバー）でも同じ流れになるよう、判断の数は差で見る
    const decs0 = await pg.locator('#rsv .rs-decs > ul > li').count();
    // 比べる
    await pg.locator('#rsv .rs-decs [data-rform="compare"]').click();
    await pg.fill('#rsCrit', `発注時点からの変化が一目で分かる ${run}`);
    for (const id of ['hz-2', 'hz-3', 'hz-4']) await pg.check(`#rsC_${id}`);
    await pg.locator('#rsv .rs-cand details summary').first().click();
    await pg.fill('#rsCf_hz-2', '14時の予報は保存している');
    await pg.click('#rsSend');
    await pg.waitForFunction(() => /比較を残しました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#rsv').innerText(), /候補（比較した時の版）[\s\S]*14時の予報と現在を並べる[\s\S]*事実：14時の予報は保存している/);
    await pg.click('#rsBack'); assert.equal(await h2(), '雨の予報が変わったとき、青果の発注判断をしやすくしたい');
    // 判断する：保留に見直しの条件が無ければ断る
    await pg.locator('#rsv .rs-decs [data-rform="decide"]').click();
    await pg.selectOption('#rsO_hz-2', 'adopt'); await pg.fill('#rsOr_hz-2', '発注時点からどこが変わったか一目で確認できる');
    await pg.selectOption('#rsO_hz-3', 'hold'); await pg.fill('#rsOr_hz-3', '通知の条件が未確認');
    await pg.selectOption('#rsO_hz-4', 'drop'); await pg.fill('#rsOr_hz-4', '直近の変更を知る目的には遠い'); await pg.fill('#rsOv_hz-4', '売れ方の比較を別の問いとして扱うとき');
    await pg.click('#rsSend');
    await pg.waitForFunction(() => /見直しの条件/.test(document.querySelector('#msg')?.textContent ?? ''));
    await pg.fill('#rsOv_hz-3', 'ずれが実際に発注判断を変えた例が集まったら');
    await pg.click('#rsSend');
    await pg.waitForFunction(() => /判断を残しました.*工程は動かしていません/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#rsv').innerText(), /採否\s*照らした問い\s*雨の予報が変わったとき[^\n]*\s*版 \d+[^\n]*を開く[\s\S]*採用\s*14時の予報と現在を並べる[\s\S]*保留\s*降り始めがずれたら通知[\s\S]*見直しの条件：ずれが実際に[\s\S]*見送り\s*前年の似た日を出す[\s\S]*工程に反映するときは、影響評価と承認/);
    await pg.click('#rsBack');
    assert.equal(await pg.locator('#rsv .rs-decs > ul > li').count(), decs0 + 1, '起点から判断の履歴が読める');
    // 全体図：見送りは薄く、理由の要約。判断・比較は最初の枝に混ぜない
    await pg.locator('#rsv [data-rmap]').click(); await pg.waitForSelector('#rsv .rs-map');
    assert.equal(await pg.locator('#rsv .rs-map > ul > li').count(), 3);
    assert.match(await pg.locator('#rsv [data-rbr="hz-4"]').innerText(), /見送り：直近の変更を知る目的には遠い/);
    assert.ok(await pg.locator('#rsv [data-rbr="hz-4"].drop').count());
    // 採用した案を直す（版 2）。判断は当時の版（版 1）を開ける
    await pg.locator('#rsv [data-rbr="hz-2"]').click(); await pg.locator('#rsv .rs-bar [data-rc="hz-2"]').click();
    const rev0 = Number((await pg.locator('#rsv .rs-k').first().innerText()).match(/版 (\d+)/)![1]);
    await pg.locator('#rsv [data-rform="edit"]').click();
    await pg.fill('#rsF_desc', `前日14時と今を2列で ${run}`); await pg.fill('#rsReason', '具体に');
    await pg.click('#rsSend');
    await pg.waitForFunction((r) => new RegExp(`版 ${r} を足しました`).test(document.querySelector('#msg')?.textContent ?? ''), rev0 + 1);
    assert.match(await pg.locator('#rsv').innerText(), new RegExp(`中身\\s*前日14時と今を2列で ${run}`));
    assert.match(await pg.locator('#rsv .rs-out').innerText(), /判断：採用/);
    // ほかで直されたあと、古い版から直そうとすると上書きしない。今の版を元にし直せる
    await pg.locator('#rsv [data-rform="edit"]').click();
    await pg.fill('#rsF_desc', `古い版からの書き換え ${run}`); await pg.fill('#rsReason', '古い版から');
    // ほかの端末で先に直された（画面の post で、今の版を期待して書く）
    await pg.evaluate(async (rev) => {
      const res = await fetch('/api/research/update?repo=' + encodeURIComponent(localStorage.getItem('idea-flow-repo') || ''), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ card: 'hz-2', expected_rev: rev, desc: 'ほかで直した', reason: '同時の書き換え' }) });
      if (!res.ok) throw new Error(await res.text());
    }, rev0 + 1);
    await pg.click('#rsSend');
    await pg.waitForFunction(() => /上書きしていません/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#rsv .rs-warn').innerText(), /この下書きは版 \d+ を元にしています/);
    assert.equal(await pg.locator('#rsF_desc').inputValue(), `古い版からの書き換え ${run}`, '書いた中身は残る');
    await pg.click('#rsCancel');
    // 判断のカードから、当時の版（採用した案の版）を開く
    await pg.locator('#rsv .rs-out [data-rc]').click();
    await pg.locator('#rsv [data-rver^="hz-2:"]').first().click();
    assert.match(await pg.locator('#rsv .rs-verb').innerText(), /版 \d+（今は版 \d+）・読むだけ/);
    await pg.click('#rsBack');
    assert.match(await h2() ?? '', /判断：/);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：研究は独立したタブ。全体図は3つのビュー（概要・縦型・横方向）で同じカードを選んだまま切り替え、下の操作帯で親・前の選択・根拠・道筋`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.click('#t-link');
    assert.equal(await pg.locator('#v-link #rsEntry').count(), 0, 'つながりからは外した');
    await pg.click('#t-research');
    assert.match(await pg.locator('#v-research').innerText(), /アイデアと研究[\s\S]*1行で始める[\s\S]*黒球温度（本番の形）/);
    await pg.locator('#v-research [data-rs-open="bk"]').click();
    await pg.waitForSelector('#rsv .rs-map');
    assert.equal(await pg.locator('#rsv [data-rmode][aria-selected="true"]').getAttribute('data-rmode'), 'overview', '入口は折りたたみ概要');
    await pg.locator('#rsv [data-rbr="bk-2"]').click();
    await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bk-11"]').click();
    await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bk-12"]').click();
    assert.match(await pg.locator('#rsv .rs-loc').innerText(), /L4 \/ 4・#12[\s\S]*2026年4〜10月で C0 と R3 を1回だけ比べる › R3 の減りは別のずれの肩代わり/);
    // 縦型ツリー：同じカードを選んだまま、祖先が開いて見える。字下げは 3 段まで
    await pg.locator('#rsv [data-rmode="tree"]').click();
    assert.equal(await pg.locator('#rsv .rs-tree .rs-node.sel b').textContent(), 'R3 の減りは別のずれの肩代わり');
    assert.ok(await pg.locator('#rsv .rs-tree .rs-node.sel').isVisible());
    const ins = await pg.locator('#rsv .rs-trow').evaluateAll((xs) => xs.map((x) => Number((x as HTMLElement).style.getPropertyValue('--in'))));
    assert.ok(Math.max(...ins) <= 3);
    // ＋／−で子を開閉（観測条件の下）
    await pg.locator('#rsv [data-rtog="bk-4"]').click();
    assert.match(await pg.locator('#rsv .rs-tree').innerText(), /露場は芝/);
    // 横方向の展開：階層ごとの列。今のカードの列に印
    await pg.locator('#rsv [data-rmode="horizontal"]').click();
    assert.equal(await pg.locator('#rsv .rs-col').count(), 4);
    assert.match(await pg.locator('#rsv .rs-col.cur').innerText(), /階層 L4[\s\S]*R3 の減りは別のずれの肩代わり/);
    // 親 → 前の選択で戻る
    await pg.locator('#rsv [data-rpar]').click();
    assert.match(await pg.locator('#rsv .rs-bsel').innerText(), /2026年4〜10月で C0 と R3 を1回だけ比べる/);
    await pg.locator('#rsv [data-rprev]').click();
    assert.match(await pg.locator('#rsv .rs-bsel').innerText(), /R3 の減りは別のずれの肩代わり/);
    // 根拠（別の枝へも）→ 前の選択で戻る
    await pg.locator('#rsv .rs-b1 [data-rsheet="rel"]').click();
    assert.equal(await pg.locator('#rsv .rs-sheet .rs-relrow').count(), 2);
    await pg.locator('#rsv .rs-sheet [data-rjump="bk-10"]').click();
    assert.match(await pg.locator('#rsv .rs-bsel').innerText(), /日射の項の試作 R1・R2・R3/);
    await pg.locator('#rsv [data-rprev]').click();
    // 道筋：起点から 4 段。押すとその段へ
    await pg.locator('#rsv .rs-loc [data-rsheet="path"]').click();
    assert.equal(await pg.locator('#rsv .rs-sheet .rs-relrow').count(), 4);
    await pg.locator('#rsv .rs-sheet [data-rjump="bk-2"]').click();
    assert.match(await pg.locator('#rsv .rs-bsel').innerText(), /照り返し/);
    // カードを開いて戻ると、同じビュー・同じ選択
    await pg.locator('#rsv .rs-bar [data-rc="bk-2"]').click();
    await pg.click('#rsBack');
    await pg.waitForSelector('#rsv .rs-cols');
    assert.match(await pg.locator('#rsv .rs-bsel').innerText(), /照り返し/);
    // 全体に戻る
    await pg.locator('#rsv [data-rhome]').click();
    assert.match(await pg.locator('#rsv .rs-bsel').innerText(), /全体を見ている/);
    // ページ全体は横にあふれない（列だけが横に動く）
    assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：段階4：300 枚・深さ 20。3 ビューで同じ深いカード（L21）を保ち、描き直しは 1 秒以内。幅 320〜430・横向きであふれず、操作は 44px 以上`, async () => {
    const { pg, errs } = await openAt(b!, '#research/big/big-26');
    await pg.click('#rsBack'); await pg.waitForSelector('#rsv .rs-body');
    const times: Record<string, number> = {};
    for (const m of ['tree', 'horizontal', 'overview']) {
      times[m] = await pg.evaluate((mm) => { const btn = document.querySelector(`#rsv [data-rmode="${mm}"]`) as HTMLElement; const t = performance.now(); btn.click(); return Math.round(performance.now() - t); }, m);
      assert.match(await pg.locator('#rsv .rs-loc').innerText(), /L21 \/ 21・#26/, m);
      assert.ok(await pg.locator('#rsv .rs-node.sel').first().isVisible(), `${m}：深いカードが見える`);
    }
    // 幅の広い枝（40 枚）を開く・閉じる
    times.wide = await pg.evaluate(() => { const btn = document.querySelector('#rsv [data-rbr="big-3"]') as HTMLElement; const t = performance.now(); btn.click(); return Math.round(performance.now() - t); });
    console.log('研究マップ 300 枚の描き直し（ms）', JSON.stringify(times));
    for (const [k2, ms] of Object.entries(times)) assert.ok(ms < 1000, `${k2} ${ms}ms`);
    // 幅と横向き：ページはあふれない。横向きでもカードの並ぶ所が残る
    for (const [w, h] of [[320, 700], [375, 812], [390, 844], [430, 932], [844, 390]]) {
      await pg.setViewportSize({ width: w, height: h });
      for (const m of ['overview', 'tree', 'horizontal']) {
        await pg.locator(`#rsv [data-rmode="${m}"]`).click();
        assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${w}x${h} ${m}`);
        assert.ok(await pg.evaluate(() => document.getElementById('rsBody')!.clientHeight >= 120), `${w}x${h} ${m}：カードの並ぶ所が残る`);
      }
    }
    await pg.setViewportSize({ width: 390, height: 844 });
    // 操作の大きさ：全体図と下のシートのボタンは 44px 以上
    await pg.locator('#rsv .rs-b1 [data-rsheet="rel"]').click();
    const small = await pg.evaluate(() => [...document.querySelectorAll('#rsv button')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 44 && !(x as HTMLButtonElement).disabled; }).map((x) => (x.textContent || '').trim().slice(0, 20)));
    assert.deepEqual(small, []);
    // キーボード：Esc でシートを閉じ、焦点はシートの中から始まる
    assert.ok(await pg.evaluate(() => !!document.activeElement?.closest('.rs-sheet')));
    await pg.keyboard.press('Escape');
    assert.equal(await pg.locator('#rsv .rs-sheet').count(), 0);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：今の見立て：案・仮説ごとに5段階をつけ、親では有力の順に並ぶ。全体図の箱にも出る（自動では決めない）`, async () => {
    const { pg, errs } = await openAt(b!, '#research/bk/bk-3');
    const setSt = async (st: string, why: string, next = '') => {
      await pg.locator('#rsv .rs-stance [data-rform="stance"]').click();
      await pg.selectOption('#rsStance', st); await pg.fill('#rsSWhy', why); await pg.fill('#rsSNext', next);
      await pg.click('#rsSend');
      await pg.waitForFunction(() => /見立てを変えました|見立ては変わりません/.test(document.querySelector('#msg')?.textContent ?? ''));
    };
    // 風：追加調査が必要（理由が無ければ断る）
    await pg.locator('#rsv .rs-stance [data-rform="stance"]').click();
    await pg.selectOption('#rsStance', 'more'); await pg.fill('#rsSWhy', ''); await pg.click('#rsSend');
    await pg.waitForFunction(() => /why/.test(document.querySelector('#msg')?.textContent ?? ''));
    await pg.click('#rsCancel');
    await setSt('more', '強い日射で逆向きのずれ', '風速帯ごとに分ける');
    assert.match(await pg.locator('#rsv .rs-stance').innerText(), /今の見立て\s*追加調査が必要\s*強い日射で逆向きのずれ[\s\S]*次に確かめること：風速帯ごとに分ける/);
    // 照り返し：有力
    await pg.locator('#rsv .rs-jump [data-rjump="bk-1"]').click();
    await pg.locator('#rsv .rs-list [data-rc="bk-2"]').first().click();
    await setSt('strong', '2026年でも高い太陽の偏りが縮んだ', '晴れの昼を低く寄せすぎない形');
    // 起点：案ごとの見立てが有力の順
    await pg.locator('#rsv .rs-jump [data-rjump="bk-1"]').click();
    const t = await pg.locator('#rsv .rs-stands').innerText();
    assert.match(t, /有力\s*照り返し[\s\S]*次に確かめること：晴れの昼を低く寄せすぎない形[\s\S]*支持 1・反証 0・留保 4[\s\S]*追加調査\s*風/);
    // 全体図の箱にも見立ての札
    await pg.locator('#rsv [data-rmap]').click(); await pg.waitForSelector('#rsv .rs-body');
    await pg.locator('#rsv [data-rmode="overview"]').click();
    assert.match(await pg.locator('#rsv [data-rbr="bk-2"]').innerText(), /見立て：有力/);
    assert.match(await pg.locator('#rsv [data-rbr="bk-3"]').innerText(), /見立て：追加調査/);
    // 重みは左の帯の太さで：枝ごと受け継ぐ（照り返しの下の検証も太い）。見方は1行で
    assert.equal(await pg.locator('#rsv [data-rbr="bk-2"]').getAttribute('data-w'), 'strong');
    assert.equal(await pg.locator('#rsv [data-rbr="bk-3"]').getAttribute('data-w'), 'more');
    await pg.locator('#rsv [data-rbr="bk-2"]').click();
    assert.equal(await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bk-10"]').getAttribute('data-w'), 'strong', '枝の下は受け継ぐ');
    const bw = await pg.locator('#rsv [data-rbr="bk-2"]').evaluate((el) => parseFloat(getComputedStyle(el).borderLeftWidth));
    const bw2 = await pg.locator('#rsv [data-rbr="bk-3"]').evaluate((el) => parseFloat(getComputedStyle(el).borderLeftWidth));
    assert.ok(bw > bw2, `有力の帯（${bw}px）は追加調査（${bw2}px）より太い`);
    assert.match(await pg.locator('#rsv .rs-wkey').innerText(), /帯の太さ\s*有力\s*検討\s*追加調査\s*根拠不足\s*まだ見ていない/);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：320px でも 3 つのビューがあふれない`, async () => {
    const { pg, errs } = await openAt(b!, '#research/bk/bk-12');
    await pg.setViewportSize({ width: 320, height: 700 });
    await pg.click('#rsBack'); await pg.waitForSelector('#rsv .rs-body');
    for (const m of ['overview', 'tree', 'horizontal']) {
      await pg.locator(`#rsv [data-rmode="${m}"]`).click();
      assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), m);
      assert.ok(await pg.locator('#rsv .rs-node.sel').first().isVisible(), m);
    }
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：共有 URL のカードが見つからないときは、全体図を開いて知らせる`, async () => {
    const pg = await b!.newPage({ viewport: { width: 390, height: 844 } }), errs: string[] = [];
    pg.on('pageerror', e => errs.push(String(e)));
    await pg.goto(URL0 + '#research/bg/bg-999');
    await pg.waitForSelector('#gate:not([hidden])'); await pg.fill('#tok', 'adm'); await pg.click('#saveTok');
    await pg.waitForSelector('#rsv .rs-map');
    assert.match(await pg.locator('#msg').textContent() ?? '', /カード bg-999 はこのマップにありません/);
    assert.equal(await pg.evaluate(() => location.hash), '#research/bg');
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：関係：人が確かめた出典（誰が・いつ・何を）と、留保の効く部分・検証の続き。作業の状態は版を増やさない`, async () => {
    const { pg, errs } = await openAt(b!, '#research/bk/bk-17');
    await pg.locator('#rsv [data-rform="ref"]').click();
    await pg.selectOption('#rsRole', 'source_human');
    await pg.fill('#rsSeenWho', '渡辺さん'); await pg.fill('#rsSeenDate', '2026-12-03'); await pg.fill('#rsSeenWhat', 'Google アースの航空写真で露場'); await pg.fill('#rsSeenLimits', '黒球の正確な位置は見えない');
    await pg.click('#rsSend');
    await pg.waitForFunction(() => /つなぎました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#rsv').innerText(), /出典（人の確認）\s*渡辺さん・2026-12-03：Google アースの航空写真で露場[\s\S]*限界：黒球の正確な位置は見えない/);
    const rev = (await pg.locator('#rsv .rs-k').first().innerText()).match(/版 (\d+)/)![1];
    await pg.locator('#rsv [data-rform="state"]').click();
    await pg.selectOption('#rsWork', 'result');
    await pg.click('#rsSend');
    await pg.waitForFunction(() => /変えました|変わりません/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#rsv .rs-k').first().innerText(), new RegExp(`結果あり[\\s\\S]*版 ${rev}`), '状態を変えても版は増えない');
    // 検証の続き（2026年の比較 → 調整の期間の試作）
    await pg.close();
    const { pg: pg3 } = await openAt(b!, '#research/bk/bk-11');
    await pg3.locator('#rsv [data-rform="ref"]').click();
    await pg3.selectOption('#rsRole', 'continues');
    await pg3.fill('#rsTarget', 'bk-10');
    await pg3.click('#rsSend');
    await pg3.waitForFunction(() => /つなぎました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg3.locator('#rsv').innerText(), /検証の続き\s*日射の項の試作 R1・R2・R3（調整の期間）\s*版 1/);
    assert.deepEqual(errs, []);
    await pg3.close();
  });

  test(`${k}：1行でアイデアマップを始め、種類を選ばずに3案を並べ、1枝だけに問いを立てる。目的に効くかを元の目的と並べる`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.click('#t-research');
    const line = `雨の予報が変わったとき、青果の発注判断をしやすくしたい ${Date.now()}`;
    await pg.fill('#rsLine', line);
    await pg.selectOption('#rsProj', 'moon');
    await pg.click('#rsStart');
    await pg.waitForSelector('#rsv .rs-map');
    assert.match(await pg.locator('#rsv .rh').innerText(), /アイデア：雨の予報が変わったとき/);
    assert.match(await pg.locator('#rsv .rs-root').innerText(), /起点の案（アイデア）/);
    const root = await pg.locator('#rsv .rs-root').getAttribute('data-rsel');
    await pg.locator('#rsv .rs-root').click();
    await pg.locator(`#rsv .rs-bar [data-rc="${root}"]`).click();
    for (const t of ['前日14時の予報と現在を比較', '降り始めがずれたら通知', '前年の似た日を出す']) {
      await pg.locator('#rsv [data-rform="branch"]').click();
      assert.equal(await pg.locator('#rsKind').inputValue(), 'idea', '画面では「案」を最初から選んでいる');
      await pg.fill('#rsTitle', t); await pg.click('#rsSend');
      await pg.waitForFunction((x) => document.querySelector('#rsv .rs-card h2')?.textContent === x, t);
      await pg.click('#rsBack');
      await pg.waitForFunction((x) => document.querySelector('#rsv .rs-card h2')?.textContent === x, line);
    }
    // 1 枝（前日14時の比較）だけに問いを立てる。分かれた理由・目的へのつながりは任意
    await pg.locator('#rsv .rs-list [data-rc]').filter({ hasText: '前日14時の予報と現在を比較' }).click();
    await pg.locator('#rsv [data-rform="branch"]').click();
    await pg.selectOption('#rsKind', 'question');
    await pg.fill('#rsTitle', '受信遅れと予報の変更をどう見分ける？');
    await pg.locator('#rsv .rs-opt summary').click();
    await pg.fill('#rsF_fork', '予報の受信遅れも調べる');
    await pg.fill('#rsF_aim', '予報の変更を誤認しないための前提');
    await pg.click('#rsSend');
    await pg.waitForFunction(() => document.querySelector('#rsv .rs-card h2')?.textContent === '受信遅れと予報の変更をどう見分ける？');
    const t = await pg.locator('#rsv').innerText();
    assert.match(t, /分かれた理由\s*予報の受信遅れも調べる/);
    assert.match(t, /目的に効くか\s*元の目的\s*雨の予報が変わったとき[^\n]*\s*このカードのつながり\s*予報の変更を誤認しないための前提/);
    // 全体図：起点から3案、問いは1枝の下だけ
    await pg.locator('#rsv [data-rmap]').click();
    await pg.waitForSelector('#rsv .rs-map');
    assert.equal(await pg.locator('#rsv .rs-map > ul > li').count(), 3);
    assert.match(await pg.locator('#rsv .rs-br.open').innerText(), /前日14時の予報と現在を比較[\s\S]*受信遅れと予報の変更をどう見分ける？/);
    assert.equal(await pg.locator('#rsv .rs-map [data-rsel]').filter({ hasText: 'どう見分ける' }).count(), 1);
    // つながりの一覧と、プロジェクトのカードの「＋ アイデア」
    await pg.click('#rsBack');
    assert.match(await pg.locator('#rsEntry').innerText(), new RegExp(`${line}\\s*アイデア・工程グループ`));
    // プロジェクトのカードの「＋ アイデア」：そのプロジェクトを選んだ1行の入力へ
    await pg.click('#t-time');
    await pg.locator('[data-rs-new="moon"]:visible').first().click();
    assert.equal(await pg.locator('#rsProj').inputValue(), 'moon');
    assert.equal(await pg.evaluate(() => document.activeElement?.id), 'rsLine');
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：本番の形（18 枚）：深い枝から元の問いと枝分かれ元へ別々に1操作。共有 URL でも同じ道筋、全体図に戻ると枝・選択・焦点。ここから再開`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.click('#t-research');
    await pg.locator('.rs-entry [data-rs-open="bk"]').click();
    await pg.waitForSelector('#rsv .rs-map');
    assert.match(await pg.locator('#rsv .rs-map').innerText(), /観測・事実 2件/);
    await pg.locator('#rsv [data-rbr="bk-2"]').click();
    await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bk-11"]').click();
    await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bk-12"]').click();
    await pg.locator('#rsv .rs-bar [data-rc="bk-12"]').click();
    const path = /全体図\s*›\s*高い太陽[^›]*›\s*照り返し\s*›\s*2026年4〜10月で C0 と R3 を1回だけ比べる\s*›\s*R3 の減りは別のずれの肩代わり/;
    assert.match(await pg.locator('#rsv .rs-path').innerText(), path);
    const h2 = () => pg.locator('#rsv .rs-card h2').textContent();
    // 元の問いへ1操作、「‹」で今のカードへ。枝分かれ元へ1操作、「‹」で今のカードへ
    await pg.locator('#rsv .rs-jump [data-rjump="bk-1"]').click();
    assert.equal(await h2(), '高い太陽の下で、なぜ黒球温度を高めに推定する？');
    await pg.click('#rsBack'); assert.equal(await h2(), 'R3 の減りは別のずれの肩代わり');
    await pg.locator('#rsv .rs-jump [data-rjump="bk-11"]').click();
    assert.equal(await h2(), '2026年4〜10月で C0 と R3 を1回だけ比べる');
    await pg.click('#rsBack'); assert.equal(await h2(), 'R3 の減りは別のずれの肩代わり');
    assert.equal(await pg.evaluate(() => document.activeElement?.id), 'rsH', '開いたカードの見出しに焦点');
    // ここから再開（この端末）
    await pg.click('#rsResume');
    // 共有 URL から開く（履歴も保存状態もない）：同じ道筋。「‹」で全体図へ、照り返しが開き、そのカードが選ばれ焦点もある
    const pg2 = await b!.newPage({ viewport: { width: 390, height: 844 } });
    pg2.on('pageerror', e => errs.push(String(e)));
    await pg2.goto(URL0 + '#research/bk/bk-12');
    await pg2.waitForSelector('#gate:not([hidden])'); await pg2.fill('#tok', 'adm'); await pg2.click('#saveTok');
    await pg2.waitForSelector('#rsv .rs-path');
    assert.match(await pg2.locator('#rsv .rs-path').innerText(), path);
    await pg2.click('#rsBack');
    await pg2.waitForSelector('#rsv .rs-map');
    assert.equal(await pg2.locator('#rsv .rs-br.open [data-rbr]').getAttribute('data-rbr'), 'bk-2');
    assert.equal(await pg2.evaluate(() => (document.activeElement as HTMLElement)?.dataset.rsel), 'bk-12');
    await pg2.close();
    // 研究を開き直すと、再開の地点と前回見たカードが出て、1操作で戻れる
    await pg.click('#rsBack'); await pg.waitForSelector('#rsv .rs-map'); await pg.click('#rsBack');
    await pg.locator('.rs-entry [data-rs-open="bk"]').click();
    await pg.waitForSelector('#rsv .rs-map');
    assert.match(await pg.locator('#rsv .rs-resume').innerText(), /ここから再開：R3 の減りは別のずれの肩代わり/);
    await pg.locator('#rsv .rs-resume [data-rc="bk-12"]').click();
    assert.equal(await h2(), 'R3 の減りは別のずれの肩代わり');
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：研究マップの全体図：枝は押すとそれだけ開く。R3 の先の仮説までたどり、選ぶと関係が点線で出て、カードから戻ると同じ枝と位置`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.click('#t-research');
    await pg.locator('.rs-entry [data-rs-open="bg"]').click();
    await pg.waitForSelector('#rsv .rs-map');
    // はじめは最初の枝の名前だけ（中は閉じている）。関係の点線も出ない
    assert.equal(await pg.locator('#rsv .rs-map .rs-br.open').count(), 0);
    assert.equal(await pg.locator('#rsv .rs-map .rel').count(), 0);
    assert.equal(await pg.locator('#rsv .rs-map [data-rsel="bg-6"]').count(), 0);
    // 照り返しを押すと、その枝だけ開く
    await pg.locator('#rsv [data-rbr="bg-2"]').click();
    assert.equal(await pg.locator('#rsv .rs-map .rs-br.open').count(), 1);
    assert.match(await pg.locator('#rsv .rs-br.open').innerText(), /照り返し[\s\S]*2026年で C0 と R3 を比べた[\s\S]*R3 の改善は肩代わり/);
    // ほかの枝は名前だけ残る
    assert.match(await pg.locator('#rsv .rs-map').innerText(), /風[\s\S]*観測条件/);
    // R3 の検証を選ぶと、関係（照り返しの支持、肩代わりの留保）が点線で出る
    await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bg-6"]').click();
    assert.equal(await pg.locator('#rsv .rs-map button.rs-node.rel').count(), 2);
    // 下の「根拠」で一覧（向き・版）。閉じると元のまま
    await pg.locator('#rsv [data-rsheet="rel"]').first().click();
    const relText = await pg.locator('#rsv .rs-sheet').innerText();
    assert.match(relText, /これを支持の根拠に・版 1\s*照り返し/);
    assert.match(relText, /これを留保に・版 1・効く部分：照り返しの項だけで説明できるか\s*照り返し/, '同じ相手との2本目も出る');
    assert.match(relText, /これを留保に・版 1\s*R3 の改善は肩代わり/);
    // 同じ相手との関係が2本でも、両方出る（上書きしない）
    await pg.locator('#rsv .rs-sheet [data-rclose]').click();
    assert.match(await pg.locator('#rsv [data-rbr="bg-2"] .rs-rl').innerText(), /これを支持の根拠に・これを留保に/);
    // 先の仮説を選んで開く。道筋は 起点 › 照り返し › 検証 › 仮説
    await pg.locator('#rsv .rs-map button.rs-node[data-rsel="bg-7"]').click();
    const y = await pg.evaluate(() => document.getElementById('rsBody')!.scrollTop);
    await pg.locator('#rsv .rs-bar [data-rc="bg-7"]').click();
    assert.match(await pg.locator('#rsv .rs-path').innerText(), /全体図\s*›\s*高い太陽[^›]*›\s*照り返し\s*›\s*2026年で C0 と R3 を比べた\s*›\s*R3 の改善は肩代わり/);
    // 戻ると、同じ枝が開いたまま、同じカードを選び、同じ位置
    await pg.click('#rsBack');
    await pg.waitForSelector('#rsv .rs-map');
    assert.equal(await pg.locator('#rsv .rs-br.open [data-rbr]').getAttribute('data-rbr'), 'bg-2');
    assert.equal(await pg.locator('#rsv .rs-node.sel b').textContent(), 'R3 の改善は肩代わり');
    assert.equal(await pg.evaluate(() => document.getElementById('rsBody')!.scrollTop), y);
    // 事実のまとまりを押すと、事実が出る（ほかの枝は閉じる）
    await pg.locator('#rsv [data-rbr="facts"]').click();
    assert.equal(await pg.locator('#rsv .rs-map .rs-br.open').count(), 1);
    assert.match(await pg.locator('#rsv .rs-facts').innerText(), /2026年も高い太陽で高め/);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：研究マップ：全体図から開く。枝を足した直後は新しいカードへ（アドレス・再読み込み・戻る）。カードからは必ず全体図へ戻れる`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.click('#t-research');
    await pg.locator('.rs-entry [data-rs-open="bg"]').click();
    await pg.waitForSelector('#rsv:not([hidden])');
    await pg.locator('#rsv .rs-map [data-rbr="bg-3"]').click();
    await pg.locator('#rsv .rs-bar [data-rc="bg-3"]').click();
    await pg.locator('#rsv [data-rform="branch"]').click();
    await pg.selectOption('#rsKind', 'verify');
    const tN = `対流の式を比べる ${Date.now()}`;
    await pg.fill('#rsTitle', tN);
    await pg.click('#rsSend');
    await pg.waitForFunction((t) => document.querySelector('#rsv .rs-card h2')?.textContent === t, tN);
    const hash = await pg.evaluate(() => location.hash);
    assert.match(hash, /^#research\/bg\/bg-\d+$/); assert.notEqual(hash, '#research/bg/bg-3', 'アドレスは新しいカード');
    assert.match(await pg.locator('#rsv .rs-path').innerText(), new RegExp(`風\\s*›\\s*${tN}`), '道筋');
    // 戻ると、枝を足した元（風）へ
    await pg.click('#rsBack');
    await pg.waitForFunction(() => document.querySelector('#rsv .rs-card h2')?.textContent === '風');
    // 再読み込みで新しいカードに戻れる
    await pg.evaluate((h) => { location.hash = h; }, hash);
    await pg.reload(); await pg.waitForSelector('#rsv:not([hidden])');
    await pg.waitForFunction((t) => document.querySelector('#rsv .rs-card h2')?.textContent === t, tN);
    // 共有の URL から開いたカードでも、「‹」で全体図へ戻る（閉じない）。さっきのカードに印、全体図にも新しい枝
    await pg.click('#rsBack');
    await pg.waitForSelector('#rsv .rs-map');
    assert.ok(await pg.locator('#rsv').isVisible());
    assert.equal(await pg.evaluate(() => location.hash), '#research/bg');
    assert.equal(await pg.locator('#rsv .rs-node.sel b').textContent(), tN, '戻ると、さっきのカードを選んだまま枝が開いている');
    // 道筋の「全体図」からも戻れる。全体図の「‹」で閉じる
    await pg.locator('#rsv .rs-map [data-rbr="bg-2"]').click();
    await pg.locator('#rsv .rs-bar [data-rc="bg-2"]').click();
    await pg.locator('#rsv [data-rmap]').click();
    await pg.waitForSelector('#rsv .rs-map');
    await pg.click('#rsBack');
    assert.ok(await pg.locator('#rsv').isHidden());
    assert.deepEqual(errs, []);
    await pg.close();
  });

  test(`${k}：コネクタの合言葉（rel-2）：品質のタブで出すと、コネクタの URL を一度だけ見せる。一覧に合言葉は出ない。取り消せる`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.click('#t-qa');
    await pg.waitForSelector('#tokens #tkForm');
    await pg.fill('#tkLabel', `作業 ${k}`); await pg.selectOption('#tkRole', 'worker');
    await pg.click('#tkForm button');
    await pg.waitForSelector('#tkUrl');
    const url = await pg.locator('#tkUrl').innerText();
    assert.match(url, /\/mcp\/[A-Za-z0-9_-]{43}$/);
    const tok = url.split('/mcp/')[1];
    assert.match(await pg.locator('#tkList').innerText(), new RegExp(`作業 ${k}[\\s\\S]*作業スレッド[\\s\\S]*まだ使っていない`));
    assert.ok(!(await pg.locator('#tkList').innerText()).includes(tok), '一覧に合言葉は出ない');
    // あとから役割を変えられる（合言葉はそのまま）
    await pg.locator('#tkList .item', { hasText: `作業 ${k}` }).locator('[data-tkrole]').selectOption('read');
    await pg.waitForFunction((l) => [...document.querySelectorAll('#tkList .item')].some(x => x.textContent!.includes(l) && x.querySelector('.pill')!.textContent === '読むだけ' && x.textContent!.includes('変えた')), `作業 ${k}`);
    assert.equal(await pg.locator('#tkRepo').isChecked(), false, 'すべてのリポジトリが既定');
    // 画面のログインは端末ごとのセッション（rel-2 の 2 段目）：合言葉はブラウザに残らず、この端末が一覧に出る
    assert.equal(await pg.evaluate(() => localStorage.getItem('idea-flow-token')), null);
    assert.match(await pg.locator('#sesBox').innerText(), /画面に入っている端末[\s\S]*この端末/);
    pg.once('dialog', d => d.accept());
    await pg.locator('#tkList .item', { hasText: `作業 ${k}` }).locator('[data-revoke]').click();
    await pg.waitForFunction((l) => !document.querySelector('#tkList')!.textContent!.includes(l), `作業 ${k}`);
    assert.deepEqual(errs, []);
    await pg.close();
  });


  test(`${k}：前にブラウザに置いた合言葉は、一度だけセッションに替えて消す（rel-2 の 2 段目）`, async () => {
    const pg = await b!.newPage({ viewport: { width: 390, height: 844 } }), errs: string[] = [];
    pg.on('pageerror', e => errs.push(String(e)));
    await pg.goto(URL0);
    await pg.waitForSelector('#gate:not([hidden])');
    await pg.evaluate(() => localStorage.setItem('idea-flow-token', 'adm'));
    await pg.reload();
    await pg.waitForSelector('.room');
    assert.equal(await pg.evaluate(() => localStorage.getItem('idea-flow-token')), null);
    assert.ok(await pg.locator('#gate').isHidden());
    assert.deepEqual(errs, []);
    await pg.close();
  });

}
