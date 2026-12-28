/** Spotify の操作と、曲を選ぶ画面 */
export default function ({ assert, eventually, scenario, shot, OSM, TOKENS, LANDSCAPE }) {
  const plays = (spotify) => spotify.state.bodies.filter((b) => b.path === '/play');
  const openMusic = async (page, name = 'プレイリスト') => {
    await page.locator('.deck').getByRole('button', { name: '一時停止' }).waitFor(); // 曲が流れている
    await page.locator('.deck-buttons').getByRole('button', { name }).click();
    await page.getByRole('region', { name: '音楽' }).waitFor();
  };

  scenario('音楽: 自分のプレイリストを、1回押すだけで流す', async (open) => {
    const { page, spotify } = await open();
    await openMusic(page);
    await page.getByRole('button', { name: 'ドライブを再生' }).waitFor();
    await page.waitForTimeout(400);
    await shot(page, '10-playlists');
    assert.equal(await page.locator('.row').count(), 1 + 54, 'お気に入りと、100件を超えない全部のプレイリスト');
    assert.equal(await page.getByText('名前のないプレイリスト').count(), 1);
    await page.getByRole('button', { name: 'ドライブを再生' }).click();
    await page.locator('.deck').waitFor(); // 選んだら地図に戻る
    await eventually(() => plays(spotify).length === 1, '再生が届く');
    assert.deepEqual(plays(spotify)[0].body, { context_uri: 'spotify:playlist:drive' });

    await page.getByRole('button', { name: /プレイリストを開く/ }).click(); // 曲名を押しても開く
    await page.getByRole('button', { name: 'お気に入りの曲を再生' }).click();
    await eventually(() => plays(spotify).length === 2, 'お気に入りの曲が流れる');
    assert.equal(plays(spotify)[1].body.uris.length, 50);
    assert.equal(plays(spotify)[1].body.uris[0], 'spotify:track:s200');
    assert.equal(spotify.state.calls.filter((c) => c.includes('/me/playlists')).length, 2, '開き直しても、すぐには読み直さない（2ページ分）');
  });

  scenario('音楽: プレイリストの中から曲を選ぶ・シャッフルする', async (open) => {
    const { page, spotify } = await open();
    await openMusic(page);
    await page.getByRole('button', { name: 'ドライブの曲を見る' }).click();
    await page.getByRole('button', { name: '曲 50を再生', exact: true }).waitFor();
    await page.waitForTimeout(400);
    await shot(page, '11-songs');
    await page.getByRole('button', { name: 'もっと見る' }).click();
    await page.getByRole('button', { name: '曲 60を再生', exact: true }).click();
    await eventually(() => plays(spotify).length === 1, '再生が届く');
    assert.deepEqual(plays(spotify)[0].body, { context_uri: 'spotify:playlist:drive', offset: { position: 59 } }, 'その曲から、プレイリストの続きが流れる');

    await openMusic(page);
    await page.getByRole('button', { name: '眠気ざましの曲を見る' }).click();
    await page.getByRole('button', { name: '4曲めを再生' }).waitFor();
    assert.equal(await page.getByText('手元の曲').count(), 0, 'ここから流せない曲は出さない');
    await page.getByRole('button', { name: '4曲めを再生' }).click();
    await eventually(() => plays(spotify).length === 2, '再生が届く');
    assert.equal(plays(spotify)[1].body.offset.position, 3, '消えた曲があっても、順番はずれない');

    await openMusic(page);
    await page.getByRole('button', { name: 'ドライブの曲を見る' }).click();
    await page.getByRole('button', { name: '曲 1を再生', exact: true }).click();
    await page.locator('.deck').getByText('曲 1', { exact: true }).waitFor();
    await openMusic(page);
    await page.getByRole('button', { name: 'ドライブの曲を見る' }).click();
    await page.getByText('再生中').waitFor();
    assert.match(await page.locator('.row', { hasText: '再生中' }).innerText(), /^曲 1\n/, '流れている曲に印が付く');
    assert.equal(await page.getByText('再生中').count(), 1);
    await page.waitForTimeout(400);
    await shot(page, '11-playing');
    await page.getByRole('button', { name: 'シャッフル' }).click();
    await eventually(() => spotify.state.bodies.some((b) => b.path === '/shuffle' && b.query.state === 'true'), 'シャッフルにする');
    assert.equal(plays(spotify)[3].body.context_uri, 'spotify:playlist:drive');

    await openMusic(page);
    await page.getByRole('button', { name: 'Spotifyが作ったリストの曲を見る' }).click();
    await page.getByText('この曲の一覧は、Spotifyの決まりで表示できません').waitFor();
    await page.getByRole('button', { name: '再生', exact: true }).first().click();
    await eventually(() => plays(spotify).length === 5, '一覧が見られなくても再生はできる');
    assert.deepEqual(plays(spotify)[4].body, { context_uri: 'spotify:playlist:hidden' });
  });

  scenario('音楽: 曲を検索して流す', async (open) => {
    const { page, spotify } = await open();
    await openMusic(page, '曲を検索');
    const box = page.getByRole('searchbox', { name: '曲を検索' });
    await eventually(() => box.evaluate((e) => e === document.activeElement), 'すぐ打てる');
    await box.fill('ない曲');
    await page.keyboard.press('Enter');
    await page.getByText('見つかりませんでした').waitFor();
    await box.fill('夏');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: '夏 の曲 3を再生' }).waitFor();
    assert.equal(await page.locator('.row strong').first().innerText(), '夏 の歌手');
    await page.waitForTimeout(400);
    await shot(page, '12-music-search');
    await page.getByRole('button', { name: '夏 アルバムの曲を見る' }).click();
    await page.getByText('アルバムの2曲め').waitFor();
    await page.getByRole('button', { name: '一覧に戻る' }).click();
    await page.getByRole('button', { name: '夏 の曲 3を再生' }).click(); // 検索の結果は残っている
    await eventually(() => plays(spotify).length === 1, '再生が届く');
    const { uris, offset } = plays(spotify)[0].body;
    assert.deepEqual([uris.length, uris[offset.position]], [8, 'spotify:track:s502'], '続きの曲も並べて、選んだ曲から流す');
    await page.locator('.deck').waitFor();
  });

  scenario('音楽: 前からの連動では、つなぎ直してからプレイリストを開く', async (open) => {
    const { page, context } = await open({ tokens: { ...TOKENS, scope: undefined } });
    let authorize;
    await context.route('https://accounts.spotify.com/authorize?*', (route) => {
      authorize = new URL(route.request().url());
      const back = new URL(authorize.searchParams.get('redirect_uri'));
      back.search = `?code=abc&state=${authorize.searchParams.get('state')}`;
      return route.fulfill({ status: 302, headers: { location: back.href } });
    });
    await openMusic(page);
    await page.getByText('Spotifyをつなぎ直してください').waitFor();
    await shot(page, '13-reconnect');
    await page.getByRole('button', { name: 'つなぎ直す' }).click();
    await page.getByText('Spotifyとつながりました').waitFor();
    assert.match(authorize.searchParams.get('scope'), /playlist-read-private .*user-library-read/);
    await openMusic(page);
    await page.getByRole('button', { name: 'ドライブを再生' }).waitFor();
  });

  scenario('音楽: Spotifyが眠っていても流す。起きていなければ開くよう案内する', async (open) => {
    const { page, spotify } = await open({ spotifyState: { active: false } });
    await page.getByText('再生していません').waitFor();
    const choose = async () => {
      await page.locator('.deck-buttons').getByRole('button', { name: 'プレイリスト' }).click();
      await page.getByRole('button', { name: 'ドライブを再生' }).click();
    };
    await choose();
    await page.locator('.deck').getByText('曲 1', { exact: true }).waitFor();
    assert.equal(plays(spotify).at(-1).query.device_id, 'phone');
    assert.deepEqual(plays(spotify).at(-1).body, { context_uri: 'spotify:playlist:drive' });
    Object.assign(spotify.state, { active: false, device: false });
    await choose();
    await page.getByText('Spotifyが起きていません').waitFor();
    assert.equal(await page.getByRole('link', { name: '開く', exact: true }).getAttribute('href'), 'spotify:playlist:drive');
  });

  scenario('音楽: 横向きでも、地図を見ながら選べる', async (open) => {
    const { page } = await open({ screen: LANDSCAPE });
    await page.getByRole('button', { name: '一時停止' }).waitFor();
    await page.locator('.deck-buttons').getByRole('button', { name: 'プレイリスト' }).click();
    await page.getByRole('button', { name: 'ドライブを再生' }).waitFor();
    const [panel, map] = await Promise.all(['.panel', '.map-card'].map((s) => page.locator(s).boundingBox()));
    assert.ok(map.width > 450 && map.x === 0 && panel.x >= map.width - 1, '地図の右に並ぶ');
    assert.ok((await page.locator('.row').nth(2).boundingBox()).y < 260, '一度に3つは見える');
    await page.waitForTimeout(400);
    await shot(page, '14-landscape-music');
    await page.getByRole('tab', { name: '検索' }).click();
    await page.getByRole('searchbox', { name: '曲を検索' }).waitFor();
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.locator('.deck').waitFor();
  });

  scenario('Spotify: 止める・再生・曲送り・頭出し', async (open) => {
    const { page, spotify } = await open();
    const { calls } = spotify.state;
    const pressed = await page.getByRole('button', { name: '一時停止' }).evaluate(async (button) => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve));
      return button.ariaLabel;
    });
    assert.equal(pressed, '再生', '通信を待たずに切り替わる');
    await eventually(() => calls.includes('PUT /pause'), '一時停止が届く');
    await page.waitForTimeout(900);
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await eventually(() => calls.includes('PUT /play'), '再生が届く');
    await page.getByRole('button', { name: '次の曲' }).click();
    await page.getByText('海沿いの道').waitFor({ timeout: 2500 });
    await page.getByRole('button', { name: '前の曲' }).click();
    await page.getByText('Night Drive').waitFor({ timeout: 2500 });
    spotify.state.progress = 60_000;
    await page.waitForTimeout(8500); // 定期確認で 1:00 に追いつく
    await page.getByRole('button', { name: '前の曲' }).click();
    await eventually(() => calls.includes('PUT /seek'), '曲の途中なら頭出し');
    assert.equal(calls.filter((c) => c === 'POST /previous').length, 1);
  });

  scenario('Spotify: 眠っているスマホで再生を始める', async (open) => {
    const { page, spotify } = await open({ spotifyState: { active: false } });
    await page.getByText('再生していません').waitFor();
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await page.getByText('Night Drive').waitFor({ timeout: 10_000 }); // 次の定期確認（20秒後）を待たずに出る
    assert.deepEqual(spotify.state.calls.filter((c) => !c.startsWith('GET /') || c === 'GET /devices'), ['PUT /play', 'GET /devices', 'PUT /']);
  });

  scenario('Spotify: 期限切れのトークンは1回だけ更新する', async (open) => {
    const { page, spotify } = await open({ tokens: { ...TOKENS, accessToken: 'expired', expiresAt: Date.now() - 1 } });
    await page.getByText('Night Drive').waitFor();
    assert.equal(spotify.state.calls.filter((c) => c === 'TOKEN refresh_token').length, 1);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.spotify.tokens')));
    assert.equal(saved.accessToken, 'fresh');
    assert.equal(saved.refreshToken, 'rotated');
    assert.equal(saved.scope, TOKENS.scope, '許可の範囲を忘れない');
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
    const { page, context } = await open({ settings: OSM, tokens: null, path: '?code=abc&state=st' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByText('あと1ステップです').waitFor();
    await shot(page, '15-handoff');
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
}
