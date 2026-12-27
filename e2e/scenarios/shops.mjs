import { HERE, ROUTES } from '../fakes.mjs';

/** アプリと一緒に公開している、店と施設のデータ（public/places/）。検索と、地図の目印に使う。 */
export default function ({ assert, eventually, scenario, shot }) {
  const { umihotaru } = ROUTES;
  const KAMAKURA = { lat: HERE.latitude, lng: HERE.longitude, speed: 0, heading: null };
  const search = async (page) => {
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: '行き先を検索' }).click();
    return page.getByRole('dialog', { name: '場所を検索' });
  };
  const rows = (sheet, name) => sheet.getByRole('list', { name }).getByRole('button');
  const chosen = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.trip'))?.trip.selected ?? null);

  scenario('検索: 打っている途中から候補が出て、押すと行き先になる', async (open) => {
    const { page, map, hosts } = await open({ gps: KAMAKURA });
    const sheet = await search(page);
    const box = sheet.getByRole('searchbox');
    const first = rows(sheet, '候補').first();
    await box.pressSequentially('すたば', { delay: 60 });
    await first.filter({ hasText: /スターバックス.*鎌倉市/s }).waitFor();
    assert.match(await first.innerText(), /スターバックス[^\n]*\n\d+ m\s*カフェ\s*神奈川県 鎌倉市/);
    assert.equal(await rows(sheet, '候補').count(), 10);
    assert.equal(await sheet.locator('.quick').count(), 0, '候補が出ている間は、ほかのボタンを隠す');
    await page.waitForTimeout(300);
    await shot(page, '70-suggest');

    await box.fill('');
    await sheet.getByRole('button', { name: 'コンビニ' }).waitFor(); // 消すと、最初の画面に戻る
    await box.fill('鎌倉 ラーメン');
    await first.filter({ hasText: /ラーメン.*鎌倉市/s }).waitFor();
    await box.fill('みなとみらい');
    await first.filter({ hasText: /みなとみらい駅.*横浜市西区/s }).waitFor();
    assert.deepEqual([map.searches, map.addresses], [[], []], '打っている言葉は、どこにも送らない');
    assert.ok(![...hosts].some((host) => /nominatim|gsi/.test(host)));
    await first.click();
    await page.locator('.preview-name strong', { hasText: 'みなとみらい駅' }).waitFor();
    await page.locator('.preview-time b', { hasText: '56分' }).waitFor();
  });

  scenario('検索: 足りないときだけ、地図の検索にも聞く', async (open) => {
    const shrine = { name: 'とても小さな神社', lat: '35.33', lon: '139.55', category: 'amenity', type: 'place_of_worship', importance: 0.1, display_name: 'とても小さな神社, 鎌倉市, 神奈川県, 日本' };
    const { page, map } = await open({ gps: KAMAKURA, map: { places: { とても小さな: [shrine] } } });
    const sheet = await search(page);
    await sheet.getByRole('searchbox').fill('コンビニ');
    await page.keyboard.press('Enter');
    await rows(sheet, '見つかった場所').first().waitFor();
    assert.equal(await rows(sheet, '見つかった場所').count(), 10);
    await sheet.getByRole('searchbox').fill('とても小さな神社');
    await sheet.getByRole('button', { name: '「とても小さな神社」をもっと探す' }).click();
    await rows(sheet, '見つかった場所').filter({ hasText: 'とても小さな神社' }).waitFor();
    assert.deepEqual(map.searches.map(({ q }) => /とても小さな/.test(q)), map.searches.map(() => true), 'コンビニは、手元のデータで足りる');
  });

  scenario('地図: 店の名前が出て、押すと行き先になる', async (open) => {
    const blocks = [];
    const { page, context } = await open({ gps: KAMAKURA });
    context.on('request', (request) => blocks.push(request.url()));
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(3_000);
    await shot(page, '71-shops');
    const map = await page.locator('.map-host').boundingBox();
    // どこに何があるかはデータしだいなので、見つかるまで順に押す
    for (let y = 60; y < map.height - 60; y += 36) {
      for (let x = 40; x < map.width - 90; x += 36) {
        await page.touchscreen.tap(map.x + x, map.y + y);
        await page.locator('.preview-name strong').waitFor();
        const place = await chosen(page);
        if (place.address?.startsWith('神奈川県 鎌倉市') && place.category) {
          await shot(page, '72-shop-chosen');
          return;
        }
        await page.getByRole('button', { name: '目的地を消す' }).click();
        await page.waitForTimeout(700); // 元の場所へ戻るのを待つ
      }
    }
    assert.fail('押しても、店が選ばれない');
  });

  scenario('店のデータ: 走りながら先の分を読み、一度見た所は圏外でも出る', async (open) => {
    const { page, context, map, ride } = await open({ gps: umihotaru.at(0, { speed: 0 }) });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // ここからは、読んだものが残る
    const kept = () => page.evaluate(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith('drive-deck-places-'));
      return name ? (await (await caches.open(name)).keys()).filter(({ url }) => url.includes('/p/')).length : 0;
    });
    await eventually(async () => (await kept()) > 0, '映っている所を読む');
    const before = await kept();
    await ride(umihotaru, 0, 1_500);
    await eventually(async () => (await kept()) > before, '先の分も読む');

    let sheet = await search(page);
    await sheet.getByRole('searchbox').fill('スタバ');
    await rows(sheet, '候補').filter({ hasText: 'スターバックス' }).first().waitFor();
    map.tilesDown = true;
    await context.setOffline(true);
    await page.reload();
    sheet = await search(page);
    await sheet.getByRole('searchbox').fill('スタバ');
    await rows(sheet, '候補').filter({ hasText: 'スターバックス' }).first().waitFor();
  });

  scenario('店のデータ: 読めないときは、これまでどおり地図の検索と地図の絵を使う', async (open) => {
    const shop = { name: 'ローソン', lat: '35.3195', lon: '139.547', category: 'shop', type: 'convenience', importance: 0.05, display_name: 'ローソン, 鎌倉市, 神奈川県, 日本' };
    const { page, map } = await open({ gps: KAMAKURA, map: { places: { コンビニ: [shop] } }, init: () => {
      const real = window.fetch;
      window.fetch = (input, options) => (/\/(places|lights)\//.test(String(input.url ?? input)) ? Promise.reject(new TypeError('Failed to fetch')) : real(input, options));
    } });
    const sheet = await search(page);
    await sheet.getByRole('button', { name: 'コンビニ' }).click();
    await rows(sheet, '見つかった場所').filter({ hasText: 'ローソン' }).waitFor();
    assert.ok(map.searches.length > 0);
    await sheet.getByRole('button', { name: '閉じる' }).click();
    await page.waitForTimeout(1_500);
    await shot(page, '73-no-shops');
  });
}
