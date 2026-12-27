import { LABELS_JSON, makeZip, STARRED_JSON, TAKEOUT } from '../../test/fixtures/takeout.ts';
import { HERE } from '../fakes.mjs';

/** Google マップで付けたラベル（場所はどれも公共の場所） */
export default function ({ assert, dismissGoogleDialog, eventually, scenario, shot, GOOGLE }) {
  const file = (data, name = 'takeout-20240501T000000Z-1-001.zip', mimeType = 'application/zip') => ({ name, mimeType, buffer: Buffer.from(data) });
  const label = (name, north, east, extra = {}) => ({ name, lat: HERE.latitude + north / 111_195, lng: HERE.longitude + east / 90_700, ...extra });
  const MINE = [label('友達の家', 200, 0), label('職場', -60, 160, { kind: 'work' }), label('自宅', -120, -120, { kind: 'home', address: '神奈川県鎌倉市' })];
  const stored = (labels) => ({ 'drive-deck.labels': { at: Date.now(), labels } });
  const search = async (page) => {
    await page.getByRole('button', { name: '行き先を検索' }).click();
    return page.getByRole('dialog', { name: '場所を検索' });
  };
  const tiles = (sheet) => sheet.locator('.quick--labels button').allInnerTexts();

  scenario('ラベル: 書き出したファイルを選ぶと、検索に出て、押すと行き先になる', async (open) => {
    const { page, map } = await open();
    await page.locator('.me').waitFor({ state: 'attached' });
    await (await search(page)).getByRole('button', { name: 'Googleマップのラベルを取り込む' }).click();
    const section = page.locator('#set-labels');
    await section.waitFor();
    assert.ok((await section.boundingBox()).y < 200, 'ラベルの説明を開く');
    const link = section.getByRole('link', { name: 'Google データ エクスポート' });
    assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('target')], ['https://takeout.google.com/settings/takeout/custom/maps', '_blank']);
    await page.waitForTimeout(300);
    await shot(page, '60-labels-how');

    const input = section.getByLabel('ファイルを選ぶ');
    await input.setInputFiles(file(makeZip({ 'Takeout/マップ（マイプレイス）/保存した場所.json': STARRED_JSON })));
    await section.getByRole('alert').filter({ hasText: '書き出すときに「マップ」を選んでください' }).waitFor();
    await input.setInputFiles(file('写真', 'IMG_0001.zip'));
    await section.getByRole('alert').filter({ hasText: '「takeout-」で始まるファイル' }).waitFor();
    await input.setInputFiles(file(TAKEOUT));
    await page.getByText('ラベルを4件、取り込みました。ほかの1件は、ファイルに場所が入っていませんでした').waitFor();
    assert.equal(await section.getByRole('alert').count(), 0);
    assert.match(await section.locator('h2').innerText(), /4件/);
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.labels'))?.labels ?? null);
    assert.deepEqual((await saved())[0], { name: '友達の家', lat: 35.3258, lng: 139.5503, address: '神奈川県鎌倉市雪ノ下２丁目１−３１' });
    await page.waitForTimeout(300);
    await shot(page, '61-labels-done');
    await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: '閉じる' }).click();

    let sheet = await search(page);
    assert.deepEqual(await tiles(sheet), ['自宅\n220 m', '職場\n12.4 km', '友達の家\n800 m', '🍜 いつもの ラーメン\n5.5 km'], '自宅・職場・近い順');
    await page.waitForTimeout(300);
    await shot(page, '62-labels-search');
    await sheet.getByRole('searchbox').fill('友達');
    const row = sheet.getByRole('list', { name: 'ラベル' }).getByRole('button', { name: /友達の家/ });
    assert.match(await row.innerText(), /神奈川県鎌倉市雪ノ下/);
    assert.deepEqual([map.routes, map.searches, map.addresses], [[], [], []], '選ぶまで、どこにも送らない');
    await row.click();
    await page.locator('.preview-name strong', { hasText: '友達の家' }).waitFor();
    await page.locator('.preview-time b', { hasText: '56分' }).waitFor();
    assert.deepEqual(Object.values(map.routes.at(-1).locations.at(-1)).slice(0, 2), [35.3258, 139.5503]);

    await page.reload(); // 開き直しても残っている
    await page.getByRole('button', { name: '目的地を消す' }).click();
    sheet = await search(page);
    assert.equal((await tiles(sheet)).length, 4);
    await sheet.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await section.getByRole('button', { name: 'ラベルを消す' }).click();
    assert.equal(await saved(), null);
    await section.getByLabel('ファイルを選ぶ').setInputFiles(file(LABELS_JSON, 'Labeled places.json', 'application/json')); // 中の JSON だけでもよい
    await eventually(async () => (await saved())?.length === 4, 'JSON も読める');
  });

  scenario('ラベル: 地図の印を押すと行き先になる', async (open) => {
    const { page, move } = await open({ storage: stored(MINE), gps: { lat: HERE.latitude, lng: HERE.longitude } });
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(1800);
    await shot(page, '63-labels-map');
    const perMeter = (512 * 2 ** 15.3) / (40_075_017 * Math.cos((HERE.latitude * Math.PI) / 180)); // 1m が何 px か
    const tap = async (north, east) => {
      const car = await page.locator('.me i').boundingBox();
      await page.touchscreen.tap(car.x + car.width / 2 + east * perMeter, car.y + car.height / 2 - north * perMeter);
    };
    await tap(200, 0);
    await page.locator('.preview-name strong', { hasText: '友達の家' }).waitFor();
    await page.locator('.preview-time b', { hasText: '56分' }).waitFor();
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.waitForTimeout(1500);
    await tap(-120, -120);
    await page.locator('.preview-name strong', { hasText: '自宅' }).waitFor();
    await page.getByRole('button', { name: 'ナビ開始' }).click();
    await move({ lat: HERE.latitude, lng: HERE.longitude, speed: 8, heading: 0 });
    await page.waitForTimeout(2500);
    await shot(page, '64-labels-driving'); // 走っている間も、印と名前が出る
  });

  scenario('ラベル: 多いときは、近いものから出して、残りは一覧で選ぶ', async (open) => {
    const many = Array.from({ length: 40 }, (_, i) => label(`場所${i + 1}`, 300 * (i + 1), 0));
    const { page, map } = await open({ storage: stored([...many.reverse(), ...MINE]), map: { places: { 場所7: [] } } });
    await page.locator('.me').waitFor({ state: 'attached' });
    const sheet = await search(page);
    const [home, work, friend, , , all] = await tiles(sheet);
    assert.match(`${home} ${work} ${friend} ${all}`, /^自宅.*職場.*友達の家.*すべてのラベル（43）$/s);
    await sheet.getByRole('button', { name: 'すべてのラベル（43）' }).click();
    const rows = sheet.getByRole('list', { name: 'ラベル' }).getByRole('listitem');
    assert.equal(await rows.count(), 43);
    await sheet.getByRole('searchbox').fill('場所7');
    assert.equal(await rows.count(), 1);
    await page.keyboard.press('Enter'); // 地図の検索で見つからなくても、ラベルは出たまま
    await eventually(() => map.searches.length > 0, '地図も検索する');
    await page.waitForTimeout(400);
    assert.equal(await sheet.getByText('見つかりませんでした').count(), 0);
    await rows.getByRole('button', { name: /場所7/ }).click();
    await page.locator('.preview-name strong', { hasText: '場所7' }).waitFor();
  });

  scenario('ラベル: Googleの地図でも、印を押すと行き先になる', async (open) => {
    const { page, map } = await open({ settings: GOOGLE, storage: stored(MINE) });
    await dismissGoogleDialog(page);
    const mark = (name) => page.locator('.map-host').getByRole('button', { name, exact: true });
    await mark('友達の家').waitFor({ state: 'attached' });
    await page.waitForTimeout(800);
    await shot(page, '65-labels-google');
    await mark('友達の家').locator('svg').click();
    await page.locator('.preview-name strong', { hasText: '友達の家' }).waitFor();
    await page.locator('.preview-time b', { hasText: '12分' }).waitFor();
    assert.equal(await page.locator('.label-mark').count(), 2, '行き先にしたものは、ピンに替わる');
    assert.deepEqual([map.routes, map.searches, map.addresses], [[], [], []], 'ほかの地図のサービスは使わない');
  });
}
