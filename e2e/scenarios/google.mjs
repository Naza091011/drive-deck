/** Google マップを選んでいるとき。Google の決まりで、曲がり角の案内はこの画面に出さない。 */
export default function ({ assert, dismissGoogleDialog, eventually, scenario, shot, GOOGLE }) {
  const googleCalls = (page) => page.evaluate(() => window.__googleCalls);
  const NAV = 'a.nav-button';
  const TATEISHI = { name: '立石公園', lat: 35.2247, lng: 139.6197, placeId: 'fake-tateishi' };
  const saved = (engine) => ({ 'drive-deck.trip': { at: Date.now(), engine, trip: { candidates: [], selected: TATEISHI, drivingSince: null } } });
  const openGoogle = (open, options = {}) => open({ settings: GOOGLE, ...options });

  scenario('Google: 地図をタップすると道のりと到着予想が出る', async (open) => {
    const { page, map } = await openGoogle(open);
    await page.getByText('Night Drive').waitFor();
    await dismissGoogleDialog(page);
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(800);
    await shot(page, '20-google-home');
    const box = await page.locator('.map-host').boundingBox();
    assert.ok(box.height > 480, `地図が大きい（${box.height}px）`);
    await page.touchscreen.tap(box.x + 100, box.y + 380); // 施設の印がない所
    await page.getByText('地図で選んだ場所').waitFor();
    await page.locator('.preview-time b', { hasText: '12分' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'ラベルを付ける' }).count(), 1);
    assert.match(await page.locator('.preview-time').innerText(), /4\.2 km[\s\S]*\d\d:\d\d 着/);
    const href = await page.locator(NAV).getAttribute('href');
    assert.match(href, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=35\.\d+%2C139\.\d+&travelmode=driving&dir_action=navigate$/);
    await page.waitForTimeout(900);
    await shot(page, '21-google-route');
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.getByRole('button', { name: '行き先を検索' }).waitFor();
    assert.equal(await page.locator(NAV).count(), 0);
    assert.deepEqual([map.routes, map.searches, map.addresses], [[], [], []], 'ほかの地図のサービスは使わない');
  });

  scenario('Google: 検索して選ぶと行き先になる', async (open) => {
    const { page } = await openGoogle(open);
    await page.getByRole('button', { name: '行き先を検索' }).click();
    await page.getByRole('searchbox').fill('海が見える公園');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /立石公園/ }).waitFor();
    await page.getByRole('button', { name: /湘南平/ }).click();
    await page.locator('.preview-name strong', { hasText: '湘南平' }).waitFor();
    await page.locator('.preview-time', { hasText: '27.4' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'ラベルを付ける' }).count(), 0, 'Google で探した場所は、規約で保存できない');
    const href = new URL(await page.locator(NAV).getAttribute('href'));
    assert.equal(href.searchParams.get('destination_place_id'), 'fake-shonandaira');
    assert.equal(href.searchParams.get('destination'), '湘南平 高麗山公園');
    const { search } = await googleCalls(page);
    assert.equal(search[0].textQuery, '海が見える公園');
    assert.equal(Math.round(search[0].locationBias.center.lat), 35);
  });

  scenario('Google: ナビ開始でGoogleマップを開き、開かなければ別の方法を覚える', async (open) => {
    const { page, context } = await openGoogle(open, { storage: saved('google') });
    await context.route('https://www.google.com/maps/**', (r) => r.fulfill({ body: 'maps' }));
    const popup = context.waitForEvent('page');
    await page.locator(NAV).click();
    const opened = new URL((await popup).url());
    assert.equal(opened.searchParams.get('dir_action'), 'navigate');
    assert.equal(opened.searchParams.get('destination_place_id'), 'fake-tateishi');
    await (await popup).close();
    const fallback = page.getByRole('link', { name: 'アプリで開く' });
    await fallback.waitFor({ timeout: 5000 });
    await shot(page, '22-nav-fallback');
    assert.equal(await fallback.getAttribute('href'), 'comgooglemaps://?daddr=35.2247%2C139.6197&directionsmode=driving');
    await fallback.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault()));
    await fallback.click();
    await eventually(async () => (await page.locator(NAV).getAttribute('href')).startsWith('comgooglemaps://'), '次からはアプリを直接開く');
  });

  scenario('Google: ナビを始めて戻ると、この画面の地図が車を追う', async (open) => {
    const { page, context } = await openGoogle(open, {
      init: () => {
        const real = Date.now;
        window.__later = 0;
        Date.now = () => real() + window.__later;
      },
    });
    await context.route('https://www.google.com/maps/**', (r) => r.fulfill({ body: 'maps' }));
    await page.getByRole('button', { name: 'Claudeに聞く' }).click();
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
    await page.locator('.place').nth(2).waitFor();
    const popup = context.waitForEvent('page');
    await page.locator(`.place ${NAV}`).nth(1).click();
    await (await popup).close();
    await page.locator('.preview-name strong', { hasText: '湘南平' }).waitFor(); // 選んでいなかった候補でも、その行き先になる
    assert.equal(await page.locator('.claude').count(), 0, '地図を大きくする');
    const following = page.locator('.round--on[aria-label="現在地に戻る"]');
    await following.waitFor();
    await page.getByRole('link', { name: /ナビ開始/ }).filter({ hasText: 'Googleマップの案内へ' }).waitFor();
    assert.equal(await page.locator('.cue, .lane').count(), 0, 'Google の地図では、自作の案内を出さない');
    const nearCenter = async () => {
      const [me, map] = await Promise.all(['.me', '.map-host'].map((s) => page.locator(s).boundingBox()));
      return Math.hypot(me.x + me.width / 2 - map.x - map.width / 2, me.y + me.height / 2 - map.y - map.height / 2) < 12;
    };
    await eventually(nearCenter, '車が真ん中に来る');
    const km = async () => Number(/([\d.]+)\s*km/.exec(await page.locator('.eta').innerText())[1]);
    const arrival = () => page.locator('.eta b').first().innerText();
    assert.equal(await km(), 27.4);
    const [firstArrival, asked] = [await arrival(), (await googleCalls(page)).routes.length];

    await context.setGeolocation({ latitude: 35.306, longitude: 139.483, accuracy: 8 }); // 道なりに進む
    await eventually(async () => (await km()) < 24, '残りの距離が減る');
    await eventually(nearCenter, '進んでも真ん中のまま');
    assert.equal(await arrival(), firstArrival);
    assert.equal((await googleCalls(page)).routes.length, asked, '問い合わせは増やさない');
    await page.waitForTimeout(400);
    await shot(page, '23-google-driving');

    // 時間がたつと計算し直す。失敗しても、出ている道のりは消さない
    await page.evaluate(() => { window.__later = 6 * 60_000; window.__routesDown = true; });
    await context.setGeolocation({ latitude: 35.317, longitude: 139.43, accuracy: 8 });
    await eventually(async () => (await googleCalls(page)).routes.length === asked + 1, '計算し直す');
    await page.waitForTimeout(400);
    assert.equal(await arrival(), firstArrival);
    await page.evaluate(() => { window.__later = 8 * 60_000; window.__routesDown = false; });
    await context.setGeolocation({ latitude: 35.319, longitude: 139.404, accuracy: 8 });
    await eventually(async () => (await arrival()) !== firstArrival, '到着時刻が新しくなる');
    await page.waitForTimeout(400);
    await following.waitFor();
    assert.ok(await nearCenter(), '計算し直しても全体表示に戻らない');

    await page.reload(); // iPhone がこのアプリを終了させた
    await following.waitFor();
    await page.locator('.eta b', { hasText: /^\d\d:\d\d$/ }).first().waitFor();
    await eventually(nearCenter, '開き直しても車を追う');
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.getByRole('button', { name: '行き先を検索' }).waitFor();
  });

  scenario('Google: 別の地図で選んだ行き先は持ち越さない', async (open) => {
    const { page } = await openGoogle(open, { storage: saved('osm') });
    await page.getByRole('button', { name: '行き先を検索' }).waitFor();
    assert.equal(await page.getByText('立石公園').count(), 0);
  });

  scenario('Google: アプリが終了しても行き先が残る', async (open) => {
    const { page } = await openGoogle(open);
    await page.getByRole('button', { name: 'Claudeに聞く' }).click();
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
    await page.locator('.place').nth(2).waitFor();
    await page.locator('.place-main').nth(1).click();
    await page.reload();
    await page.locator('.preview-name strong', { hasText: '湘南平' }).waitFor();
    await page.locator('.preview-time', { hasText: '27.4' }).waitFor();
    assert.equal(await page.locator('.pin').count(), 3);
  });

  scenario('Google: キーが間違っているとき', async (open) => {
    const { page } = await openGoogle(open, { realGoogleKeyCheck: true });
    await page.getByText('Googleのキーが使えません').waitFor({ timeout: 12_000 });
    await shot(page, '24-bad-google-key');
    await page.getByRole('button', { name: '設定を開く' }).click();
    await page.locator('#set-map').getByText('キーのエラー').waitFor();
  });

  scenario('Google: キーがまだないときは、入れ方を案内する', async (open) => {
    const { page, context } = await openGoogle(open, { settings: { ...GOOGLE, googleKey: '' } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByText('Googleのキーが必要です').waitFor();
    await page.getByRole('button', { name: '設定する' }).click();
    await page.evaluate(() => navigator.clipboard.writeText('  "AIza-test key"\n'));
    await Promise.all([page.waitForEvent('load'), page.locator('#set-map').getByRole('button', { name: '貼り付け' }).click()]);
    const key = await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.settings')).googleKey);
    assert.equal(key, 'AIza-testkey');
  }, { clipboard: true });

  scenario('Google: 横向きでも、ロゴと著作権表示が角や部品に隠れない', async (open) => {
    const { page } = await openGoogle(open, { screen: { viewport: { width: 852, height: 393 }, insets: { top: 0, bottom: 21, left: 59, right: 59 } }, storage: saved('google') });
    await dismissGoogleDialog(page);
    await page.locator('.preview-time b').waitFor();
    await page.waitForTimeout(900);
    await shot(page, '25-google-landscape');
    const host = await page.locator('.map-host').boundingBox();
    assert.ok(393 - host.y - host.height >= 20 && host.x >= 8, '丸い角を避ける');
    for (const selector of ['.map-tools']) {
      const part = await page.locator(selector).boundingBox();
      assert.ok(part.y + part.height <= host.y + host.height - 20, `${selector} が著作権表示に重ならない`);
    }
  });
}
