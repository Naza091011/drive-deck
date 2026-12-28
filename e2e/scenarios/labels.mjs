import { LABELS_JSON, makeZip, STARRED_JSON, TAKEOUT } from '../../test/fixtures/takeout.ts';
import { HERE, ROUTES } from '../fakes.mjs';

/** 自分で付けたラベルと、Google マップから取り込んだラベル（場所はどれも公共の場所） */
export default function ({ assert, dismissGoogleDialog, eventually, scenario, shot, GOOGLE, LANDSCAPE, OSM }) {
  const file = (data, name = 'takeout-20240501T000000Z-1-001.zip', mimeType = 'application/zip') => ({ name, mimeType, buffer: Buffer.from(data) });
  const label = (name, north, east, extra = {}) => ({ name, lat: HERE.latitude + north / 111_195, lng: HERE.longitude + east / 90_700, ...extra });
  const MINE = [label('友達の家', 200, 0), label('職場', -60, 160, { kind: 'work' }), label('自宅', -120, -120, { kind: 'home', address: '神奈川県鎌倉市' })];
  const stored = (labels) => ({ 'drive-deck.labels': { at: Date.now(), labels } });
  const search = async (page) => {
    await page.getByRole('button', { name: '行き先を検索' }).click();
    return page.getByRole('dialog', { name: '場所を検索' });
  };
  /** 検索の画面に並ぶラベル（最後の「現在地にラベルを付ける」は除く） */
  const tiles = (sheet) => sheet.locator('.quick--labels button:not(.quick-add)').allInnerTexts();
  const labelsIn = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.labels'))?.labels ?? []);
  const title = (page, name) => page.locator('.preview-name strong').getByText(name, { exact: true }).waitFor();
  const naming = (page, name) => page.getByRole('dialog', { name, exact: true });
  const at = (north = 0, east = 0) => { const { lat, lng } = label('', north, east); return { lat, lng, speed: 0, heading: null }; };
  /** 現在地から見て、北へ north m・東へ east m の所を押す。 */
  const tap = async (page, north, east) => {
    const perMeter = (512 * 2 ** 15.3) / (40_075_017 * Math.cos((HERE.latitude * Math.PI) / 180)); // 1m が何 px か
    const car = await page.locator('.me i').boundingBox();
    await page.touchscreen.tap(car.x + car.width / 2 + east * perMeter, car.y + car.height / 2 - north * perMeter);
  };

  scenario('ラベル: 地図で選んだ場所に付けて、名前を直して、消す', async (open) => {
    const { page, map } = await open({ gps: at() });
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(1500);
    await tap(page, 200, 0);
    await page.locator('.preview-name strong').waitFor();
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.waitForTimeout(1200);
    // 店や施設のない所を探して押す（どこに何があるかはデータしだい）
    for (const [north, east] of [[150, 30], [150, -40], [90, 70], [240, 20], [60, -90]]) {
      await tap(page, north, east);
      await page.locator('.preview-name strong').waitFor();
      if ((await page.locator('.preview-name').innerText()) === '地図で選んだ場所') break;
      await page.getByRole('button', { name: '目的地を消す' }).click();
      await page.waitForTimeout(1200);
    }
    await title(page, '地図で選んだ場所');
    await page.locator('.preview-time b', { hasText: '56分' }).waitFor();
    await shot(page, '66-label-button');
    const routes = map.routes.length;

    await page.getByRole('button', { name: 'ラベルを付ける' }).click();
    let sheet = naming(page, 'ラベルを付ける');
    const box = sheet.getByLabel('ラベルの名前');
    await eventually(() => box.evaluate((e) => e === document.activeElement), 'すぐ打てる');
    assert.equal(await sheet.getByRole('button', { name: '保存' }).isDisabled(), true);
    assert.deepEqual(await sheet.locator('.quick button').allInnerTexts(), ['自宅', '職場'], '名前のない場所は、呼び名の候補に出さない');
    await page.waitForTimeout(300);
    await shot(page, '67-label-name');
    await box.fill('  友達の　家 ');
    await page.keyboard.press('Enter');
    await page.getByText('「友達の 家」を付けました').waitFor();
    await title(page, '友達の 家');
    const [saved] = await labelsIn(page);
    assert.deepEqual({ ...saved, lat: 0, lng: 0 }, { name: '友達の 家', lat: 0, lng: 0, own: true });
    assert.equal(map.routes.length, routes, '名前を付けても、道のりは計算し直さない');
    await page.waitForTimeout(300);
    await shot(page, '68-label-saved');

    await page.reload();
    await title(page, '友達の 家');
    await page.getByRole('button', { name: '目的地を消す' }).click();
    assert.deepEqual(await tiles(await search(page)), [`友達の 家\n${(await page.locator('.quick--labels small').innerText())}`]);
    await page.locator('.quick--labels button', { hasText: '友達の 家' }).click();
    await title(page, '友達の 家');
    await page.getByRole('button', { name: 'ラベルを直す' }).click();
    sheet = naming(page, 'ラベルを直す');
    assert.equal(await sheet.getByLabel('ラベルの名前').inputValue(), '友達の 家');
    assert.equal(await sheet.getByLabel('ラベルの名前').evaluate((e) => e === document.activeElement), false, '直すか消すかを選べるように、キーボードは出さない');
    await page.waitForTimeout(300);
    await shot(page, '69-label-edit');
    await sheet.getByLabel('ラベルの名前').fill('実家');
    await sheet.getByRole('button', { name: '保存' }).click();
    await title(page, '実家');
    await page.getByRole('button', { name: '元に戻す' }).click();
    await title(page, '友達の 家');
    assert.deepEqual((await labelsIn(page)).map((l) => l.name), ['友達の 家']);
    assert.equal(await page.locator('.toast').count(), 0);

    await page.getByRole('button', { name: 'ラベルを直す' }).click();
    await sheet.getByRole('button', { name: 'このラベルを消す' }).click();
    await page.getByText('「友達の 家」を消しました').waitFor();
    assert.deepEqual(await labelsIn(page), []);
    await page.getByRole('button', { name: '元に戻す' }).click();
    assert.equal((await labelsIn(page)).length, 1);
    await page.getByRole('button', { name: 'ラベルを直す' }).click();
    await sheet.getByRole('button', { name: 'このラベルを消す' }).click();
    await page.getByRole('button', { name: 'ラベルを付ける' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('drive-deck.labels')), null);
  });

  scenario('ラベル: 検索で見つけた店に、1回押すだけで付けられる', async (open) => {
    const { page } = await open({ gps: at() });
    await page.locator('.me').waitFor({ state: 'attached' });
    const sheet = await search(page);
    await sheet.getByRole('searchbox').fill('すたば');
    await sheet.getByRole('list', { name: '候補' }).getByRole('button').first().click();
    const shop = await page.locator('.preview-name strong').innerText();
    assert.match(shop, /スターバックス/);
    await page.getByRole('button', { name: 'ラベルを付ける' }).click();
    assert.deepEqual(await naming(page, 'ラベルを付ける').locator('.quick button').allInnerTexts(), ['自宅', '職場', shop]);
    await page.waitForTimeout(300);
    await shot(page, '74-label-shop');
    await naming(page, 'ラベルを付ける').locator('.quick button').last().click();
    await page.getByRole('button', { name: 'ラベルを直す' }).waitFor();
    const [{ name, address, own }] = await labelsIn(page);
    assert.deepEqual([name, own], [shop, true]);
    assert.match(address, /鎌倉市/);
  });

  scenario('ラベル: 現在地に付ける。自宅は1つだけで、付け直すと移る', async (open) => {
    const { page, map, move } = await open({ gps: { ...at(), accuracy: 80 } });
    await page.locator('.me').waitFor({ state: 'attached' });
    let sheet = await search(page);
    await page.waitForTimeout(300);
    await shot(page, '75-label-here');
    await sheet.getByRole('button', { name: '現在地にラベルを付ける' }).click();
    assert.equal(await page.getByRole('dialog', { name: '場所を検索' }).count(), 0);
    await naming(page, 'ラベルを付ける').getByText('約80mずれているかもしれません').waitFor();
    await move(at(400, 0)); // 名前を選んでいる間に動いても、押した時点の場所に付く
    await naming(page, 'ラベルを付ける').getByRole('button', { name: '自宅' }).click();
    await page.getByText('「自宅」を付けました').waitFor();
    const { lat, lng } = at();
    assert.deepEqual(await labelsIn(page), [{ name: '自宅', lat, lng, kind: 'home', own: true }]);
    assert.equal(await page.locator('.preview-name').count(), 0, '行き先は選ばない');
    assert.deepEqual([map.routes, map.searches, map.addresses], [[], [], []], 'どこにも送らない');
    await page.waitForTimeout(1200);
    await shot(page, '76-label-home');

    sheet = await search(page);
    assert.deepEqual(await tiles(sheet), ['自宅\n400 m']);
    await sheet.getByRole('button', { name: '現在地にラベルを付ける' }).click();
    const home = naming(page, 'ラベルを付ける').getByRole('button', { name: /自宅/ });
    assert.equal(await home.innerText(), '自宅\nここに変える');
    await home.click();
    assert.deepEqual((await labelsIn(page)).map((l) => [l.name, l.lat]), [['自宅', at(400, 0).lat]]);
    await page.getByRole('button', { name: '元に戻す' }).click();
    assert.deepEqual((await labelsIn(page)).map((l) => [l.name, l.lat]), [['自宅', lat]]);
  });

  scenario('ラベル: 設定の一覧から直す。取り込み直しても、自分で付けたものは残る', async (open) => {
    const mine = MINE.map((l) => ({ ...l, own: true })).filter((l) => l.kind !== 'work');
    const { page } = await open({ gps: at(), storage: { 'drive-deck.labels': { at: null, labels: mine } } });
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: '設定', exact: true }).click();
    const section = page.locator('#set-labels');
    await section.scrollIntoViewIfNeeded();
    assert.match(await section.locator('h2').innerText(), /2件/);
    const rows = section.getByRole('list', { name: 'ラベルの一覧' }).getByRole('button');
    assert.deepEqual(await rows.allInnerTexts(), ['自宅\n神奈川県鎌倉市\n直す', '友達の家\n直す']);
    assert.equal(await section.getByRole('button', { name: '取り込んだラベルを消す' }).count(), 0);
    await rows.nth(1).click();
    await naming(page, 'ラベルを直す').getByLabel('ラベルの名前').fill('親友の家');
    await page.keyboard.press('Enter');
    await page.getByText('「親友の家」に直しました').waitFor();
    assert.match(await rows.nth(1).innerText(), /親友の家/, '設定に戻る');

    await section.getByLabel('ファイルを選ぶ').setInputFiles(file(TAKEOUT));
    await page.getByText('ラベルを4件、取り込みました').waitFor();
    const all = async () => (await labelsIn(page)).map(({ name, own }) => (own ? `${name}（自分で）` : name));
    assert.deepEqual(await all(), ['自宅（自分で）', '親友の家（自分で）', '友達の家', '職場', '🍜 いつもの ラーメン'], '自宅は、自分で付けたほうを使う');
    await page.locator('.toast-close').click();
    await section.evaluate((e) => e.scrollIntoView());
    await page.waitForTimeout(300);
    await shot(page, '77-label-list');
    await section.getByRole('button', { name: '取り込んだラベルを消す' }).click();
    assert.deepEqual(await all(), ['自宅（自分で）', '親友の家（自分で）']);
    assert.equal(await rows.count(), 2);
  });

  /** iPhone の共有の画面の代わり。渡されたファイルを覚えておく。 */
  const share = () => {
    window.__shared = [];
    Navigator.prototype.canShare = ({ files }) => files.length > 0;
    Navigator.prototype.share = async ({ files: [given], ...rest }) => {
      if (window.__shareFails) throw new DOMException('', window.__shareFails);
      window.__shared.push({ name: given.name, type: given.type, data: await given.text(), rest: Object.keys(rest) });
    };
  };
  const openSettings = async (page) => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    const section = page.locator('#set-labels');
    await section.evaluate((e) => e.scrollIntoView());
    return section;
  };

  scenario('ラベル: 控えを作ると、アイコンを消したあとでも戻せる', async (open) => {
    const mine = MINE.map((l) => (l.kind === 'work' ? l : { ...l, own: true })); // 職場だけは Google から取り込んだもの
    const { page, hosts } = await open({ gps: at(), init: share, storage: stored(mine) });
    await page.locator('.me').waitFor({ state: 'attached' });
    let section = await openSettings(page);
    const make = section.getByRole('button', { name: '控えを作る' });
    await section.getByText('ホーム画面のアイコンを消すと一緒に消えます').waitFor();
    await page.waitForTimeout(300);
    await shot(page, '80-backup');

    await page.evaluate(() => (window.__shareFails = 'AbortError'));
    await make.click(); // 共有の画面を閉じてやめた
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.toast').count(), 0);
    await section.getByText('ホーム画面のアイコンを消すと一緒に消えます').waitFor();

    await page.evaluate(() => (window.__shareFails = ''));
    await make.click();
    await page.getByText('ラベルの控えを作りました').waitFor();
    await section.getByText('の控えに、いまのラベルが全部入っています').waitFor();
    const [{ name, type, data, rest }] = await page.evaluate(() => window.__shared);
    assert.match(name, /^Drive Deckのラベル \d{4}-\d\d-\d\d\.json$/);
    assert.deepEqual([type, rest], ['application/json', []]);
    await page.waitForTimeout(300);
    await shot(page, '81-backup-made');

    await section.getByRole('button', { name: '友達の家を直す' }).click();
    await naming(page, 'ラベルを直す').getByRole('button', { name: 'このラベルを消す' }).click();
    await section.getByText('に控えを作ったあと、ラベルが変わっています').waitFor();
    await page.getByRole('button', { name: '元に戻す' }).click();
    await section.getByText('の控えに、いまのラベルが全部入っています').waitFor();

    // アイコンを消して、入れ直した
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    section = await openSettings(page);
    await section.getByText('前に作った控えのファイルを選ぶと、ラベルが戻ります').waitFor();
    assert.equal(await make.count(), 0);
    const pick = section.getByLabel('控えから戻す');
    await pick.setInputFiles(file('写真', 'IMG_0001.json', 'application/json'));
    await section.getByRole('alert').filter({ hasText: '「Drive Deckのラベル」で始まるファイル' }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, '82-backup-wrong');
    await pick.setInputFiles(file(data, name, type));
    await page.getByText('控えから、ラベルを3件入れました').waitFor();
    assert.equal(await section.getByRole('alert').count(), 0);
    assert.deepEqual(await labelsIn(page), mine, 'まったく同じに戻る');
    await section.getByText('の控えに、いまのラベルが全部入っています').waitFor();
    await section.getByRole('button', { name: '取り込んだラベルを消す' }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, '83-backup-restored');
    await page.getByRole('button', { name: '元に戻す' }).click();
    assert.deepEqual(await labelsIn(page), []);
    await pick.setInputFiles(file(data, name, type));
    await page.getByText('控えから、ラベルを3件入れました').waitFor();
    await pick.setInputFiles(file(data, name, type));
    await page.getByText('控えのラベルは、もう全部あります').waitFor();
    assert.equal((await labelsIn(page)).length, 3);
    assert.deepEqual([...hosts].filter((h) => /drive|google|icloud/.test(h)), [], 'どこにも送らない');
  });

  scenario('ラベル: 共有の画面が使えなければ、控えをダウンロードする', async (open) => {
    const { page } = await open({ gps: at(), storage: stored(MINE) });
    await page.locator('.me').waitFor({ state: 'attached' });
    const section = await openSettings(page);
    const download = page.waitForEvent('download');
    await section.getByRole('button', { name: '控えを作る' }).click();
    assert.match((await download).suggestedFilename(), /^Drive Deckのラベル \d{4}-\d\d-\d\d\.json$/);
    const chunks = [];
    for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)).features.map((f) => f.properties.name), ['友達の家', '職場', '自宅']);
    await page.getByText('ラベルの控えを作りました').waitFor();
  });

  scenario('ラベル: 走っている間も、今いる所に付けられて、案内は続く', async (open) => {
    const { umihotaru } = ROUTES;
    const { page, map, ride } = await open({ gps: umihotaru.at(0, { speed: 0 }), storage: { 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], drivingSince: null, selected: { name: umihotaru.name, lat: umihotaru.lat, lng: umihotaru.lng } } } } });
    await page.getByRole('button', { name: 'ナビ開始' }).click();
    await ride(umihotaru, 0, 300);
    await page.locator('.cue-distance').waitFor();
    const routes = map.routes.length;
    await page.getByRole('button', { name: '場所を検索' }).click();
    await page.getByRole('button', { name: '現在地にラベルを付ける' }).click();
    await naming(page, 'ラベルを付ける').getByLabel('ラベルの名前').fill('また来たい所');
    await page.keyboard.press('Enter');
    await page.getByText('「また来たい所」を付けました').waitFor();
    await page.locator('.cue-distance').waitFor();
    assert.equal(map.routes.length, routes);
    assert.equal((await labelsIn(page))[0].name, 'また来たい所');
  });

  scenario('ラベル: 横画面でも、ボタンと入力が切れない', async (open) => {
    const { umihotaru } = ROUTES;
    const { page } = await open({ screen: LANDSCAPE, settings: { ...OSM, theme: 'night' }, gps: umihotaru.at(0, { speed: 0 }), storage: { 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], drivingSince: null, selected: { name: '大黒パーキングエリア 展望デッキ', lat: umihotaru.lat, lng: umihotaru.lng } } } } });
    await page.locator('.preview-time b', { hasText: '56分' }).waitFor();
    await page.waitForTimeout(1500);
    await shot(page, '78-label-landscape');
    const nav = await page.locator('.nav').boundingBox();
    for (const part of ['.preview-name', '.nav-label', '.nav-button', '.maps-link']) {
      const { x, y, width, height } = await page.locator(part).boundingBox();
      assert.ok(x >= nav.x && y >= nav.y && x + width <= nav.x + nav.width && y + height <= nav.y + nav.height + 0.5, `${part} が切れない`);
    }
    await page.getByRole('button', { name: 'ラベルを付ける' }).click();
    await page.waitForTimeout(400);
    await shot(page, '79-label-landscape-name');
    for (const button of await naming(page, 'ラベルを付ける').getByRole('button').all()) {
      const { x, y, width, height } = await button.boundingBox();
      assert.ok(x >= 0 && y >= 0 && x + width <= 852 && y + height <= 393, 'ボタンが画面に収まる');
    }
  });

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
    await section.getByRole('button', { name: '取り込んだラベルを消す' }).click();
    assert.equal(await saved(), null);
    await section.getByLabel('ファイルを選ぶ').setInputFiles(file(LABELS_JSON, 'Labeled places.json', 'application/json')); // 中の JSON だけでもよい
    await eventually(async () => (await saved())?.length === 4, 'JSON も読める');
  });

  scenario('ラベル: 地図の印を押すと行き先になる', async (open) => {
    const { page, move } = await open({ storage: stored(MINE), gps: { lat: HERE.latitude, lng: HERE.longitude } });
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(1800);
    await shot(page, '63-labels-map');
    await tap(page, 200, 0);
    await page.locator('.preview-name strong', { hasText: '友達の家' }).waitFor();
    await page.locator('.preview-time b', { hasText: '56分' }).waitFor();
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.waitForTimeout(1500);
    await tap(page, -120, -120);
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
