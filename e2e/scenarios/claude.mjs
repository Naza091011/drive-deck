import { ROUTES } from '../fakes.mjs';

/** Claude への相談 */
export default function ({ assert, dismissGoogleDialog, eventually, scenario, shot, GOOGLE, OSM, driveAdvisor }) {
  const googleCalls = (page) => page.evaluate(() => window.__googleCalls);
  const askFirstSuggestion = async (page) => {
    await page.getByRole('button', { name: 'Claudeに聞く' }).click();
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
  };
  const NAV = 'a.nav-button';

  scenario('Claude: 聞くと候補が出て、1回押すだけでナビ', async (open) => {
    const { page, claude } = await open({ settings: GOOGLE });
    await dismissGoogleDialog(page);
    await page.getByRole('button', { name: 'Claudeに聞く' }).click();
    await page.waitForTimeout(700);
    await shot(page, '30-claude-open');
    await page.getByRole('button', { name: 'おすすめのドライブ先を教えて' }).click();
    await page.getByText('考えています').first().waitFor();
    await page.locator('.place').nth(2).waitFor();
    await page.getByText('立石公園がちょうど夕暮れに').waitFor();
    await eventually(async () => (await page.getByText('所要時間を計算中…').count()) === 0, '所要時間が出そろう');
    await page.waitForTimeout(1200);
    await shot(page, '31-claude-answer');
    assert.deepEqual(await page.locator('.place-time em').allTextContents(), ['38分', '52分', '1時間18分']);
    assert.equal(await page.locator('.pin').count(), 3);
    const first = new URL(await page.locator(`.place ${NAV}`).first().getAttribute('href'));
    assert.equal(first.searchParams.get('dir_action'), 'navigate');
    assert.equal(first.searchParams.get('destination_place_id'), 'fake-tateishi');

    await page.locator('.place-main').nth(2).click();
    await page.locator('.place--selected', { hasText: 'スカイラウンジ' }).waitFor();
    await page.waitForTimeout(1000);
    await shot(page, '32-claude-select');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.locator('.preview-name strong', { hasText: 'スカイラウンジ' }).waitFor();
    await page.waitForTimeout(1000);
    await shot(page, '33-after-claude');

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
    const { page, claude } = await open({ settings: GOOGLE });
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
      settings: GOOGLE,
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
      settings: GOOGLE,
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
      settings: GOOGLE,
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
    const { page, claude } = await open({ settings: GOOGLE, claude: (body, n) => (n === 1 ? { ...driveAdvisor(body), delay: 4000 } : driveAdvisor(body)) });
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
      settings: GOOGLE,
      claude: (body, n) => (n === 1 ? { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } } : driveAdvisor(body)),
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await askFirstSuggestion(page);
    await page.getByRole('button', { name: '設定を開く' }).waitFor();
    await shot(page, '34-claude-key-error');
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
      const { page, claude } = await open({ settings: GOOGLE, claude: () => reply });
      await askFirstSuggestion(page);
      await page.getByText(text).waitFor();
      assert.equal(claude.requests.length, 1, 'むだに繰り返さない');
      await page.getByRole('button', { name: 'もう一度' }).waitFor();
    });
  }

  scenario('Claude: キーなしならClaudeのアプリを開く', async (open) => {
    const { page, context } = await open({ settings: { ...OSM, anthropicKey: '' } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await context.route('https://claude.ai/**', (r) => r.fulfill({ body: 'claude' }));
    await page.getByRole('button', { name: 'Claudeに聞く' }).click();
    await page.waitForTimeout(400);
    await shot(page, '35-claude-app-mode');
    const popup = context.waitForEvent('page');
    await page.getByRole('link', { name: 'おすすめのドライブ先を教えて' }).click();
    const url = new URL((await popup).url());
    assert.equal(url.origin + url.pathname, 'https://claude.ai/new');
    assert.match(url.searchParams.get('q'), /^おすすめのドライブ先を教えて\n/);
    assert.match(url.searchParams.get('q'), /35\.3192, 139\.5467/);
    assert.match(url.searchParams.get('q'), /dir_action=navigate/);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url.searchParams.get('q'));
  }, { clipboard: true });

  /** 新しい地図では、Claude は OpenStreetMap で場所を探し、その座標を行き先の番号として使う。 */
  scenario('Claude: 新しい地図でも、聞いて1回押すと案内が始まる', async (open) => {
    const { umihotaru } = ROUTES;
    const spot = (name, lat, lng, type) => ({ name, lat: String(lat), lon: String(lng), category: 'tourism', type, importance: 0.3, display_name: `${name}, 神奈川県, 日本` });
    const advisor = (body, n) => {
      const results = body.messages.at(-1).content;
      if (n === 1) {
        return {
          stop_reason: 'tool_use',
          content: ['立石公園', '海ほたる'].map((query, i) => ({ type: 'tool_use', id: `s${i}`, name: 'search_places', input: { query } })),
        };
      }
      if (n === 2) {
        const ids = results.map((r) => JSON.parse(r.content)[0].place_id);
        return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'd', name: 'show_destinations', input: { destinations: ids.map((place_id, i) => ({ place_id, reason: `理由${i + 1}` })) } }] };
      }
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: '夕日なら立石公園です。' }] };
    };
    const { page, claude, map, hosts } = await open({
      claude: advisor,
      gps: umihotaru.at(0, { speed: 0 }),
      map: { places: { 立石公園: [spot('立石公園', 35.2247, 139.6197, 'viewpoint')], 海ほたる: [spot('海ほたるPA', umihotaru.lat, umihotaru.lng, 'attraction')] } },
    });
    await askFirstSuggestion(page);
    await page.getByText('夕日なら立石公園です。').waitFor();
    assert.equal(await page.locator('.place').count(), 2);
    await eventually(async () => (await page.getByText('所要時間を計算中…').count()) === 0, '所要時間が出そろう');
    await page.waitForTimeout(800);
    await shot(page, '36-claude-osm');
    assert.match(claude.requests[0].body.system[0]?.text ?? claude.requests[0].body.system, /渋滞を含まない/);
    const times = [...map.searches, ...map.routes].length;
    assert.ok(times >= 4, '場所とルートを調べた');
    for (const [a, b] of map.routes.slice(1).map((r, i) => [map.routes[i], r])) assert.ok(b.at - a.at >= 1000, '1秒に1回までの約束を守る');
    await page.getByRole('button', { name: '海ほたるPAへナビ開始' }).click();
    await page.locator('.cue-phrase', { hasText: '次の信号を左' }).waitFor();
    assert.equal(await page.locator('.claude').count(), 0, '地図を大きくする');
    assert.deepEqual([...hosts].filter((h) => /google|gstatic/.test(h)), []);
  });
}
