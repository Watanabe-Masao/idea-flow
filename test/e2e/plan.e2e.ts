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
  await pg.waitForSelector('.gr');
  return { pg, errs };
}

for (const k of kinds) {
  const launcher = k === 'webkit' ? webkit : chromium;
  let b: Browser | null = null;
  try { b = await launcher.launch(); } catch { test(`${k}：ブラウザが入っていないので飛ばす`, { skip: true }, () => {}); continue; }
  after(() => b!.close());

  test(`${k}：渡辺さんへの質問に、選択肢で答える`, async () => {
    const { pg, errs } = await open(b!, 390);
    await pg.evaluate(async () => {});
    assert.ok(await pg.locator('#qcard').isVisible(), '答え待ちの質問がある');
    await pg.locator('[data-ans]').first().click();
    await pg.waitForFunction(() => /に答えました/.test(document.querySelector('#msg')?.textContent ?? ''));
    assert.match(await pg.locator('#qcard').innerText(), /答えたもの/);
    assert.deepEqual(errs, []);
    await pg.close();
  });

  for (const width of [390, 1024]) test(`${k}・${width}：時系列 → 行を押すとカード（自動の状態・種類・つながり）→ 止まり・つながり・品質項目`, async () => {
    const { pg, errs } = await open(b!, width);
    assert.ok(await pg.locator('.gr').count() >= 6, '項目が6つ以上（ほかの試験の差し込みが足されることがある）');
    assert.match(await pg.locator('#kpis').innerText(), /レビュー待ち/);
    await pg.click('.gr[data-id="moon-1"]');
    const card = await pg.locator('#sheet-in').innerText();
    assert.match(card, /レビュー待ち/); assert.match(card, /自動：PR #652/); assert.match(card, /不具合/); assert.match(card, /担当 満月の物語/);
    await pg.click('#sheet-in .close');
    await pg.click('.gr[data-id="ui-3"]');
    await pg.fill('#cmT', `統計値の欄が長い ${width}`); await pg.click('#cmGo');
    await pg.waitForFunction((w) => document.querySelector('#sheet-in')?.textContent?.includes(`統計値の欄が長い ${w}`), width);
    assert.match(await pg.locator('#mine').innerText(), /返事待ち/);
    assert.match(await pg.locator('#sheet-in').innerText(), /待っている：気温の立ち位置/);
    await pg.click('#sheet-in .close');
    assert.match(await pg.locator('#mine').innerText(), /渡辺さんの番 1/);
    for (const t of ['stop', 'link', 'qa']) { await pg.click('#t-' + t); assert.ok(await pg.locator('#v-' + t).isVisible()); }
    const over = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `横にはみ出していない（${over}px）`);
    // 差し込みを残すと、受け口に出る
    await pg.fill('#inT', `字幕を大きく ${width}`); await pg.click('#inGo');
    await pg.waitForFunction((w) => document.querySelector('#inList')?.textContent?.includes(`字幕を大きく ${w}`), width);
    assert.ok(await pg.locator('.gr', { hasText: `字幕を大きく ${width}` }).count() >= 1, '差し込みは時系列にも出る');
    // PWA：マニフェストとアイコン
    const mf = await pg.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
    assert.equal(mf.display, 'standalone');
    assert.deepEqual(errs, []);
    await pg.close();
  });
}
