import { ROUTES } from '../fakes.mjs';

/** OpenStreetMap の地図と、曲がり角・信号の案内 */
export default function ({ assert, eventually, planned, scenario, shot, OSM, LANDSCAPE, SMALL, PORTRAIT }) {
  const { umihotaru, haneda } = ROUTES;
  const PLACE = { name: umihotaru.name, category: 'パーキングエリア', lat: umihotaru.lat, lng: umihotaru.lng };
  const found = [
    { name: '海ほたるPA', lat: String(umihotaru.lat), lon: String(umihotaru.lng), category: 'highway', type: 'services', importance: 0.3, display_name: '海ほたるPA, 東京湾アクアライン, 木更津市, 千葉県, 日本' },
  ];
  /** 行き先を決めた状態、または案内中の状態で開く。 */
  const trip = (drivingSince) => ({ 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], selected: PLACE, drivingSince } } });
  const driving = (options = {}) => ({ gps: umihotaru.at(0, { speed: 0 }), storage: trip(Date.now()), ...options });

  const phrase = (page) => page.locator('.cue-phrase').innerText();
  const says = (page, text, ms) => eventually(async () => (await phrase(page)) === text, `「${text}」と案内する`, ms);
  const PROHIBITED = /google|gstatic|ggpht/;

  scenario('案内: 検索 → 出発 → 何個目の信号かを数える', async (open) => {
    const { page, map, hosts, ride } = await open({ gps: umihotaru.at(0, { speed: 0 }), map: { places: { 海ほたる: found } } });
    await page.locator('.me').waitFor({ state: 'attached' });
    assert.equal(await page.getByText(/km\/h|現在速度/).count(), 0, 'スピードメーターは出さない');
    await page.getByRole('link', { name: '© OpenStreetMap contributors' }).waitFor();
    const box = await page.locator('.map-card').boundingBox();
    assert.ok(box.height > 480, `地図が大きい（${box.height}px）`);
    await page.waitForTimeout(1500);
    await shot(page, '01-home');

    await page.getByRole('button', { name: '行き先を検索' }).click();
    await page.getByRole('searchbox').fill('海ほたる');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /海ほたるPA/ }).waitFor();
    await shot(page, '02-search');
    await page.getByRole('button', { name: /海ほたるPA/ }).click();
    await planned(page, '56分');
    assert.match(await page.locator('.road').innerText(), /53\.4 km\s+有料/);
    assert.match(await page.locator('.preview-note').innerText(), /^渋滞なしなら\d\d:\d\d着\s*渋滞も見るならGoogleマップ$/);
    assert.equal(await page.locator('.road').count(), 1, '有料の橋しか行き方がなければ、有料を使わない道は並べない');
    const wish = ({ costing_options: { auto } }) => (auto.exclude_tolls ? '通らない' : auto.use_tolls === 0 ? '避ける' : '使う');
    assert.deepEqual(map.routes.map(wish), ['使う', '避ける', '通らない']);
    await page.waitForTimeout(1500);
    await shot(page, '03-preview');

    const tolls = page.getByRole('switch', { name: '有料道路' });
    await tolls.click();
    await eventually(() => map.routes.length === 5, '有料道路を使わない道を聞き直す');
    assert.ok(map.routes.every(({ at }, i) => i === 0 || at - map.routes[i - 1].at >= 1000), '1秒に1回までの約束を守る');
    await tolls.click();
    await eventually(() => map.routes.length === 8, '元に戻す');
    assert.deepEqual(map.routes.map(wish).slice(3), ['避ける', '通らない', '使う', '避ける', '通らない']);

    await page.getByRole('button', { name: '海ほたるPAへナビ開始' }).click();
    await says(page, '次の信号を左');
    await page.getByText('信号の数は地図のデータから数えています').waitFor();
    assert.equal(await page.locator('.plate').first().innerText(), '市役所前');
    await page.locator('.toast').getByRole('button', { name: '閉じる' }).click();

    const counts = [];
    for (let m = 1300; m <= 3800; m += 100) {
      await ride(umihotaru, m, m + 100);
      await page.waitForTimeout(30);
      const text = await phrase(page);
      if (counts.at(-1) !== text) counts.push(text);
    }
    assert.deepEqual(
      counts,
      ['この先を左', '10個目の信号を右', '9つ目の信号を右', '8つ目の信号を右', '7つ目の信号を右', '6つ目の信号を右', '5つ目の信号を右', '4つ目の信号を右', '3つ目の信号を右', '2つ目の信号を右', '次の信号を右'],
      '通り過ぎるたびに、数が1つずつ減る',
    );
    assert.equal(await page.locator('.cue-distance').innerText(), '2.2\nkm'.replace('\n', ''));
    assert.match(await page.locator('.cue-then').innerText(), /そのあと\s*左の入口から高速へ/);
    await page.waitForTimeout(1500);
    await shot(page, '04-lights');

    await ride(umihotaru, 3900, 6120);
    await says(page, '左の入口から高速へ');
    assert.match(await page.locator('.cue-detail').innerText(), /朝比奈IC[\s\S]*E16[\s\S]*横浜横須賀道路/);
    await ride(umihotaru, 6200, 7600, { speed: 22 });
    await says(page, '分岐を左へ');
    assert.equal(await page.locator('.plate--highway').first().evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(0, 117, 58)', '高速の名前は、標識と同じ緑の板にする');
    assert.match(await page.locator('.cue-detail').innerText(), /釜利谷JCT/);
    assert.equal(await page.locator('.eta-time').innerText(), '40分');

    assert.equal(map.routes.length, 8, '走っている間は、道を聞き直さない');
    assert.deepEqual([...hosts].filter((h) => PROHIBITED.test(h)), [], 'Google には何も問い合わせない');
    await page.getByRole('button', { name: '終了' }).click();
    await page.getByRole('button', { name: '海ほたるPAへナビ開始' }).waitFor();
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.getByRole('button', { name: '行き先を検索' }).waitFor();
  });

  scenario('案内: 道を外れたら引き直し、電波がなければ待つ', async (open) => {
    const { page, map, move, ride } = await open(
      driving({ map: { answer: (body, n) => (n === 1 ? umihotaru.answer : n === 2 ? null : haneda.answer) } }),
    );
    await says(page, '次の信号を左');
    await ride(umihotaru, 1300, 2500);
    await says(page, '5つ目の信号を右');
    for (let i = 0; i < 2; i++) await move(umihotaru.at(2500, { left: 150, speed: 8 }));
    await says(page, '5つ目の信号を右'); // 1〜2回だけなら、測位のずれとみなす
    const lost = haneda.at(0, { speed: 8 });
    for (let i = 0; i < 4; i++) await move({ ...lost, accuracy: 8 + i });
    await page.getByText('新しい道を探しています…').waitFor();
    await eventually(() => map.routes.length === 2, '引き直しを頼む');
    const [from] = map.routes[1].locations;
    assert.deepEqual([from.lat, from.lon].map((n) => n.toFixed(4)), [lost.lat, lost.lng].map((n) => n.toFixed(4)));
    assert.equal(from.heading, Math.round(lost.heading), '走っている向きを伝える');
    await page.waitForTimeout(500);
    assert.equal(await page.getByText('新しい道を探しています…').count(), 1, 'つながらない間は待つ');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await eventually(() => map.routes.length === 3, '電波が戻ったら、すぐ頼み直す');
    await says(page, '2つ目の信号でUターン');
    assert.equal(await page.locator('.lane').count(), 4, 'どの車線を走るかも出す');
    assert.equal(await page.locator('.lane--use').count(), 1);
    await shot(page, '05-rerouted');
    await move(haneda.at(60, { speed: 8 }));
    await page.waitForTimeout(1500);
    assert.equal(map.routes.length, 3, '新しい道に乗ったら、もう聞かない');
  });

  scenario('案内: のろのろ運転が続くと、到着を遅く見積もり直す', async (open) => {
    const { page, ride } = await open(driving());
    await says(page, '次の信号を左');
    const shown = async () => {
      const [, h = 0, m] = /^(?:(\d+)時間)?(?:(\d+)分)?$/.exec(await page.locator('.eta-time').innerText());
      return Number(h) * 60 + Number(m ?? 0);
    };
    const planned = (at) => (umihotaru.secondsAt(umihotaru.length) - umihotaru.secondsAt(at)) / 60;
    await ride(umihotaru, 0, 8_000);
    await eventually(async () => Math.abs((await shown()) - planned(8_000)) <= 1, '計算どおりに走っている間は、計算のまま');
    await ride(umihotaru, 8_000, 24_000, { every: 200, speed: 10, slow: 2 });
    await eventually(async () => (await shown()) > planned(24_000) * 1.25 && (await shown()) < planned(24_000) * 2, 'この先も混んでいるとみる');
    const slow = await shown();
    const arrival = await page.locator('.eta b').innerText();
    const expected = await page.evaluate((m) => [0, 1].map((late) => new Date(Date.now() + (m - late) * 60_000).toTimeString().slice(0, 5)), slow);
    assert.ok(expected.includes(arrival), `到着の時刻も、残りの時間に合う（${arrival} / ${expected}）`);
    await page.reload(); // iPhone がこのアプリを終了させた
    await eventually(async () => Math.abs((await shown()) - slow) <= 1, '開き直しても、混み具合を忘れない');
  });

  scenario('案内: 圏外で開き直しても、続きから案内する', async (open) => {
    const { page, context, map, ride } = await open(driving());
    await says(page, '次の信号を左');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await ride(umihotaru, 1300, 2500);
    await says(page, '5つ目の信号を右');
    map.tilesDown = true;
    await context.setOffline(true);
    await page.reload(); // iPhone がこのアプリを終了させた
    await says(page, '5つ目の信号を右');
    await page.locator('.map-host canvas').waitFor(); // 地図の部品も保存してある
    await ride(umihotaru, 2500, 3300);
    await says(page, '3つ目の信号を右');
    await page.getByText('電波が弱いため、地図を表示できません').waitFor();
    await page.locator('.me--driving').waitFor({ state: 'attached' }); // 地図の絵が届かなくても、道の線と車は出す
    await page.waitForTimeout(500);
    await shot(page, '06-offline-drive');
  });

  scenario('案内: 道に出る前と、着いたとき', async (open) => {
    const { page, move, ride } = await open(driving({ gps: { ...umihotaru.at(0, { left: 70, speed: 0 }), heading: null } }));
    await page.getByText('赤い線の道に出てください').waitFor();
    await eventually(async () => /そのあと\s*次の信号を左/.test(await page.locator('.cue-then').innerText()), '次の案内も小さく出す');
    assert.equal(await page.locator('.cue-icon').count(), 0, 'まだ曲がる向きを大きく出さない');
    /** 車が、地図の上から何割の所にいるか */
    const carAt = async () => {
      const [me, box] = await Promise.all(['.me', '.map-card'].map((s) => page.locator(s).boundingBox()));
      return (me.y + me.height / 2 - box.y) / box.height;
    };
    await eventually(async () => (await carAt()) > 0.2 && (await carAt()) < 0.5, '車の南にある赤い線も見える');
    await move(umihotaru.at(20, { speed: 5 }));
    await says(page, '次の信号を左');
    await eventually(async () => (await carAt()) > 0.65, '走り出したら、先の道を広く見せる');
    await move(umihotaru.at(umihotaru.length - 700, { speed: 15 }));
    await ride(umihotaru, umihotaru.length - 700, umihotaru.length - 120, { every: 50 });
    await says(page, 'まもなく目的地');
    await ride(umihotaru, umihotaru.length - 100, umihotaru.length - 10, { every: 30, speed: 4 });
    await page.getByText('目的地に着きました').waitFor();
    assert.equal(await page.locator('.eta').count(), 0);
    await shot(page, '07-arrived');
    await page.getByRole('button', { name: '終わる' }).click();
    await page.getByRole('button', { name: '行き先を検索' }).waitFor();
  });

  /** 地図の上から何割・左から何割の所に、車があるか */
  const carIn = async (page) => {
    const [me, box] = await Promise.all(['.me', '.map-card'].map((s) => page.locator(s).evaluate((e) => e.getBoundingClientRect().toJSON())));
    return { across: (me.x - box.x) / box.width, down: (me.y - box.y) / box.height };
  };
  /** 地図のどの方角が上になっているか（度）。車と行き先の、画面での並び方から求める。 */
  const upward = async (page, here) => {
    const [me, pin] = await Promise.all(['.me', '.pin--selected'].map((s) => page.locator(s).evaluate((e) => e.getBoundingClientRect().toJSON())));
    const north = (lat) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
    const angle = (right, up) => (Math.atan2(right, up) * 180) / Math.PI;
    const real = angle(umihotaru.lng - here.lng, north(umihotaru.lat) - north(here.lat));
    return (real - angle(pin.x - me.x, me.y - pin.y) + 720) % 360;
  };
  const turned = (page, at, degrees, message) =>
    eventually(async () => Math.abs(((((await upward(page, at)) - degrees + 540) % 360) + 360) % 360 - 180) < 4, message);

  scenario('地図: 案内していなくても、走り出すと進む向きが上になる', async (open) => {
    const start = umihotaru.at(0, { speed: 0 });
    const { page, move } = await open({ gps: start, storage: trip(null) });
    const button = page.getByRole('button', { name: '現在地に戻る' });
    const following = page.locator('.round--on[aria-label="現在地に戻る"]');
    await planned(page, '56分');
    await turned(page, start, 0, '行き先を選んだときは、北を上にして道のり全体を見せる');
    await button.click();
    await following.waitFor();
    await eventually(async () => Math.abs((await carIn(page)).down - 0.5) < 0.02, '動くまでは、車を真ん中に置く');
    await turned(page, start, 0, '動くまでは、北が上');

    let at = start;
    for (const m of [10, 20, 30, 40]) await move((at = umihotaru.at(m, { speed: 10 })));
    await turned(page, at, at.heading, '進む向きが上になる');
    await eventually(async () => Math.abs((await carIn(page)).down - 0.65) < 0.02, '先の道が広く見えるように、車を下に寄せる');
    assert.ok(Math.abs((await carIn(page)).across - 0.5) < 0.02);
    await page.waitForTimeout(400);
    await shot(page, '09-heading-up');
    await move({ ...at, speed: 0 });
    await page.waitForTimeout(1200);
    await turned(page, at, at.heading, '信号で止まっても、向きを戻さない');

    await page.getByRole('button', { name: 'プレイリスト', exact: true }).click();
    await page.locator('.music').waitFor();
    await eventually(async () => Math.abs((await carIn(page)).down - 0.65) < 0.02, '小さい地図でも、車が同じ所に見える');
    await page.locator('.panel-close').click();

    // 指で動かしている間は、車を追わない
    const box = await page.locator('.map-host').boundingBox();
    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 320, { steps: 6 });
    await page.mouse.up();
    await following.waitFor({ state: 'detached' });
    const before = at.heading;
    for (const m of [200, 215, 230]) await move((at = umihotaru.at(m, { speed: 10 })));
    assert.ok(Math.abs(at.heading - before) > 60, '曲がった先にいる');
    await page.waitForTimeout(800);
    await turned(page, at, before, '自分で見ている間は、勝手に回らない');
    await button.click();
    await turned(page, at, at.heading, '「現在地に戻る」で、また進む向きが上になる');
    await eventually(async () => Math.abs((await carIn(page)).down - 0.65) < 0.02, '車も元の所に戻る');

    // 案内を始めて、やめる
    await page.getByRole('button', { name: '海ほたるPAへナビ開始' }).click();
    await page.locator('.cue').waitFor();
    await page.getByRole('button', { name: 'プレイリスト', exact: true }).click();
    await page.locator('.music').waitFor();
    await eventually(async () => Math.abs((await carIn(page)).down - 0.71) < 0.03, '案内中の小さい地図でも、車が見える');
    await page.locator('.panel-close').click();
    await page.getByRole('button', { name: '終了' }).click();
    await turned(page, at, 0, '案内をやめると、北を上にして道のり全体を見せる');
    const [me, pin, map] = await Promise.all(['.me', '.pin--selected', '.map-card'].map((s) => page.locator(s).evaluate((e) => e.getBoundingClientRect().toJSON())));
    const middle = ((me.y + pin.y) / 2 - map.y) / map.height;
    assert.ok(middle > 0.4 && middle < 0.6, `道のりが、地図の真ん中に収まる（${middle.toFixed(2)}）`);
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await following.waitFor();
    await eventually(async () => Math.abs((await carIn(page)).down - 0.65) < 0.02, '行き先を消すと、車の所に戻る');
  });

  scenario('案内: 車で行けない場所や、圏外のとき', async (open) => {
    const { page, map } = await open({
      gps: umihotaru.at(0, { speed: 0 }),
      storage: trip(null),
      map: { answer: (body, n) => (n === 1 ? { status: 400, body: { code: 'NoSegment', message: 'No suitable edges near location' } } : n === 2 ? null : umihotaru.answer) },
    });
    await page.getByText('道を計算できませんでした').waitFor();
    await page.getByRole('button', { name: '海ほたるPAへナビ開始' }).click();
    await page.getByText('道を計算できませんでした。').waitFor();
    await page.getByRole('button', { name: 'もう一度' }).click();
    await eventually(() => map.routes.length === 2, '計算し直す');
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'もう一度' }).click();
    await says(page, '次の信号を左');
  });

  scenario('案内: Googleマップの案内にも切り替えられる', async (open) => {
    const { page, context, hosts } = await open({ gps: umihotaru.at(0, { speed: 0 }), storage: trip(null) });
    await context.route('https://www.google.com/maps/**', (r) => r.fulfill({ body: 'maps' }));
    const before = [...hosts];
    assert.deepEqual(before.filter((h) => PROHIBITED.test(h)), []);
    const popup = context.waitForEvent('page');
    await page.getByRole('link', { name: '渋滞も見るならGoogleマップ' }).click();
    const url = new URL((await popup).url());
    assert.equal(url.searchParams.get('destination'), `${umihotaru.lat},${umihotaru.lng}`);
    assert.equal(url.searchParams.get('dir_action'), 'navigate');
  });

  /** 文字が切れたり、箱からはみ出したりしていないか */
  const overflowing = (page, selector) =>
    page.locator(selector).evaluateAll((elements) =>
      elements
        .filter((e) => {
          const [own, parent] = [e.getBoundingClientRect(), e.closest('.nav, .deck, .map-card').getBoundingClientRect()];
          return own.right > parent.right + 1 || own.left < parent.left - 1 || own.bottom > parent.bottom + 1 || own.top < parent.top - 1 || e.scrollWidth > e.clientWidth + 1;
        })
        .map((e) => `${e.className}「${e.textContent}」`),
    );

  const SMALL_WIDE = { viewport: { width: 667, height: 375 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } };
  const MINI_WIDE = { viewport: { width: 812, height: 375 }, insets: { top: 0, bottom: 21, left: 50, right: 50 } };
  scenario('見やすさ: 出発前の画面が、どの大きさでも切れない', async (open) => {
    for (const [name, screen] of Object.entries({ 縦: PORTRAIT, 横: LANDSCAPE, 小さいiPhoneの縦: SMALL, 小さいiPhoneの横: SMALL_WIDE, miniの横: MINI_WIDE })) {
      const { page, context, problems } = await open({ screen, gps: umihotaru.at(0, { speed: 0 }), storage: trip(null) });
      await planned(page, '56分');
      await page.locator('.player-controls button').first().waitFor();
      const parts = '.preview-head > *, .road, .road > *, .preview-actions > *, .preview-note > *, .player-controls button, .deck-buttons button';
      assert.deepEqual(await overflowing(page, parts), [], name);
      await shot(page, `03-preview-${name}`);
      assert.deepEqual(problems, [], name);
      await context.close();
    }
  });

  for (const [name, screen, island] of [
    ['縦', PORTRAIT],
    ['横（カメラが左）', LANDSCAPE, 90],
    ['横（カメラが右）', LANDSCAPE, 270],
    ['小さいiPhoneの縦', SMALL],
    ['小さいiPhoneの横', SMALL_WIDE],
  ]) {
    scenario(`見やすさ: ${name}で、案内も操作も切れない`, async (open) => {
      const { page, ride } = await open(
        driving({ screen, init: island && `Object.defineProperty(ScreenOrientation.prototype, 'angle', { get: () => ${island} })` }),
      );
      const { width, height } = screen.viewport;
      const parts = '.cue-distance, .cue-phrase, .cue-detail > *, .cue-then > *, .eta > *, .eta p > *, .player-controls button, .deck-buttons button';
      await says(page, '次の信号を左');
      const map = await page.locator('.map-card').boundingBox();
      if (width > height) assert.ok(map.width / width > 0.54 && map.height === height, `横向きでは地図が左いっぱい（${map.width}×${map.height}）`);
      else assert.ok(map.height / height > 0.5, `地図が半分より大きい（${map.height}px）`);
      for (const [m, text] of [[1600, '9つ目の信号を右'], [6050, '次の信号を右'], [7600, '分岐を左へ'], [41700, '分岐を右へ']]) {
        await page.evaluate(() => sessionStorage.removeItem('gps'));
        await ride(umihotaru, m - 100, m, { every: 25 });
        await says(page, text);
        assert.deepEqual(await overflowing(page, parts), [], `${m}m`);
        if (m === 7600) {
          await page.waitForTimeout(1200);
          await shot(page, `08-${name.replace(/[（）]/g, '')}`);
        }
      }
      const [eta, tools] = await Promise.all(['.eta', '.map-tools'].map((s) => page.locator(s).boundingBox()));
      assert.ok(eta.x + eta.width <= tools.x, '到着予想が、右のボタンに重ならない');
      if (island) {
        const right = await page.locator('.deck-buttons button').last().evaluate((e) => innerWidth - e.getBoundingClientRect().right);
        assert.ok(island === 270 ? right >= 59 : right < 30, `カメラの側だけ余白をあける（右 ${right}px）`);
      }
    });
  }

  scenario('見やすさ: 夜は暗い色になり、設定で変えられる', async (open) => {
    const { page } = await open(driving({ settings: { ...OSM, theme: 'night' } }));
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const color = () => page.locator('.deck').evaluate((e) => getComputedStyle(e).backgroundColor);
    await says(page, '次の信号を左');
    assert.equal(await theme(), 'night');
    assert.equal(await color(), 'rgb(0, 0, 0)');
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(1500);
    await shot(page, '09-night');
    await page.getByRole('button', { name: '終了' }).click();
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('radio', { name: '明るい' }).click();
    await page.getByRole('button', { name: '閉じる' }).click();
    assert.equal(await theme(), 'day');
    assert.equal(await color(), 'rgb(255, 255, 255)');
  });

  scenario('地図: 押した場所や施設を行き先にできる', async (open) => {
    const { page } = await open({ gps: umihotaru.at(0, { speed: 0 }) });
    await page.locator('.me').waitFor({ state: 'attached' });
    await page.waitForTimeout(1500);
    const box = await page.locator('.map-host').boundingBox();
    await page.touchscreen.tap(box.x + 60, box.y + 120);
    await page.locator('.preview-name strong').waitFor();
    await planned(page, '56分');
    assert.equal(await page.locator('.pin').count(), 1);
    await page.reload();
    await planned(page, '56分'); // アプリが終了しても行き先が残る
  });

  scenario('地図: 種類を替えると、Googleに切り替わって戻せる', async (open) => {
    const { page } = await open({ settings: { ...OSM, googleKey: 'fake-google-key' }, gps: umihotaru.at(0, { speed: 0 }), storage: trip(null) });
    const engine = () => page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.settings')).engine);
    const change = async (name) => {
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await Promise.all([page.waitForEvent('load'), page.getByRole('radio', { name }).click()]);
    };
    await page.getByRole('button', { name: '目的地を消す' }).click();
    await change('Googleマップ');
    assert.equal(await engine(), 'google');
    await page.locator('.map-host--google').waitFor();
    assert.equal(await page.locator('.map-credit').count(), 0);
    await change('信号の案内つき');
    assert.equal(await engine(), 'osm');
    await page.locator('.map-credit').waitFor();
  });
}
