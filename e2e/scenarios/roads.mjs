import { ROADS } from '../fakes.mjs';

/** 出発する前に、2〜3本の道から選ぶ。地図で押した所も通る。 */
export default function ({ assert, eventually, scenario, shot, LANDSCAPE, SMALL, PORTRAIT, OSM }) {
  const roads = ROADS.hoshigaoka;
  const [taiko, highway, sakura] = roads;
  const via = ROADS.hoshigaokaVia;
  /** 出来町通の上の点。3本の道は、どれもここを通らない。 */
  const DEKIMACHI = { lat: 35.18192, lng: 136.93711 };
  const STATION = { name: taiko.name, category: '駅', lat: taiko.lat, lng: taiko.lng };
  const AIRPORT = { name: '羽田空港', category: '空港', lat: ROADS.haneda[0].lat, lng: ROADS.haneda[0].lng };
  const trip = (selected, extra = {}) => ({ 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], selected, drivingSince: null } }, ...extra });
  const all = (list) => list.map((road) => road.answer);
  const none = { status: 400, body: { code: 'NoRoute', message: 'Impossible route between points' } };

  const nagoya = (body) => (body.alternates ? all(roads) : body.locations.length > 2 ? via.answer : taiko.answer);
  const tokyo = (body) => (body.costing_options.auto.use_tolls === 0 ? ROADS.hanedaFree.answer : all(ROADS.haneda));

  const cards = (page) => page.getByRole('radio').filter({ has: page.locator('strong') });
  const chosen = (page) => page.locator('.road[aria-checked=true]').innerText().then((text) => text.replace(/\s+/g, ' '));
  const isChosen = (page, start) => eventually(async () => (await chosen(page)).startsWith(start), `「${start}」が選ばれている`);
  const tag = (page, text) => page.locator('.road-time b', { hasText: text });
  const auto = (body) => body.costing_options.auto;

  /** 3本の道が、札にも地図にも出るまで待つ。 */
  async function shown(open, { answer = nagoya, place = STATION, from = taiko, ...options } = {}) {
    const session = await open({ gps: from.at(0, { speed: 0 }), storage: trip(place), map: { answer }, ...options });
    await session.page.locator('.road').nth(2).waitFor();
    await session.page.locator('.road-time b').nth(1).waitFor();
    await session.page.waitForTimeout(1200); // 地図が道の全体を映し終わるまで
    return session;
  }

  /** 地図の上の場所が、画面のどこにあるか。現在地と行き先の印から求める。 */
  async function screenOf(page, from = taiko, to = STATION) {
    const start = from.at(0);
    const mark = (selector) => page.locator(selector).evaluate((e) => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y }));
    const [a, b] = [await mark('.me'), await mark('.pin')];
    const north = (deg) => (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (deg * Math.PI) / 360));
    const scale = (b.x - a.x) / (to.lng - start.lng);
    return ({ lat, lng }) => ({ x: a.x + (lng - start.lng) * scale, y: a.y - (north(lat) - north(start.lat)) * scale });
  }
  /** 続けて押すと、二度押し（拡大）になってしまうので、少し待ってから押す。 */
  async function tapMap(page, spot) {
    const { x, y } = (await screenOf(page))(spot);
    await page.waitForTimeout(600);
    await page.touchscreen.tap(x, y);
  }
  /** `road` の線を押す。ほかの道からいちばん離れていて、札や印に隠れていない所を選ぶ。 */
  async function tapLine(page, road) {
    const screen = await screenOf(page);
    const along = (r) => Array.from({ length: Math.floor(r.length / 50) }, (_, i) => screen(r.at(i * 50)));
    const others = roads.filter((r) => r !== road).flatMap(along);
    const spots = along(road)
      .map((spot) => ({ ...spot, away: Math.min(...others.map((o) => Math.hypot(o.x - spot.x, o.y - spot.y))) }))
      .sort((a, b) => b.away - a.away);
    const free = await page.evaluate((list) => list.findIndex(({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'CANVAS'), spots);
    assert.ok(spots[free]?.away > 5, `線だけを押せる所がある（${spots[free]?.away}px）`);
    await page.waitForTimeout(600);
    await page.touchscreen.tap(spots[free].x, spots[free].y);
  }

  scenario('道選び: 札でも地図でも選べて、その道を案内する', async (open) => {
    const { page, map, ride, move } = await shown(open);
    assert.equal(await cards(page).count(), 3);
    assert.equal(await chosen(page), '24分 10.1 km 太閤通(68号)');
    assert.match(await cards(page).nth(1).innerText(), /23分\s+14\.2 km\s+有料\s+名古屋高速/);
    assert.match(await cards(page).nth(2).innerText(), /26分\s+10\.8 km\s+桜通\(68号\)/);
    assert.equal(map.routes.length, 1, '1回の問い合わせで、全部の道がわかる');
    assert.equal(map.routes[0].alternates, 2);
    assert.equal(auto(map.routes[0]).use_highways, undefined);
    await shot(page, '30-roads');

    // 札で選ぶ
    await cards(page).nth(1).click();
    await isChosen(page, '23分');
    assert.equal(await page.locator('.road-time--chosen b').innerText(), '23分');
    // 地図の時間の札で選ぶ
    await tag(page, '26分').click();
    await isChosen(page, '26分');
    // 地図の線で選ぶ
    await tapLine(page, highway);
    await isChosen(page, '23分');
    await tapLine(page, sakura);
    await isChosen(page, '26分');
    assert.equal(await page.locator('.point-sheet').count(), 0);
    assert.equal(map.routes.length, 1, '選び直しても、問い合わせない');

    // 選んだ道を案内する
    await page.getByRole('button', { name: '星ヶ丘駅へナビ開始' }).click();
    await page.locator('.eta-time', { hasText: '26分' }).waitFor();
    assert.equal(await page.locator('.road-time').count(), 0);
    await ride(sakura, 0, 1_500);
    await page.locator('.eta-time', { hasText: '21分' }).waitFor(); // 桜通の残り
    assert.equal(map.routes.length, 1);

    // 道を外れたら、選んだ道へ戻るように引き直す
    for (const left of [70, 90, 110, 130]) await move(sakura.at(1_600, { left, speed: 8, time: Date.now() + left * 100 }));
    await eventually(() => map.routes.length > 1, '引き直す');
    const [, ...marks] = map.routes[1].locations;
    const mark = marks[0];
    assert.ok(marks.length > 1 && mark.type === 'through' && mark.heading !== undefined, '選んだ道の目印を通る');
  });

  scenario('道選び: 選んだ道は、アプリを開き直しても変わらない', async (open) => {
    const { page, map } = await shown(open);
    await cards(page).nth(2).click();
    await isChosen(page, '26分');
    await page.reload();
    await isChosen(page, '26分');
    assert.equal(map.routes.length, 2);
  });

  scenario('道選び: どれも有料なら、有料を使わない道も並ぶ', async (open) => {
    const { page, map, ride, move } = await open({ gps: ROADS.haneda[0].at(0, { speed: 0 }), storage: trip(AIRPORT), map: { answer: tokyo } });
    await page.locator('.road--waiting').waitFor(); // 探している間も、場所を空けておく
    await cards(page).nth(2).waitFor();
    assert.deepEqual(await cards(page).locator('strong').allInnerTexts(), ['43分', '44分', '1時間']);
    assert.deepEqual(await cards(page).locator('i').allInnerTexts(), ['有料', '有料']);
    assert.equal(await chosen(page), '43分 24.6 km 有料 首都高速中央環状線');
    assert.equal(map.routes.length, 2);
    assert.equal(auto(map.routes[0]).use_tolls, undefined);
    assert.equal(auto(map.routes[1]).use_tolls, 0);
    assert.equal(auto(map.routes[1]).use_highways, undefined, '無料の高速やバイパスは避けない');

    await cards(page).nth(2).click();
    await isChosen(page, '1時間');
    await page.waitForTimeout(1500);
    await shot(page, '31-roads-free');
    await page.reload();
    await isChosen(page, '1時間');

    // 走り出して道を外れても、有料の道には入らない
    await page.getByRole('button', { name: '羽田空港へナビ開始' }).click();
    await ride(ROADS.hanedaFree, 0, 600);
    const before = map.routes.length;
    for (const left of [70, 90, 110, 130]) await move(ROADS.hanedaFree.at(700, { left, speed: 8, time: Date.now() + left * 100 }));
    await eventually(() => map.routes.length > before, '引き直す');
    assert.equal(auto(map.routes.at(-1)).use_tolls, 0);
  });

  scenario('道選び: 有料道路をオフにすると、有料の道とフェリーだけを避ける', async (open) => {
    const { page, map } = await shown(open, { answer: tokyo, place: AIRPORT, from: ROADS.haneda[0] });
    await page.getByRole('switch', { name: '有料道路' }).click();
    await eventually(async () => (await cards(page).count()) === 1, '無料の道だけになる');
    const { use_tolls, use_ferry, use_highways } = auto(map.routes.at(-1));
    assert.deepEqual({ use_tolls, use_ferry, use_highways }, { use_tolls: 0, use_ferry: 0, use_highways: undefined });
    assert.equal(await page.locator('.road i').count(), 0);
    await page.getByRole('switch', { name: '有料道路' }).click();
    await eventually(async () => (await cards(page).count()) === 3, '有料の道が戻る');
    assert.match(await chosen(page), /^43分/);

    // 有料の道が先頭で返ってきても、有料でない道を先に勧める
    map.answer = () => [ROADS.haneda[0].answer, ROADS.hanedaFree.answer];
    const before = map.routes.length;
    await page.getByRole('switch', { name: '有料道路' }).click();
    await isChosen(page, '1時間');
    assert.deepEqual(await cards(page).locator('strong').allInnerTexts(), ['1時間', '43分']);
    assert.equal(map.routes.length, before + 1);
  });

  scenario('道選び: 有料道路がオフなら、遠回りでも、有料を使わない道を先に勧める', async (open) => {
    // 湾を渡る橋のように、なるべく避けるように頼むだけでは、有料の道が返ってくる所
    const bay = (body) => (auto(body).exclude_tolls ? ROADS.hanedaFree.answer : body.alternates ? all(ROADS.haneda) : ROADS.haneda[0].answer);
    const { page, map, ride, move } = await shown(open, { answer: bay, place: AIRPORT, from: ROADS.haneda[0] });
    const times = () => cards(page).locator('strong').allInnerTexts();
    const wishes = () => map.routes.map((body) => [auto(body).use_tolls, auto(body).exclude_tolls]);
    await cards(page).nth(2).waitFor();
    assert.deepEqual(await times(), ['43分', '44分', '1時間'], 'オンなら、最後に並べる');
    assert.match(await chosen(page), /^43分/);
    const search = [[undefined, undefined], [0, undefined], [0, true]];
    assert.deepEqual(wishes(), search);
    await cards(page).nth(2).click();
    await isChosen(page, '1時間');
    await page.reload();
    await isChosen(page, '1時間'); // 開き直しても、有料の道に戻らない
    assert.deepEqual(wishes(), [...search, ...search]);

    await page.getByRole('switch', { name: '有料道路' }).click();
    await eventually(async () => (await times())[0] === '1時間', '有料でない道が先頭になる');
    assert.match(await chosen(page), /^1時間/);
    assert.deepEqual(await times(), ['1時間', '43分', '44分']);
    assert.deepEqual(wishes().slice(6), [[0, undefined], [0, true]]);

    // 走り出して道を外れたとき、有料の道のほうがずっと早くても、変えない
    await page.getByRole('button', { name: '羽田空港へナビ開始' }).click();
    await ride(ROADS.hanedaFree, 0, 600);
    const later = { ...ROADS.hanedaFree.answer, duration: ROADS.hanedaFree.answer.duration + 600 };
    map.answer = (body) => (body.locations.length > 2 ? later : ROADS.haneda[0].answer);
    for (const left of [70, 90, 110, 130]) await move(ROADS.hanedaFree.at(700, { left, speed: 8, time: Date.now() + left * 100 }));
    await eventually(() => map.routes.length === 10, '選んだ道と、好きなように行く道を比べる');
    assert.deepEqual(map.routes.slice(8).map(({ locations }) => locations.length > 2), [true, false], '先に、選んだ道の目印を通る道を頼む');
    await eventually(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.route')).durationMs)) === later.duration * 1000, '選んだ道へ戻る');
  });

  scenario('道選び: 地図で押した道を通り、やめることもできる', async (open) => {
    const { page, map } = await shown(open);
    await tapMap(page, DEKIMACHI);
    const sheet = page.locator('.point-sheet');
    await sheet.waitFor();
    assert.match(await sheet.locator('strong').innerText(), /この道|出来町通/); // 小さく映しているときは、名前が地図に入っていない
    await page.waitForTimeout(400);
    await shot(page, '32-point');
    await sheet.getByRole('button', { name: 'ここを通る' }).click();
    await isChosen(page, '29分');
    assert.equal(await sheet.count(), 0);
    assert.deepEqual(await cards(page).locator('strong').allInnerTexts(), ['29分', '24分', '23分']);
    assert.match(await chosen(page), /出来町通経由$/);
    const [from, through, to] = map.routes.at(-1).locations;
    assert.deepEqual([from.lat, to.lat], [taiko.at(0).lat, STATION.lat]);
    assert.ok(Math.hypot(through.lat - DEKIMACHI.lat, through.lon - DEKIMACHI.lng) < 0.002, '押した所に近い');
    assert.equal(through.type, 'through');
    assert.ok(through.radius >= 40 && through.radius <= 200 && through.rank_candidates === false);
    assert.ok(through.search_filter.min_road_class === through.search_filter.max_road_class);
    await page.waitForTimeout(1500);
    await shot(page, '33-through');

    // 開き直しても残っている
    await page.reload();
    await isChosen(page, '29分');
    await page.locator('.stop b').waitFor();
    await page.waitForTimeout(1500);

    // 白い丸を押して、やめる
    const count = map.routes.length;
    await page.locator('.stop b').click();
    assert.match(await sheet.locator('strong').innerText(), /出来町通/, '通る道が決まると、名前がわかる');
    await page.getByRole('button', { name: 'ここは通らない' }).click();
    await isChosen(page, '24分');
    assert.deepEqual(await cards(page).locator('strong').allInnerTexts(), ['24分', '23分', '26分']);
    assert.equal(await page.locator('.stop').count(), 0);
    assert.equal(map.routes.length, count, '計算したばかりの道は、覚えている');
  });

  scenario('道選び: 押した所を行き先に変える・閉じる・通れない', async (open) => {
    const { page } = await shown(open, { answer: (body) => (body.locations.length > 2 ? none : nagoya(body)) });
    const sheet = page.locator('.point-sheet');
    await tapMap(page, DEKIMACHI);
    await sheet.getByRole('button', { name: '閉じる' }).click();
    assert.equal(await sheet.count(), 0);
    assert.equal(await page.locator('.tapped').count(), 0);
    assert.equal(await page.locator('.preview-name').innerText(), '星ヶ丘駅');

    await tapMap(page, DEKIMACHI);
    await sheet.getByRole('button', { name: 'ここを通る' }).click();
    await page.locator('.toast', { hasText: 'そこを通る道は見つかりませんでした' }).waitFor();
    await isChosen(page, '24分');
    assert.equal(await cards(page).count(), 3);

    await tapMap(page, DEKIMACHI);
    await sheet.getByRole('button', { name: 'ここへ行く' }).click();
    await eventually(async () => (await page.locator('.preview-name').innerText()) !== '星ヶ丘駅', '行き先が変わる');
    assert.equal(await sheet.count(), 0);
  });

  scenario('道選び: 計算し直している間に選んでも、選んだ道のまま', async (open) => {
    let release;
    const { page, map, move } = await shown(open, { answer: (body, n) => (n === 2 ? new Promise((resolve) => (release = () => resolve(nagoya(body)))) : nagoya(body)) });
    // 5分たって200m以上動くと、計算し直す
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 6 * 60_000;
    });
    await move(taiko.at(300, { time: Date.now() + 6 * 60_000 }));
    await eventually(() => map.routes.length === 2, '計算し直す');
    await cards(page).nth(2).click();
    await isChosen(page, '26分');
    release();
    await eventually(() => page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.trip')).trip.selected.chosen?.via?.length > 0), '選んだ道を覚える');
    await page.waitForTimeout(500);
    assert.match(await chosen(page), /^26分/);
    assert.equal(map.routes.length, 2, '答えは使い回す');
  });

  scenario('道選び: つながらない所でも、黙って違う道のままにしない', async (open) => {
    const { page, map, move } = await shown(open);
    /** 時計を進めて、計算した道を古くする */
    const later = (minutes) =>
      page.evaluate((ms) => {
        const now = Date.now;
        Date.now = () => now() + ms;
      }, minutes * 60_000);
    await tapMap(page, DEKIMACHI);
    await page.getByRole('button', { name: 'ここを通る' }).click();
    await isChosen(page, '29分');
    await page.waitForTimeout(1200);

    // 通る所を消すと、つながらなくても、ほかの道に戻る
    map.answer = () => null;
    await later(6);
    await page.locator('.stop b').click();
    await page.getByRole('button', { name: 'ここは通らない' }).click();
    await isChosen(page, '24分');
    await eventually(async () => (await page.locator('.point-sheet').count()) === 0, '押した所の画面が閉じる');
    assert.equal(await page.locator('.stop').count(), 0);
    assert.deepEqual(await cards(page).locator('strong').allInnerTexts(), ['24分', '23分']);

    // 有料道路を切り替えたのに計算できなければ、そう伝えて、つながったら計算し直す
    await cards(page).nth(1).click();
    await isChosen(page, '23分');
    await page.getByRole('switch', { name: '有料道路' }).click();
    await page.locator('.toast', { hasText: '道を計算し直せませんでした' }).waitFor();
    assert.equal(await chosen(page), '23分 14.2 km 有料 名古屋高速都心環状線');
    map.answer = () => [taiko.answer, sakura.answer];
    await later(2);
    await move(taiko.at(0, { speed: 0, time: Date.now() + 8 * 60_000 }));
    await isChosen(page, '24分');
    assert.equal(auto(map.routes.at(-1)).use_tolls, 0);
    assert.deepEqual(await cards(page).locator('strong').allInnerTexts(), ['24分', '26分']);
  });

  scenario('道選び: 有料を使わない道を選んでも、自分で高速に乗ったら、降りさせない', async (open) => {
    const { page, map, ride, move } = await open({ gps: ROADS.haneda[0].at(0, { speed: 0 }), storage: trip(AIRPORT), map: { answer: tokyo } });
    await cards(page).nth(2).click();
    await isChosen(page, '1時間');
    await page.getByRole('button', { name: '羽田空港へナビ開始' }).click();
    await ride(ROADS.hanedaFree, 0, 600);

    // 高速の上から計算すると、有料の区間から始まる
    const leave = structuredClone(ROADS.hanedaFree.answer);
    leave.legs[0].steps[0].intersections[0].classes = ['toll', 'motorway'];
    map.answer = (body) => (auto(body).use_tolls === 0 ? leave : ROADS.haneda[1].answer);
    const stray = async (speed) => {
      const before = map.routes.length;
      for (const left of [70, 90, 110, 130]) await move(ROADS.hanedaFree.at(700, { left, speed, time: Date.now() + left * 100 }));
      await eventually(() => map.routes.length > before, '引き直す');
      await page.waitForTimeout(1500);
      return map.routes.slice(before).map((body) => auto(body).use_tolls);
    };
    assert.deepEqual(await stray(8), [0], '高架の下をゆっくり走っているだけなら、有料は使わないまま');
    await page.waitForTimeout(3000); // 続けて頼まないように、4秒空けている
    const asked = await stray(23);
    assert.equal(asked[0], 0);
    assert.equal(asked.at(-1), undefined, '高速の先の道を案内する');
  });

  scenario('道選び: 選んだ所へ戻ると遠回りなら、あきらめて知らせる', async (open) => {
    let far = false;
    const longWay = { ...via.answer, duration: via.answer.duration + 1_500 };
    const answer = (body) => (body.locations.length > 2 && far ? longWay : nagoya(body));
    const { page, map, ride, move } = await shown(open, { answer });
    await tapMap(page, DEKIMACHI);
    await page.getByRole('button', { name: 'ここを通る' }).click();
    await isChosen(page, '29分');
    await page.getByRole('button', { name: '星ヶ丘駅へナビ開始' }).click();
    await ride(via, 0, 900);
    await page.locator('.stop b').waitFor(); // 走っている間も、通る所を地図に出しておく

    const stray = async (m) => {
      const before = map.routes.length;
      for (const left of [70, 90, 110, 130]) await move(via.at(m, { left, speed: 8, time: Date.now() + left * 100 }));
      await eventually(() => map.routes.length > before, '引き直す');
    };
    await stray(1_000);
    assert.equal(map.routes.at(-1).locations.length, 3, '選んだ所を通る道を頼む');
    await page.locator('.cue-phrase').waitFor();
    assert.equal(await page.locator('.stop').count(), 1);
    assert.equal(await page.locator('.toast', { hasText: '通らない道' }).count(), 0);

    far = true;
    await page.waitForTimeout(4_200); // 続けて頼まないように、4秒空けている
    await stray(1_100);
    await page.locator('.toast', { hasText: /「出来町通.*」は\s*通らない道に変えました/ }).waitFor();
    await eventually(async () => (await page.locator('.stop').count()) === 0, '印も消える');
  });

  scenario('道選び: 選んだ道を走っている間も「迂回」できて、その先は選んだ道に戻る', async (open) => {
    const { page, map, ride } = await shown(open);
    await cards(page).nth(2).click();
    await page.getByRole('button', { name: '星ヶ丘駅へナビ開始' }).click();
    await ride(sakura, 0, 600);
    const marks = await page.evaluate(() => JSON.parse(localStorage.getItem('drive-deck.route')).via);
    assert.ok(marks.length > 0);
    await page.getByRole('button', { name: '迂回' }).click();
    await eventually(() => map.routes.length > 1, '別の道を頼む');
    const [, through, ...rest] = map.routes[1].locations;
    assert.equal(through.type, 'through');
    assert.ok(map.routes[1].exclude_locations.length > 0);
    const beyond = rest.slice(0, -1).map(({ lat, lon }) => [lat, lon].map((n) => n.toFixed(5)).join());
    assert.ok(beyond.every((mark) => marks.some(({ lat, lng }) => [lat, lng].map((n) => n.toFixed(5)).join() === mark)), '残すのは、選んだ道の目印だけ');
  });

  scenario('道選び: 地図を押せることを、最初の1回だけ伝える', async (open) => {
    const { page } = await shown(open, { storage: trip(STATION, { 'drive-deck.roadsNoticed': null }) });
    const hint = page.locator('.toast', { hasText: '地図でほかの道を押すと' });
    await hint.waitFor();
    await shot(page, '35-roads-hint');
    await tapMap(page, DEKIMACHI);
    await page.locator('.point-sheet').waitFor();
    assert.equal(await hint.count(), 0, '押した所の画面に重ならない');
    await page.reload();
    await cards(page).nth(2).waitFor();
    await page.waitForTimeout(500);
    assert.equal(await hint.count(), 0);
  });

  scenario('道選び: 向きを変えても、道の全体が見える', async (open) => {
    const { page } = await shown(open, { screen: LANDSCAPE });
    /** 現在地・行き先・時間の札が、地図の中に見えているか */
    const isWhole = () =>
      page.evaluate(() => {
        const card = document.querySelector('.map-card').getBoundingClientRect();
        return ['.me i', '.pin b', '.road-time b'].every((s) =>
          [...document.querySelectorAll(s)].every((e) => {
            const own = e.getBoundingClientRect();
            return own.left >= card.left && own.right <= card.right && own.top >= card.top && own.bottom <= card.bottom;
          }),
        );
      });
    assert.ok(await isWhole());
    const turn = async ({ width, height }) => {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(1500);
    };
    await turn(PORTRAIT.viewport);
    assert.ok(await isWhole(), '縦にする');
    await turn(LANDSCAPE.viewport);
    assert.ok(await isWhole(), '横に戻す');

    // 指で動かしたあとは、見ている所を変えない
    const start = await page.locator('.me').evaluate((e) => e.getBoundingClientRect().x);
    await page.mouse.move(200, 300);
    await page.mouse.down();
    await page.mouse.move(80, 300, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1200);
    const before = await page.locator('.me').evaluate((e) => e.getBoundingClientRect().x);
    assert.ok(start - before > 60, `動かした（${start} → ${before}）`);
    await turn(PORTRAIT.viewport);
    await turn(LANDSCAPE.viewport);
    const after = await page.locator('.me').evaluate((e) => e.getBoundingClientRect().x);
    assert.ok(Math.abs(after - before) < 3, `そのまま（${before} → ${after}）`);
  });

  /** 文字が切れたり、箱からはみ出したりしていないか */
  const SMALL_WIDE = { viewport: { width: 667, height: 375 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } };
  const MINI_WIDE = { viewport: { width: 812, height: 375 }, insets: { top: 0, bottom: 21, left: 50, right: 50 } };
  for (const [name, screen] of Object.entries({ 縦: PORTRAIT, 横: LANDSCAPE, 小さいiPhoneの縦: SMALL, 小さいiPhoneの横: SMALL_WIDE, miniの横: MINI_WIDE })) {
    for (const theme of ['day', 'night']) {
      scenario(`道選び: 長い名前と長い時間でも切れない ${name} ${theme}`, async (open) => {
        // 12時間59分・フェリーと有料の両方・長い行き先、という一番きついもの
        const long = (road, add) => {
          const answer = structuredClone(road.answer);
          answer.duration += add * 60;
          answer.distance += 700_000;
          answer.legs[0].steps[1].intersections[0].classes = ['toll', 'ferry'];
          return answer;
        };
        const answer = () => ROADS.haneda.map((road, i) => long(road, 715 + i * 10));
        const { page } = await shown(open, { screen, answer, from: ROADS.haneda[0], place: { ...AIRPORT, name: '東京国際空港（羽田空港）第2ターミナル' }, settings: { ...OSM, theme } });
        const bad = await page.locator('.preview-head > *, .road, .road > *:not(.road-name), .preview-actions > *, .preview-note > *, .player-controls button, .deck-buttons button').evaluateAll((elements) =>
          elements
            .filter((e) => {
              const [own, parent] = [e.getBoundingClientRect(), (e.closest('.road') ?? e.closest('.nav, .deck')).getBoundingClientRect()];
              const outside = own.width > 0 && (own.right > parent.right + 1 || own.left < parent.left - 1 || own.bottom > parent.bottom + 1 || own.top < parent.top - 1);
              return outside || e.scrollWidth > e.clientWidth + 1;
            })
            .map((e) => `${e.className || e.tagName}「${e.textContent}」`),
        );
        await shot(page, `34-long-${name}-${theme}`);
        assert.deepEqual(bad, []);
        const [nav, panel] = await Promise.all(['.nav--preview', '.map-card'].map((s) => page.locator(s).boundingBox()));
        if (screen.viewport.width < screen.viewport.height) assert.ok(panel.height > 220, `地図が狭すぎない（${panel.height}px）`);
        assert.ok(nav.height < 345, `上の画面が高すぎない（${nav.height}px）`);
      });
    }
  }
}
