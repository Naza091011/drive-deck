export default function (t) {
  const { assert, dismissGoogleDialog, eventually, scenario, shot, SETTINGS, TOKENS, driveAdvisor, LANDSCAPE, SMALL } = t;
  const googleCalls = (page) => page.evaluate(() => window.__googleCalls);
  const askFirstSuggestion = async (page) => {
    await page.getByRole('button', { name: /Claudeに聞く/ }).click();
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
  };
  const NAV = 'a.nav-button';

  /* ---------- 地図 ---------- */

  scenario('ホーム: 地図と再生中の曲が出る', async (open) => {
    const { page } = await open();
    await page.getByText('Night Drive').waitFor();
    await dismissGoogleDialog(page);
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal(await page.getByText(/km\/h|現在速度/).count(), 0, 'スピードメーターは出さない');
    const map = await page.locator('.map-card').boundingBox();
    assert.ok(map.height > 480, `地図が大きい（${map.height}px）`);
    await page.waitForTimeout(1200);
    await shot(page, '01-home');
  });

  scenario('地図をタップすると道のりと到着予想が出る', async (open) => {
    const { page } = await open();
    await dismissGoogleDialog(page);
    await page.waitForTimeout(800);
    const box = await page.locator('.map-host').boundingBox();
    await page.touchscreen.tap(box.x + 90, box.y + 190);
    await page.getByText('地図で選んだ場所').waitFor();
    await page.locator('.eta b', { hasText: /^\d\d:\d\d$/ }).waitFor();
    await page.locator('.eta', { hasText: '4.2' }).waitFor();
    const href = await page.locator(NAV).getAttribute('href');
    assert.match(href, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=35\.\d+%2C139\.\d+&travelmode=driving&dir_action=navigate$/);
    await page.waitForTimeout(900);
    await shot(page, '02-route');
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.getByText('地図をタップしてルート検索').waitFor();
    assert.equal(await page.locator(NAV).count(), 0);
  });

  scenario('検索して選ぶと行き先になる', async (open) => {
    const { page } = await open();
    await page.getByRole('button', { name: '場所を検索' }).click();
    await page.getByRole('searchbox').fill('海が見える公園');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /立石公園/ }).waitFor();
    await shot(page, '03-search');
    await page.getByRole('button', { name: /湘南平/ }).click();
    await page.locator('.target strong', { hasText: '湘南平' }).waitFor();
    await page.locator('.eta', { hasText: '27.4' }).waitFor();
    const href = new URL(await page.locator(NAV).getAttribute('href'));
    assert.equal(href.searchParams.get('destination_place_id'), 'fake-shonandaira');
    assert.equal(href.searchParams.get('destination'), '湘南平 高麗山公園');
    const { search } = await googleCalls(page);
    assert.equal(search[0].textQuery, '海が見える公園');
    assert.equal(Math.round(search[0].locationBias.center.lat), 35);
  });

  scenario('ナビ開始: Googleマップを開き、開かなければ別の方法を覚える', async (open) => {
    const { page, context } = await open({ storage: { 'drive-deck.trip': { at: Date.now(), trip: { candidates: [], selected: { name: '立石公園', lat: 35.2247, lng: 139.6197, placeId: 'fake-tateishi' } } } } });
    await context.route('https://www.google.com/maps/**', (r) => r.fulfill({ body: 'maps' }));
    const popup = context.waitForEvent('page');
    await page.locator(NAV).click();
    const opened = new URL((await popup).url());
    assert.equal(opened.searchParams.get('dir_action'), 'navigate');
    assert.equal(opened.searchParams.get('destination_place_id'), 'fake-tateishi');
    await (await popup).close();
    const fallback = page.getByRole('link', { name: 'アプリで開く' });
    await fallback.waitFor({ timeout: 5000 });
    await shot(page, '04-nav-fallback');
    assert.equal(await fallback.getAttribute('href'), 'comgooglemaps://?daddr=35.2247%2C139.6197&directionsmode=driving');
    await fallback.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault()));
    await fallback.click();
    await eventually(async () => (await page.locator(NAV).getAttribute('href')).startsWith('comgooglemaps://'), '次からはアプリを直接開く');
  });

  scenario('ナビを始めて戻ると、この画面の地図が車を追う', async (open) => {
    const { page, context } = await open({
      init: () => {
        const real = Date.now;
        window.__later = 0;
        Date.now = () => real() + window.__later;
      },
    });
    await context.route('https://www.google.com/maps/**', (r) => r.fulfill({ body: 'maps' }));
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    const popup = context.waitForEvent('page');
    await page.locator(`.place ${NAV}`).nth(1).click();
    await (await popup).close();
    await page.locator('.target strong', { hasText: '湘南平' }).waitFor(); // 選んでいなかった候補でも、その行き先になる
    assert.equal(await page.locator('.claude').count(), 0, '地図を大きくする');
    const following = page.locator('.round--on[aria-label="現在地に戻る"]');
    await following.waitFor();
    await page.getByRole('link', { name: /ナビ開始/ }).filter({ hasText: 'Googleマップの案内を開く' }).waitFor();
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
    await shot(page, '28-driving');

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
    await page.getByText('地図をタップしてルート検索').waitFor();
  });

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
    await dismissGoogleDialog(page);
    assert.deepEqual(await page.evaluate(() => window.__asked), [], '押す前に許可を求めない');
    const title = page.locator('.target strong');
    assert.ok(await title.evaluate((e) => e.scrollWidth <= e.clientWidth), '案内の文字が途切れない');
    await shot(page, '25-location-off');
    await turnOn.click();
    await page.getByRole('dialog', { name: '現在地の直し方' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__asked), [true], '押した流れの中で頼む');
    await page.waitForTimeout(300);
    await shot(page, '26-location-help');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '現在地が使えないとき' }).click();
    await page.evaluate(() => localStorage.setItem('test.iphoneSetting', '"on"'));
    await page.getByRole('button', { name: '直したので、もう一度' }).click();
    await turnOn.click();
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal(await turnOn.count(), 0);
    await page.locator('.eta').waitFor();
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

  scenario('位置情報が使えないとき', async (open) => {
    const { page } = await open({ geolocation: null });
    await page.getByRole('button', { name: '現在地をオンにする' }).waitFor();
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    assert.equal(await page.getByText('所要時間は不明').count(), 3);
    assert.equal(await page.locator(`.place ${NAV}`).count(), 3, '時間が出なくてもナビは始められる');
  });

  scenario('ホーム画面から開くと、画面の下まで使う', async (open) => {
    const { page } = await open({ homeScreen: true, screen: { viewport: { width: 393, height: 793 }, insets: { top: 59, bottom: 34, left: 0, right: 0 } } });
    await page.locator('.me').waitFor({ state: 'attached' });
    await dismissGoogleDialog(page);
    const box = (selector) => page.locator(selector).evaluate((e) => e.getBoundingClientRect().toJSON());
    assert.equal((await box('.app')).bottom, 793, '広がる前も、見えている範囲に収まる');
    const before = await box('.map-card');
    await page.mouse.move(200, 700);
    await page.mouse.wheel(0, 300);
    assert.equal(await page.evaluate(() => window.scrollY), 0, '画面ごとずれない');
    await page.setViewportSize({ width: 393, height: 852 }); // iPhone が画面の下まで広げた
    await eventually(async () => (await box('.app')).bottom === 852, '下まで広がる');
    assert.equal((await box('.claude-bar')).bottom, 852 - 24);
    assert.equal((await box('.map-card')).height, before.height + 59, '増えた分は地図に使う');
    assert.equal((await box('.map-card')).top, 97, 'iPhone が上端に重ねるぼかし（96まで）の下から始まる');
    await page.waitForTimeout(300);
    await shot(page, '27-home-screen');
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await eventually(async () => (await box('.sheet')).bottom === 852, '設定も下まで広がる');
    assert.ok((await box('.sheet-head')).top >= 96, '設定の見出しもぼかしに隠れない');
  });

  scenario('アプリが終了しても行き先が残る', async (open) => {
    const { page } = await open();
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    await page.locator('.place-main').nth(1).click();
    await page.reload();
    await page.locator('.target strong', { hasText: '湘南平' }).waitFor();
    await page.locator('.eta', { hasText: '27.4' }).waitFor();
    assert.equal(await page.locator('.pin').count(), 3);
  });

  scenario('Googleのキーが間違っているとき', async (open) => {
    const { page } = await open({ realGoogleKeyCheck: true });
    await page.getByText('Googleのキーが使えません').waitFor({ timeout: 12_000 });
    await shot(page, '21-bad-google-key');
    await page.getByRole('button', { name: '設定を開く' }).click();
    await page.locator('#set-google').getByText('エラー').waitFor();
  });

  scenario('圏外でも起動し、電波が戻ると地図が出る', async (open) => {
    const { page, context } = await open();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // 2回目の起動でアプリの部品が保存される
    await page.getByText('Night Drive').waitFor();
    await context.setOffline(true);
    await page.reload();
    await page.getByText('地図を読み込めません').waitFor();
    await page.getByRole('button', { name: /Claudeに聞く/ }).waitFor();
    await shot(page, '22-offline');
    await context.setOffline(false);
    await page.locator('.me').waitFor({ state: 'attached', timeout: 12_000 });
    await page.getByText('Night Drive').waitFor();
  });

  /* ---------- Spotify ---------- */

  scenario('Spotify: 止める・再生・曲送り・頭出し', async (open) => {
    const { page, spotify } = await open();
    const { calls } = spotify.state;
    await page.getByRole('button', { name: '一時停止' }).click();
    await page.getByRole('button', { name: '再生', exact: true }).waitFor({ timeout: 400 }); // 通信を待たずに切り替わる
    await eventually(() => calls.includes('PUT /pause'), '一時停止が届く');
    await page.waitForTimeout(900);
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await eventually(() => calls.includes('PUT /play'), '再生が届く');
    await page.getByRole('button', { name: '次の曲' }).click();
    await page.getByText('海沿いの道').waitFor({ timeout: 2500 });
    await page.waitForTimeout(600);
    await shot(page, '05-next-track');
    await page.getByRole('button', { name: '前の曲' }).click();
    await page.getByText('Night Drive').waitFor({ timeout: 2500 });
    spotify.state.progress = 60_000;
    await page.waitForTimeout(8500); // 定期確認で 1:00 に追いつく
    await page.getByRole('button', { name: '前の曲' }).click();
    await eventually(() => calls.includes('PUT /seek'), '曲の途中なら頭出し');
    assert.equal(calls.filter((c) => c === 'POST /previous').length, 1);
  });

  scenario('Spotify: 眠っているスマホで再生を始める', async (open) => {
    const { page, spotify } = await open();
    spotify.state.active = false;
    await page.reload();
    await page.getByText('再生していません').waitFor();
    await shot(page, '06-spotify-idle');
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await page.getByText('Night Drive').waitFor({ timeout: 3000 });
    assert.deepEqual(spotify.state.calls.filter((c) => !c.startsWith('GET /') || c === 'GET /devices'), ['PUT /play', 'GET /devices', 'PUT /']);
  });

  scenario('Spotify: 期限切れのトークンは1回だけ更新する', async (open) => {
    const { page, spotify } = await open({ tokens: { ...TOKENS, accessToken: 'expired', expiresAt: Date.now() - 1 } });
    await page.getByText('Night Drive').waitFor();
    assert.equal(spotify.state.calls.filter((c) => c === 'TOKEN refresh_token').length, 1);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.spotify.tokens')));
    assert.equal(saved.accessToken, 'fresh');
    assert.equal(saved.refreshToken, 'rotated');
  });

  scenario('Spotify: 連携の期限（6か月）が切れたら、つなぎ直しを案内する', async (open) => {
    const { page, spotify } = await open({ tokens: { ...TOKENS, expiresAt: 0 }, spotifyState: { loginExpired: true } });
    await page.getByRole('button', { name: 'つなぐ' }).waitFor();
    await page.waitForTimeout(1500);
    assert.deepEqual(spotify.state.calls, ['TOKEN refresh_token'], '切れた後は通信を繰り返さない');
    assert.equal(await page.evaluate(() => localStorage.getItem('drive-deck.spotify.tokens')), null);
  });

  scenario('Spotify: Premiumでないとき・混雑時のお知らせ', async (open) => {
    const { page, spotify } = await open();
    await page.getByText('Night Drive').waitFor();
    spotify.state.failWith = { status: 403, body: { error: { status: 403, reason: 'PREMIUM_REQUIRED' } } };
    await page.getByRole('button', { name: '次の曲' }).click();
    await page.getByText('Spotify Premium が必要です').waitFor();
    spotify.state.failWith = { status: 429, body: { error: { status: 429, reason: 'QUOTA_EXCEEDED' } } };
    await page.getByText('利用回数の上限').waitFor({ timeout: 6000 });
  });

  scenario('Spotify: ログインして連動が始まる', async (open) => {
    const { page, context, spotify } = await open({ tokens: null });
    let authorize;
    await context.route('https://accounts.spotify.com/authorize?*', (route) => {
      authorize = new URL(route.request().url());
      const back = new URL(authorize.searchParams.get('redirect_uri'));
      back.search = `?code=abc&state=${authorize.searchParams.get('state')}`;
      return route.fulfill({ status: 302, headers: { location: back.href } });
    });
    await page.getByRole('button', { name: 'つなぐ' }).click();
    await page.getByText('Night Drive').waitFor();
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('code_challenge').length, 43);
    assert.match(authorize.searchParams.get('scope'), /user-modify-playback-state/);
    assert.equal(authorize.searchParams.get('redirect_uri'), 'http://localhost:4199/');
    assert.ok(spotify.state.calls.includes('TOKEN authorization_code'));
    assert.equal(new URL(page.url()).search, '', 'アドレスからコードを消す');
  });

  scenario('Spotify: Safariに戻ったときはコードで引き継ぐ', async (open) => {
    const { page, context } = await open({
      tokens: null,
      path: '?code=abc&state=st',
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByText('あと1ステップです').waitFor();
    await shot(page, '07-handoff');
    await page.getByRole('button', { name: 'コードをコピー' }).click();
    await page.getByText('コピーしました').waitFor();
    // ここからホーム画面のアプリ側（ログインを始めた側）
    await page.evaluate(() =>
      localStorage.setItem('drive-deck.spotify.pending', JSON.stringify({ verifier: 'v', state: 'st', clientId: 'fake-client', redirectUri: 'http://localhost:4199/' })),
    );
    await page.goto('http://localhost:4199/');
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('button', { name: 'コードを貼り付け' }).click();
    await page.getByText('Spotifyとつながりました').waitFor();
    await page.getByText('連動中').waitFor();
  }, { clipboard: true });

  /* ---------- Claude ---------- */

  scenario('Claude: 聞くと候補が出て、1回押すだけでナビ', async (open) => {
    const { page, claude } = await open();
    await dismissGoogleDialog(page);
    await page.getByRole('button', { name: /Claudeに聞く/ }).click();
    await page.waitForTimeout(700);
    await shot(page, '08-claude-open');
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
    await page.getByText('考えています').first().waitFor();
    await page.locator('.place').nth(2).waitFor();
    await page.getByText('立石公園がちょうど夕暮れに').waitFor();
    await eventually(async () => (await page.getByText('所要時間を計算中…').count()) === 0, '所要時間が出そろう');
    await page.waitForTimeout(1200);
    await shot(page, '09-claude-answer');
    assert.deepEqual(await page.locator('.place-time em').allTextContents(), ['38分', '52分', '1時間18分']);
    assert.equal(await page.locator('.pin').count(), 3);
    const first = new URL(await page.locator(`.place ${NAV}`).first().getAttribute('href'));
    assert.equal(first.searchParams.get('dir_action'), 'navigate');
    assert.equal(first.searchParams.get('destination_place_id'), 'fake-tateishi');

    await page.locator('.place-main').nth(2).click();
    await page.locator('.place--selected', { hasText: 'スカイラウンジ' }).waitFor();
    await page.waitForTimeout(1000);
    await shot(page, '10-claude-select');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.locator('.target strong', { hasText: 'スカイラウンジ' }).waitFor();
    await page.waitForTimeout(1000);
    await shot(page, '11-after-claude');

    const [r1, r2, r3] = claude.requests;
    assert.equal(claude.requests.length, 3);
    assert.match(r1.body.model, /^claude-/);
    assert.equal(r1.body.stream, true);
    assert.equal(r1.body.fallbacks, 'default');
    assert.equal(r1.body.thread, undefined);
    assert.deepEqual(r1.body.output_config, { effort: 'low' });
    assert.deepEqual(r1.body.tools.map((x) => x.name), ['search_places', 'show_destinations', 'web_search']);
    assert.match(r1.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.equal(r1.headers.authorization, 'Bearer sk-ant-fake');
    assert.match(r1.body.messages[0].content, /現在地: 緯度35\.3192, 経度139\.5467/);
    assert.deepEqual(r2.body.messages.slice(0, 1), r1.body.messages, '履歴は継ぎ足すだけ');
    assert.deepEqual(r3.body.messages.slice(0, 3), r2.body.messages);
    assert.deepEqual([r2.body.system, r2.body.tools], [r1.body.system, r1.body.tools]);
    const shown = JSON.parse(r3.body.messages.at(-1).content[0].content);
    assert.equal(shown[0].drive_time, '38分');
    assert.equal(shown[2].distance, '58.1 km');
    const { routes } = await googleCalls(page);
    assert.equal(routes.length, 3, '同じ道のりを二度計算しない');
  });

  scenario('Claude: 続けて聞ける', async (open) => {
    const { page, claude } = await open();
    await askFirstSuggestion(page);
    await page.getByText('立石公園がちょうど夕暮れに').waitFor();
    await eventually(async () => (await page.getByRole('button', { name: '送る' }).count()) === 1, '入力できる状態に戻る');
    await page.getByRole('textbox', { name: 'Claudeへの質問' }).fill('もっと近い所は？');
    await page.keyboard.press('Enter');
    await eventually(() => claude.requests.length >= 4, '2つ目の質問が届く');
    const before = claude.requests[2].body.messages;
    const after = claude.requests[3].body.messages;
    assert.deepEqual(after.slice(0, before.length), before, '前の会話はそのまま');
    assert.equal(after[before.length].role, 'assistant');
    assert.match(after[before.length].content[0].text, /立石公園/);
    assert.match(after.at(-1).content, /画面で選択中: 立石公園/);
    assert.match(after.at(-1).content, /もっと近い所は？$/);
    assert.deepEqual(after[1].content[0], { type: 'thinking', thinking: '', signature: 'sig-1' }, '思考ブロックは変えずに返す');
  });

  scenario('Claude: 途切れたら、その1往復だけやり直す', async (open) => {
    let dropped = false;
    const { page, claude } = await open({
      claude: (body, n) => {
        const answer = driveAdvisor(body);
        if (n === 3 && !dropped) {
          dropped = true;
          return { ...answer, cut: 900 };
        }
        return answer;
      },
    });
    await askFirstSuggestion(page);
    await page.getByText('箱根の椿ラインがおすすめです。').waitFor();
    assert.equal(claude.requests.length, 4);
    assert.equal(await page.locator('.answer').count(), 1, '途中までの文は残さない');
    assert.equal(await page.locator('.place').count(), 3);
  });

  scenario('Claude: Web検索が使えない組織では検索なしで続ける', async (open) => {
    const { page, claude } = await open({
      claude: (body) =>
        body.tools.some((x) => x.name === 'web_search')
          ? { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Web search is not enabled for this organization.' } } }
          : driveAdvisor(body),
    });
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    assert.deepEqual(claude.requests.map((r) => r.body.tools.length), [3, 2, 2, 2].slice(0, claude.requests.length));
  });

  scenario('Claude: Webで調べて、出典を出す', async (open) => {
    const { page, claude } = await open({
      claude: (body, n) =>
        n === 1
          ? {
              stop_reason: 'pause_turn',
              content: [
                { type: 'server_tool_use', id: 'srv-1', name: 'web_search', input: { query: '江の島 イルミネーション 開催' } },
                { type: 'web_search_tool_result', tool_use_id: 'srv-1', content: [{ type: 'web_search_result', url: 'https://example.com/event', title: '湘南の宝石', encrypted_content: 'x', page_age: null }] },
              ],
              delay: 300,
            }
          : {
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: '今夜は江の島のライトアップがあります。', citations: [{ type: 'web_search_result_location', url: 'https://example.com/event', title: '湘南の宝石', cited_text: '…', encrypted_index: 'x' }] }],
              delay: 700,
            },
    });
    await askFirstSuggestion(page);
    await page.getByText('Webで最新の情報を調べています').waitFor();
    await page.getByText('今夜は江の島のライトアップがあります。').waitFor();
    assert.equal(await page.getByRole('link', { name: '湘南の宝石' }).getAttribute('href'), 'https://example.com/event');
    assert.equal(claude.requests.length, 2, '調べものが長引いても自動で続きを受け取る');
    assert.equal(claude.requests[1].body.messages.at(-1).role, 'assistant');
  });

  scenario('Claude: 途中で止めて、別のことを聞ける', async (open) => {
    const { page, claude } = await open({ claude: (body, n) => (n === 1 ? { ...driveAdvisor(body), delay: 4000 } : driveAdvisor(body)) });
    await askFirstSuggestion(page);
    await eventually(() => claude.requests.length === 1, '質問が届く');
    await page.getByRole('button', { name: '止める' }).click();
    await page.getByRole('button', { name: '送る' }).waitFor();
    assert.equal(await page.locator('.entry .error').count(), 0, '自分で止めたときはエラーにしない');
    assert.equal(await page.locator('.entry .status').count(), 0);
    await page.getByRole('textbox', { name: 'Claudeへの質問' }).fill('海が見たい');
    await page.keyboard.press('Enter');
    await page.locator('.place').nth(2).waitFor();
  });

  scenario('Claude: 間違えたキーを入れ直すと、そのまま続けられる', async (open) => {
    const { page, context, claude } = await open({
      claude: (body, n) => (n === 1 ? { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } } : driveAdvisor(body)),
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await askFirstSuggestion(page);
    await page.getByRole('button', { name: '設定を開く' }).waitFor();
    await shot(page, '24-claude-key-error');
    await page.getByRole('button', { name: '設定を開く' }).click();
    await page.evaluate(() => navigator.clipboard.writeText('sk-ant-correct'));
    await page.locator('#set-claude').getByRole('button', { name: '変更' }).click();
    await page.locator('#set-claude').getByRole('button', { name: '貼り付け' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).first().click();
    await page.getByRole('button', { name: 'もう一度' }).click();
    await page.locator('.place').nth(2).waitFor();
    assert.equal(claude.requests[1].headers.authorization, 'Bearer sk-ant-correct');
  }, { clipboard: true });

  for (const [name, reply, text] of [
    ['キー間違い', { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }, 'APIキーが正しくありません'],
    ['残高不足', { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } } }, '残高が足りません'],
    ['回答を断られた', { stop_reason: 'refusal', content: [] }, '答えられませんでした'],
  ]) {
    scenario(`Claude: ${name}`, async (open) => {
      const { page, claude } = await open({ claude: () => reply });
      await askFirstSuggestion(page);
      await page.getByText(text).waitFor();
      assert.equal(claude.requests.length, 1, 'むだに繰り返さない');
      await page.getByRole('button', { name: 'もう一度' }).waitFor();
    });
  }

  scenario('Claude: キーなしならClaudeのアプリを開く', async (open) => {
    const { page, context } = await open({ settings: { ...SETTINGS, anthropicKey: '' } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await context.route('https://claude.ai/**', (r) => r.fulfill({ body: 'claude' }));
    await page.getByRole('button', { name: /Claudeに聞く/ }).click();
    await page.waitForTimeout(400);
    await shot(page, '12-claude-app-mode');
    const popup = context.waitForEvent('page');
    await page.getByRole('link', { name: 'おすすめのドライブ先を教えて' }).click();
    const url = new URL((await popup).url());
    assert.equal(url.origin + url.pathname, 'https://claude.ai/new');
    assert.match(url.searchParams.get('q'), /^おすすめのドライブ先を教えて\n/);
    assert.match(url.searchParams.get('q'), /35\.3192, 139\.5467/);
    assert.match(url.searchParams.get('q'), /dir_action=navigate/);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url.searchParams.get('q'));
  }, { clipboard: true });

  /* ---------- はじめて・画面の向き ---------- */

  scenario('はじめて開いたとき', async (open) => {
    const { page, context } = await open({ settings: null, tokens: null, locationAllowed: false });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByText('まずホーム画面に追加').waitFor();
    await shot(page, '13-first-run-safari');
    await page.getByRole('button', { name: 'Safariのまま使う' }).click();
    await page.getByRole('heading', { name: '設定', exact: true }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, '14-settings');
    await page.evaluate(() => navigator.clipboard.writeText('  "AIza-test key"\n'));
    await page.locator('#set-google').getByRole('button', { name: '貼り付け' }).click();
    await page.getByRole('button', { name: '現在地をオンにする' }).click();
    await page.locator('.me').waitFor({ state: 'attached' });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.settings')).googleKey);
    assert.equal(saved, 'AIza-testkey');
    await shot(page, '15-not-linked');
  }, { clipboard: true });

  scenario('設定が入っているとき', async (open) => {
    const { page } = await open();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByText('連動中').waitFor();
    assert.equal(await page.getByText('sk-ant-fake').count(), 0, 'キー全体は表示しない');
    await page.locator('#set-claude').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, '16-settings-done');
  });

  scenario('文字を打つ間も、入力欄がキーボードに隠れない', async (open) => {
    const { page } = await open();
    await dismissGoogleDialog(page);
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    await page.getByRole('textbox', { name: 'Claudeへの質問' }).focus();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 516 });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(500);
    await shot(page, '23-keyboard');
    const input = await page.getByRole('textbox', { name: 'Claudeへの質問' }).boundingBox();
    assert.ok(input.y + input.height <= 516, `入力欄が見えている（下端 ${input.y + input.height}px）`);
  });

  scenario('横向き', async (open) => {
    const { page } = await open({ screen: LANDSCAPE });
    await page.getByText('Night Drive').waitFor();
    await dismissGoogleDialog(page);
    await page.waitForTimeout(1000);
    await shot(page, '17-landscape');
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    await page.waitForTimeout(1200);
    await shot(page, '18-landscape-claude');
  });

  scenario('小さいiPhone', async (open) => {
    const { page } = await open({ screen: SMALL });
    await page.getByText('Night Drive').waitFor();
    await dismissGoogleDialog(page);
    await page.waitForTimeout(1000);
    await shot(page, '19-small');
    await askFirstSuggestion(page);
    await page.locator('.place').nth(2).waitFor();
    await page.waitForTimeout(1200);
    await shot(page, '20-small-claude');
  });
}
