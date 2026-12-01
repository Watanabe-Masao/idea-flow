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

async function open(b: Browser, width: number) {
  const pg = await b.newPage({ viewport: { width, height: 844 } }), errs: string[] = [];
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

  test(`${k}：トークの一覧 → メインの部屋で、質問に選択肢で答える`, async () => {
    const { pg, errs } = await open(b!, 390);
    assert.match(await pg.locator('#nb-talk').innerText(), /^\d+$/, '下のタブに未読の数');
    const main = pg.locator('[data-room="main"]');
    assert.match(await main.innerText(), /メイン/); assert.ok(await main.locator('.badge').count() === 1, '答え待ちの質問は未読の数になる');
    const before = Number(await main.locator('.badge').innerText());
    await main.click();
    assert.ok(await pg.locator('#room').isVisible(), '部屋が開く');
    await pg.locator('#room [data-ans]').first().click();
    await pg.waitForFunction(() => /に答えました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#room').innerText(), /答えた/);
    assert.ok(await pg.locator('#room .m.r').count() >= 1, '答えは右の吹き出し');
    // ことばで答える：入力欄が答えの形になる
    await pg.locator('#room [data-free]').first().click();
    assert.match(await pg.locator('#rmT').getAttribute('placeholder') ?? '', /にことばで答える/);
    await pg.fill('#rmT', 'B 案で'); await pg.click('#rmGo');
    await pg.waitForFunction(() => document.querySelector('#room')?.textContent?.includes('B 案で'));
    await pg.click('#rmBack');
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'));
    const left = await pg.locator('[data-room="main"] .badge').count() ? Number(await pg.locator('[data-room="main"] .badge').innerText()) : 0;
    assert.equal(left, before - 2, '答えた分だけ未読が減る');
    // チップ：渡辺さんの番
    await pg.click('[data-chip="mine"]');
    assert.ok(await pg.locator('[data-room="ui-3"]').isVisible());
    assert.equal(await pg.locator('[data-room="moon-1"]').count(), 0);
    await pg.click('[data-chip="all"]');
    const over = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `横にはみ出していない（${over}px）`);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  for (const width of [390, 1024]) test(`${k}・${width}：時系列 → 行を押すとカード（自動の状態・種類・つながり）→ 止まり・つながり・品質項目`, async () => {
    const { pg, errs } = await open(b!, width);
    await pg.click('#t-time');
    assert.ok(await pg.locator('.gr').count() >= 6, '項目が6つ以上（ほかの試験の差し込みが足されることがある）');
    await pg.click('.gr[data-id="moon-1"]');
    const card = await pg.locator('#sheet-in').innerText();
    assert.match(card, /レビュー待ち/); assert.match(card, /自動：PR #652/); assert.match(card, /不具合/); assert.match(card, /担当 満月の物語/);
    await pg.click('#sheet-in .close');
    await pg.click('.gr[data-id="ui-3"]');
    assert.match(await pg.locator('#sheet-in').innerText(), /待っている：気温の立ち位置/);
    // カードから部屋へ。書き込むと右の吹き出しになり、一覧に「返事待ち」
    await pg.click('#sheet-in [data-talk]');
    assert.ok(await pg.locator('#room').isVisible());
    assert.match(await pg.locator('#room .pin').innerText(), /スクリーンショット/);
    await pg.fill('#rmT', `統計値の欄が長い ${width}`); await pg.click('#rmGo');
    await pg.waitForFunction((w) => document.querySelector('#room')?.textContent?.includes(`統計値の欄が長い ${w}`), width);
    await pg.click('#rmBack');
    await pg.waitForFunction(() => document.querySelector('#room')?.hasAttribute('hidden'));
    await pg.click('#t-talk');
    assert.match(await pg.locator('[data-room="ui-3"]').innerText(), /返事待ち/);
    assert.match(await pg.locator('[data-chip="mine"]').innerText(), /渡辺さんの番1/);
    await pg.click('#t-stop'); assert.match(await pg.locator('#kpis').innerText(), /レビュー待ち/);
    for (const t of ['stop', 'link', 'qa']) { await pg.click('#t-' + t); assert.ok(await pg.locator('#v-' + t).isVisible()); }
    const over = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `横にはみ出していない（${over}px）`);
    // 差し込みの部屋に書くと、受け口に出る
    await pg.click('#t-talk'); await pg.click('[data-room="inbox"]');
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
}
