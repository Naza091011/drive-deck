import { ROUTES } from '../fakes.mjs';

/** 位置情報・設定・画面の大きさなど、アプリ全体 */
export default function ({ assert, eventually, scenario, shot, GOOGLE, OSM, LANDSCAPE, SMALL }) {
  const askFirstSuggestion = async (page) => {
    await page.getByRole('button', { name: 'Claudeに聞く' }).click();
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
  };

  /**
   * iPhone の真似: 設定で許可するまで確認も出さずに断り、一度断ると開き直すまで二度と確認しない。
   * 設定が 'tap' なら、押した流れの中の要求だけを受け付ける。
   */
  const strictLocation = () => {
    let denied = false;
    window.__asked = [];
    const watchPosition = (ok, fail) => {
      const tapped = navigator.userActivation.isActive;
      window.__asked.push(tapped);
      const setting = JSON.parse(localStorage.getItem('test.iphoneSetting'));
      if (denied || !(setting === 'on' || (setting === 'tap' && tapped))) {
        denied = true;
        setTimeout(() => fail({ code: 1, PERMISSION_DENIED: 1, message: 'User denied Geolocation' }));
      } else setTimeout(() => ok({ timestamp: Date.now(), coords: { latitude: 35.3192, longitude: 139.5467, accuracy: 8, heading: null, speed: 0 } }), 50);
      return 1;
    };
    Object.defineProperty(Navigator.prototype, 'geolocation', { configurable: true, value: { watchPosition, clearWatch() {} } });
  };

  scenario('位置情報: 断られたら直し方を見て、直したら使える', async (open) => {
    const { page } = await open({ locationAllowed: false, init: strictLocation });
    const turnOn = page.getByRole('button', { name: '現在地をオンにする' });
    await turnOn.waitFor();
    assert.deepEqual(await page.evaluate(() => window.__asked), [], '押す前に許可を求めない');
    await page.waitForTimeout(800);
    await shot(page, '40-location-off');
    await turnOn.click();
    await page.getByRole('dialog', { name: '現在地の直し方' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__asked), [true], '押した流れの中で頼む');
    await page.waitForTimeout(300);
    await shot(page, '41-location-help');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '現在地が使えないとき' }).click();
    await page.evaluate(() => localStorage.setItem('test.iphoneSetting', '"on"'));
    await page.getByRole('button', { name: '直したので、もう一度' }).click();
    await turnOn.click();
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal(await turnOn.count(), 0);
    await page.reload();
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal((await page.evaluate(() => window.__asked)).length, 1, '次からは起動と同時に測る');
  });

  scenario('位置情報: 押したときしか受け付けないiPhoneでも使える', async (open) => {
    const { page } = await open({ storage: { 'test.iphoneSetting': 'tap' }, init: strictLocation });
    const turnOn = page.getByRole('button', { name: '現在地をオンにする' });
    const asked = () => page.evaluate(() => window.__asked);
    await turnOn.waitFor();
    assert.deepEqual(await asked(), [false], '前に許可されているので、起動と同時に頼む');
    await turnOn.click(); // 断られたページは開き直すまで頼めないので、ここで開き直す
    await eventually(async () => (await asked().catch(() => null))?.length === 0, '開き直す');
    await turnOn.click();
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.reload();
    await turnOn.waitFor();
    assert.deepEqual(await asked(), [], '次からは起動時に頼まず、ボタンを待つ');
    await turnOn.click();
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal(await page.getByRole('dialog').count(), 0, '直し方の案内は出さない');
  });

  scenario('位置情報: 返事が来ないままなら、直し方を案内する', async (open) => {
    const { page } = await open({
      locationAllowed: false,
      init: () => {
        const real = window.setTimeout;
        window.setTimeout = (run, ms, ...rest) => real(run, ms === 30_000 ? 300 : ms, ...rest);
        Object.defineProperty(Navigator.prototype, 'geolocation', { value: { watchPosition: () => 1, clearWatch() {} } });
      },
    });
    await page.getByRole('button', { name: '現在地をオンにする' }).click();
    await page.getByRole('button', { name: '現在地が使えないとき' }).click();
    await page.getByRole('dialog', { name: '現在地の直し方' }).waitFor();
  });

  scenario('位置情報が使えなくても、行き先は選べる', async (open) => {
    const { page } = await open({ settings: GOOGLE, geolocation: null });
    await page.getByRole('button', { name: '現在地をオンにする' }).waitFor();
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    assert.equal(await page.getByText('所要時間は不明').count(), 3);
    assert.equal(await page.locator('.place a.nav-button').count(), 3, '時間が出なくてもナビは始められる');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByText('現在地がわかると、道のりが出ます').waitFor();
  });

  scenario('ホーム画面から開くと、画面の下まで使う', async (open) => {
    const { page } = await open({ homeScreen: true, screen: { viewport: { width: 393, height: 793 }, insets: { top: 59, bottom: 34, left: 0, right: 0 } } });
    await page.locator('.me').waitFor({ state: 'attached' });
    const box = (selector) => page.locator(selector).first().evaluate((e) => e.getBoundingClientRect().toJSON());
    assert.equal((await box('.app')).bottom, 793, '広がる前も、見えている範囲に収まる');
    const before = await box('.map-card');
    await page.mouse.move(200, 700);
    await page.mouse.wheel(0, 300);
    assert.equal(await page.evaluate(() => window.scrollY), 0, '画面ごとずれない');
    await page.setViewportSize({ width: 393, height: 852 }); // iPhone が画面の下まで広げた
    await eventually(async () => (await box('.app')).bottom === 852, '下まで広がる');
    assert.equal((await box('.deck')).bottom, 852);
    assert.ok((await box('.deck-buttons')).bottom <= 852 - 24, '下端の線にボタンが重ならない');
    assert.equal((await box('.map-card')).height, before.height + 59, '増えた分は地図に使う');
    assert.equal((await box('.nav')).top, 0, '時計の後ろも色を塗る');
    const pill = await box('.search-pill');
    assert.ok(pill.top >= 59 && pill.top <= 76, `時計のすぐ下から始まる（${pill.top}px）`);
    assert.ok((await box('.search-pill span')).top >= 83, 'iPhone が上端に重ねるぼかし（95pxまで、下ほど弱い）に、文字は隠れない');
    /** iPhone は、上端（時計のまわり）に、ページの背景と同じ色のもやも重ねる。 */
    const paint = (selector) => page.locator(selector).evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).colorScheme]);
    assert.deepEqual([await paint('html'), await paint('body')], [['rgb(0, 0, 0)', 'dark'], ['rgb(0, 0, 0)', 'dark']], '昼も、時計のまわりが白くかすまない');
    assert.deepEqual(await paint('#root'), ['rgb(255, 255, 255)', 'light'], '画面は、昼の白いまま');
    await page.waitForTimeout(1200);
    await shot(page, '42-home-screen');
    await page.getByRole('button', { name: 'プレイリスト', exact: true }).click();
    assert.ok((await box('.map-card')).top >= 59, 'ほかの画面を開いても、時計の後ろに地図が来ない');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await eventually(async () => (await box('.sheet')).bottom === 852, '設定も下まで広がる');
    assert.ok((await box('.sheet-head h1')).top >= 83, '設定の見出しもぼかしに隠れない');
  });

  scenario('新しく追加したアイコンから開くと、時計のすぐ下から始まり、時計の後ろは黒く塗られる', async (open) => {
    // 時計は画面の外にある。それでも 100vh は、時計の分（59px）だけ長い。
    const { umihotaru } = ROUTES;
    const storage = { 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], drivingSince: null, selected: { name: umihotaru.name, lat: umihotaru.lat, lng: umihotaru.lng } } } };
    const { page, move } = await open({ homeScreen: true, storage, gps: umihotaru.at(0, { speed: 0 }), screen: { viewport: { width: 393, height: 793 }, insets: { top: 0, bottom: 34, left: 0, right: 0 } } });
    await page.locator('.me').waitFor({ state: 'attached' });
    const box = (selector) => page.locator(selector).first().evaluate((e) => e.getBoundingClientRect().toJSON());
    assert.equal((await box('body')).height, 793, '画面より長くならない');
    assert.equal((await box('.deck')).bottom, 793);
    /** WebKit は、上端の中央（4px下）にある張り付いた部品が、幅の9割以上・高さ10px超・単色なら、ぼかしの代わりにその色で塗る。 */
    const band = () =>
      page.evaluate(() => {
        let e = document.elementFromPoint(innerWidth / 2, 4);
        while (e && !['fixed', 'sticky'].includes(getComputedStyle(e).position)) e = e.parentElement;
        if (!e) return 'なし';
        const { width, height } = e.getBoundingClientRect();
        return width >= innerWidth * 0.9 && height > 10 && height < innerHeight / 2 ? getComputedStyle(e).backgroundColor : `${e.className} ${width}x${height}`;
      });
    const black = async (when) => eventually(async () => (await band()) === 'rgb(0, 0, 0)', `${when}も、上端が黒い帯になる（${await band()}）`);
    await black('出発する前');
    await page.getByRole('button', { name: 'プレイリスト', exact: true }).click();
    await page.locator('.music').waitFor();
    await black('音楽を開いたとき');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '目的地を消す' }).click();
    assert.ok((await box('.search-pill')).top <= 12);
    await black('最初の画面');
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await black('設定');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '行き先を検索' }).click();
    await black('検索');
    await page.evaluate((s) => localStorage.setItem('drive-deck.trip', JSON.stringify({ ...s, trip: { ...s.trip, drivingSince: Date.now() } })), storage['drive-deck.trip']);
    await page.reload();
    await move(umihotaru.at(100, { speed: 10 }));
    await page.locator('.cue').waitFor();
    await black('案内しているとき');
  });

  scenario('圏外でも起動し、電波が戻ると地図が出る', async (open) => {
    const { page, context, map } = await open();
    await page.evaluate(() => navigator.serviceWorker.ready);
    map.tilesDown = true;
    await context.setOffline(true); // 1回目の起動だけで、地図の部品まで保存できている
    await page.reload();
    await page.locator('.map-host canvas').waitFor();
    await page.getByRole('button', { name: 'Claudeに聞く' }).waitFor();
    const note = page.getByText('電波が弱いため、地図を表示できません');
    await note.waitFor();
    await shot(page, '43-offline');
    map.tilesDown = false;
    await context.setOffline(false);
    await page.getByText('Night Drive').waitFor();
    await page.locator('.me').waitFor({ state: 'attached', timeout: 12_000 });
    await note.waitFor({ state: 'detached' });
  });

  scenario('Google: 圏外でも起動し、電波が戻ると地図が出る', async (open) => {
    const { page, context } = await open({ settings: GOOGLE });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    await page.reload();
    await page.getByText('地図を読み込めません').waitFor();
    await page.getByRole('button', { name: 'Claudeに聞く' }).waitFor();
    await context.setOffline(false);
    await page.locator('.me').waitFor({ state: 'attached', timeout: 12_000 });
    await page.getByText('Night Drive').waitFor();
  });

  scenario('自分の古い保存だけを片付けて、同じ場所にあるほかのアプリの保存は残す', async (open) => {
    // 保存を片付けるのは sw.js が動き始めるときなので、先に並べておいてから始める
    const { page } = await open({ init: () => {
      const { register } = ServiceWorkerContainer.prototype;
      window.startWorker = () => register.call(navigator.serviceWorker, './sw.js');
      ServiceWorkerContainer.prototype.register = () => Promise.reject(new Error('まだ始めない'));
    } });
    const others = ['my-app-0123456789ab', 'my-app-lights', 'drive-deck-bike-0123456789ab', 'drive-deck-bike-lights'];
    const old = ['drive-deck-v1', 'drive-deck-0123456789ab', 'drive-deck-places-2020-01-01-abcdef'];
    const left = await page.evaluate(async (names) => {
      for (const name of names) await (await caches.open(name)).put('./mark', new Response(name));
      const { installing } = await window.startWorker();
      await new Promise((done) => installing.addEventListener('statechange', () => installing.state === 'activated' && done()));
      return caches.keys();
    }, [...others, ...old]);
    assert.deepEqual(others.filter((name) => !left.includes(name)), [], 'ほかのアプリの保存が消えた');
    assert.deepEqual(old.filter((name) => left.includes(name)), [], '自分の古い保存が残っている');
    assert.equal(left.filter((name) => /^drive-deck-[0-9a-f]{12}$/.test(name)).length, 1, `今の版の保存がある（${left}）`);
  });

  scenario('はじめて開いたとき', async (open) => {
    const { page } = await open({ settings: null, tokens: null, locationAllowed: false });
    await page.getByText('まずホーム画面に追加').waitFor();
    await shot(page, '44-first-run');
    await page.getByRole('button', { name: 'Safariのまま使う' }).click();
    await page.getByRole('button', { name: '現在地をオンにする' }).click(); // キーがなくても、すぐ地図を使える
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.getByText('Spotifyとつなぐ').waitFor();
    await page.reload();
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal(await page.getByText('まずホーム画面に追加').count(), 0, '1度閉じたら出さない');
    await page.getByRole('button', { name: '設定する' }).click();
    await page.getByRole('heading', { name: '設定', exact: true }).waitFor();
    assert.ok((await page.locator('#set-spotify').boundingBox()).y < 200, 'Spotify の説明を開く');
    await page.waitForTimeout(300);
    await shot(page, '45-settings-spotify');
  });

  scenario('設定が入っているとき', async (open) => {
    const { page } = await open();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByText('連動中').waitFor();
    assert.equal(await page.getByText('sk-ant-fake').count(), 0, 'キー全体は表示しない');
    await page.waitForTimeout(300);
    await shot(page, '46-settings');
    for (const name of ['OpenStreetMap contributors', 'OpenFreeMap', 'OpenMapTiles', 'Overture Maps', 'Nominatimの利用の決まり'])
      assert.equal(await page.getByRole('dialog').getByRole('link', { name }).count(), 1, `${name} の表示`);
    await page.getByRole('radio', { name: '使わない' }).click();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.settings')).tolls), false);
    await page.locator('#set-claude').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, '47-settings-end');
  });

  scenario('文字を打つ間も、入力欄がキーボードに隠れない', async (open) => {
    const { page } = await open({ settings: GOOGLE });
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    const showKeyboard = (height) =>
      page.evaluate((h) => {
        Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => h });
        window.visualViewport.dispatchEvent(new Event('resize'));
      }, height);
    await page.getByRole('textbox', { name: 'Claudeへの質問' }).focus();
    await showKeyboard(516);
    await page.waitForTimeout(500);
    await shot(page, '48-keyboard');
    const visible = async (locator) => {
      const input = await locator.boundingBox();
      assert.ok(input.y > 0 && input.y + input.height <= 516, `入力欄が見えている（下端 ${input.y + input.height}px）`);
    };
    await visible(page.getByRole('textbox', { name: 'Claudeへの質問' }));
    await showKeyboard(852);
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '曲を検索' }).click();
    await showKeyboard(516);
    await visible(page.getByRole('searchbox', { name: '曲を検索' }));
    await page.waitForTimeout(300);
    await shot(page, '49-keyboard-music');
  });

  for (const [name, screen, picture] of [
    ['横向き', LANDSCAPE, '50-landscape'],
    ['小さいiPhone', SMALL, '52-small'],
  ]) {
    scenario(`${name}: 最初の画面と、Claudeの答え`, async (open) => {
      const { page } = await open({ settings: GOOGLE, screen });
      await page.getByText('Night Drive').waitFor();
      await askFirstSuggestion(page);
      await page.locator('.place').nth(2).waitFor();
      await page.waitForTimeout(1200);
      await shot(page, `${picture}-claude`);
      const place = await page.locator('.place').first().boundingBox();
      assert.ok(place.x >= 0 && place.x + place.width <= screen.viewport.width);
      assert.ok(await page.getByRole('textbox', { name: 'Claudeへの質問' }).isVisible());
      await page.getByRole('button', { name: '閉じる' }).click();
      await page.locator('.nav--preview a.nav-button').waitFor();
      const start = await page.locator('.nav--preview a.nav-button').boundingBox();
      assert.ok(start.y + start.height <= screen.viewport.height, '「ナビ開始」が見えている');
    });
  }
}
