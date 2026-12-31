import { ROUTES } from '../fakes.mjs';

/** 「迂回」: この先の道を避けて、別の道に変える */
export default function ({ assert, eventually, scenario, shot, LANDSCAPE, SMALL, PORTRAIT, OSM }) {
  const { hoshigaoka: road, detour } = ROUTES;
  /** 迂回の道を記録したときに、車がいた所 */
  const HERE = 2_000;
  const PLACE = { name: road.name, category: '駅', lat: road.lat, lng: road.lng };
  const none = { status: 400, body: { code: 'NoRoute', message: 'Impossible route between points' } };
  const usual = (body) => (body.exclude_locations ? detour.answer : road.answer);
  /** 20分長い返事と、最初の信号でUターンする返事 */
  const longer = { ...detour.answer, duration: detour.answer.duration + 20 * 60 };
  const back = structuredClone(detour.answer);
  back.legs[0].steps[1].maneuver.modifier = 'uturn';

  const phrase = (page) => page.locator('.cue-phrase').innerText();
  const says = (page, text, ms) => eventually(async () => (await phrase(page)) === text, `「${text}」と案内する`, ms);
  const button = (page) => page.getByRole('button', { name: '迂回' });
  const toast = (page, text) => page.locator('.toast', { hasText: text });

  /** 渋滞に入った所まで走った状態で開く。 */
  async function stuck(open, { answer = usual, ...options } = {}) {
    const session = await open({
      gps: road.at(0, { speed: 0 }),
      storage: { 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], selected: PLACE, drivingSince: Date.now() } } },
      map: { answer },
      ...options,
    });
    await session.page.locator('.cue').waitFor();
    await session.ride(road, HERE - 100, HERE, { every: 25, speed: 3 });
    await says(session.page, '43個目の信号を左');
    return session;
  }

  scenario('迂回: 1回押すと別の道に変わり、元に戻せる', async (open) => {
    const { page, map, ride } = await stuck(open);
    await page.waitForTimeout(800);
    await shot(page, '20-stuck');
    await button(page).click();
    await toast(page, '別の道に変えました\n渋滞なしなら+2分').waitFor();
    await says(page, '次の信号を左');
    await page.waitForTimeout(1200);
    await shot(page, '21-detour');

    const asked = map.routes.at(-1);
    const [from, through, to] = asked.locations;
    const here = road.at(HERE);
    assert.ok(Math.hypot(from.lat - here.lat, from.lon - here.lng) < 1e-5, 'いまいる所から計算する');
    assert.ok(Math.abs(from.heading - here.heading) <= 1, '走っている向きを伝える');
    assert.equal(through.type, 'through');
    assert.deepEqual([to.lat, to.lon], [road.lat, road.lng]);
    assert.ok(asked.exclude_locations.length > 20 && asked.exclude_locations.length <= 25, `避ける所 ${asked.exclude_locations.length}`);
    assert.equal(map.routes.length, 2, '1回で見つかれば、1回しか頼まない');

    await page.getByRole('button', { name: '元に戻す' }).click();
    await says(page, '43個目の信号を左');
    assert.equal(await page.locator('.toast').count(), 0);
    assert.equal(map.routes.length, 2, '戻すときは、何も頼まない');

    // もう一度変えて、その道を走る。iPhone がこのアプリを終了させても、続きから案内する
    await button(page).click();
    await toast(page, '別の道に変えました').waitFor();
    await ride(detour, 0, 1_000, { every: 50 });
    const now = await phrase(page);
    assert.notEqual(now, '次の信号を左');
    await page.reload();
    await says(page, now);
    assert.equal(map.routes.length, 3);
  });

  scenario('迂回: 曲がらずに進んだら、前の道の案内に戻る', async (open) => {
    const { page, map, ride } = await stuck(open);
    await button(page).click();
    await says(page, '次の信号を左');
    await ride(road, HERE + 25, HERE + 300, { every: 25, speed: 5 });
    await toast(page, '曲がらずに進んだので').waitFor();
    await shot(page, '25-detour-stayed');
    assert.match(await phrase(page), /^4[012]個目の信号を左$/);
    assert.equal(map.routes.length, 2, '前の道を覚えているので、頼み直さない');
    // もう一度押せる
    await button(page).click();
    await eventually(() => map.routes.length === 3, 'もう一度、別の道を頼む');
  });

  scenario('迂回: 続けて押すと、前に避けた所も避ける。道を外れたときも同じ', async (open) => {
    const { page, map, move, ride } = await stuck(open, { answer: (body, n) => (n === 4 ? none : usual(body)) });
    await button(page).click();
    await says(page, '次の信号を左');
    await button(page).click();
    await eventually(() => map.routes.length === 3, '続けて頼む');
    const [first, second] = [map.routes[1], map.routes[2]].map((r) => r.exclude_locations);
    assert.deepEqual(second.slice(0, first.length), first);
    assert.ok(second.length > first.length && second.length <= 50, `避ける所 ${first.length} → ${second.length}`);
    await toast(page, '別の道に変えました').waitFor();

    await ride(detour, 0, 1_500, { every: 50 });
    for (let i = 0; i < 5; i++) await move(detour.at(1_500 + i, { left: 170, speed: 8 }));
    await eventually(() => map.routes.length === 5, '引き直す。避けると着けないなら、避けずに頼み直す', 8_000);
    assert.deepEqual(map.routes[3].exclude_locations, second);
    assert.equal(map.routes[4].exclude_locations, undefined);
    assert.ok(map.routes[4].at - map.routes[3].at >= 1000, '1秒に1回までの約束を守る');
  });

  scenario('迂回: 駐車場にいて、まだ道に出ていなくても使える', async (open) => {
    const parked = road.at(HERE, { left: 70, speed: 0 });
    const { page, map, ride } = await open({
      gps: parked,
      storage: { 'drive-deck.trip': { at: Date.now(), engine: 'osm', trip: { candidates: [], selected: PLACE, drivingSince: Date.now() } } },
      map: { answer: usual },
    });
    const wait = '赤い線の道に出てください';
    await page.getByText(wait).waitFor();
    await button(page).click();
    await toast(page, '別の道に変えました').waitFor();
    const [from] = map.routes.at(-1).locations;
    assert.ok(Math.hypot(from.lat - parked.lat, from.lon - parked.lng) < 1e-5, 'いまいる所から計算する');
    await page.getByText(wait).waitFor();
    await page.getByRole('button', { name: '元に戻す' }).click();
    await page.getByText(wait).waitFor();
    await button(page).click();
    await toast(page, '別の道に変えました').waitFor();
    await ride(detour, 0, 60, { every: 10, speed: 5 });
    await says(page, '次の信号を左');
    assert.equal(map.routes.length, 3);
  });

  scenario('迂回: 別の道がないとき・つながらないとき', async (open) => {
    let reply = none;
    const { page, map } = await stuck(open, { answer: (body) => (body.exclude_locations ? reply : road.answer) });
    await button(page).click();
    await page.locator('.detour[aria-busy="true"]').waitFor();
    assert.equal(await button(page).isDisabled(), true, '計算している間は、二重に押せない');
    await shot(page, '23-detour-busy');
    await toast(page, 'この先に、別の道は見つかりませんでした').waitFor();
    assert.equal(map.routes.length, 4, '条件を変えて3回まで試す');
    const tried = map.routes.slice(1).map((r) => r.exclude_locations.length);
    assert.ok(tried[0] > tried[1] && tried[1] > tried[2], `避ける所を減らしていく（${tried}）`);
    assert.equal(await phrase(page), '43個目の信号を左');

    reply = null;
    await button(page).click();
    await toast(page, 'つながりにくいため、別の道を計算できませんでした').waitFor();
    assert.equal(map.routes.length, 5, 'つながらないときは、続けて頼まない');
    assert.equal(await button(page).isEnabled(), true);
  });

  scenario('迂回: 15分以上の遠回りなら、変える前に確かめる', async (open) => {
    const { page, map } = await stuck(open, { answer: (body) => (body.exclude_locations ? longer : road.answer) });
    await button(page).click();
    await toast(page, '別の道は遠回りです\n渋滞なしなら+22分').waitFor();
    assert.equal(map.routes.length, 4, '短い道がないか、3回まで探す');
    await shot(page, '24-detour-long');
    assert.equal(await phrase(page), '43個目の信号を左', '押すまでは変えない');
    await page.getByRole('button', { name: '変える', exact: true }).click();
    await says(page, '次の信号を左');
    await page.getByRole('button', { name: '元に戻す' }).click();
    await says(page, '43個目の信号を左');
  });

  scenario('迂回: Uターンのない道を優先し、それしかなければ、変える前に確かめる', async (open) => {
    let only = false;
    const { page, map } = await stuck(open, { answer: (body, n) => (body.exclude_locations && (only || n === 2) ? back : usual(body)) });
    await button(page).click();
    await toast(page, '別の道に変えました').waitFor();
    assert.equal(map.routes.length, 3, 'Uターンする道なら、もう1つ探す');
    await says(page, '次の信号を左');
    await page.getByRole('button', { name: '元に戻す' }).click();
    await says(page, '43個目の信号を左');

    only = true;
    await button(page).click();
    await toast(page, 'Uターンがある道です\n渋滞なしなら+2分').waitFor();
    assert.equal(map.routes.length, 6);
    assert.equal(await phrase(page), '43個目の信号を左', '押すまでは変えない');
    await page.getByRole('button', { name: '変える', exact: true }).click();
    await says(page, '次の信号でUターン');
  });

  scenario('迂回: 有料を使わずに走っているとき、別の道が有料なら、変える前に確かめる', async (open) => {
    const paid = structuredClone(detour.answer);
    for (const { intersections } of paid.legs[0].steps.slice(2)) for (const place of intersections) place.classes = ['toll'];
    const { page, map } = await stuck(open, { settings: { ...OSM, tolls: false }, answer: (body) => (body.exclude_locations ? paid : road.answer) });
    assert.equal(map.routes.length, 1);
    await button(page).click();
    await toast(page, '別の道は有料です\n渋滞なしなら+2分').waitFor();
    assert.equal(map.routes.length, 4, '有料でない道がないか、3回まで探す');
    assert.equal(await phrase(page), '43個目の信号を左', '押すまでは変えない');
    await page.getByRole('button', { name: '変える', exact: true }).click();
    await says(page, '次の信号を左');
  });

  const SMALL_WIDE = { viewport: { width: 667, height: 375 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } };
  for (const [name, screen] of Object.entries({ 縦: PORTRAIT, 横: LANDSCAPE, 小さいiPhoneの縦: SMALL, 小さいiPhoneの横: SMALL_WIDE })) {
    scenario(`迂回: ${name}で、ボタンもお知らせも切れない`, async (open) => {
      let reply = longer;
      const { page } = await stuck(open, { screen, answer: (body) => (body.exclude_locations ? reply : road.answer) });
      /** お知らせの文字が2行に収まり、切れていない */
      const fits = async (text) => {
        await toast(page, text).waitFor();
        const [lines, cut] = await page.locator('.toast').evaluate((box) => {
          const words = box.querySelector('span');
          const over = [...box.children].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
          return [Math.round(words.clientHeight / parseFloat(getComputedStyle(words).lineHeight)), over.map((e) => e.textContent)];
        });
        assert.equal(lines, 2, `「${text}」が2行に収まる`);
        assert.deepEqual(cut, []);
      };
      await button(page).click();
      await fits('別の道は遠回りです');
      reply = back;
      await button(page).click();
      await fits('Uターンがある道です');
      reply = detour.answer;
      await button(page).click();
      await fits('別の道に変えました');
      await page.waitForTimeout(900);
      await shot(page, `22-detour-${name}`);

      const rect = (s) => page.locator(s).evaluate((e) => e.getBoundingClientRect().toJSON());
      const [own, card, eta, note, car, nav] = await Promise.all(['.detour', '.map-card', '.eta', '.toast', '.me', '.nav'].map(rect));
      const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      assert.ok(own.top >= card.top + 8 && own.bottom <= card.bottom && own.right <= card.right, `地図の中に収まる（${own.top} / ${card.top}）`);
      assert.ok(own.width >= 48 && own.height >= 48, '押しやすい大きさ');
      assert.ok([eta, note, nav].every((other) => apart(own, other)), '案内・到着予想・お知らせに重ならない');
      assert.ok(apart(car, note), `お知らせが、いまいる所を隠さない（${car.bottom} / ${note.top}）`);
    });
  }
}
