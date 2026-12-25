import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { preview } from 'vite';
import { createClaudeFake, createSpotifyFake, HERE, installGoogleFakes, PLACES } from './fakes.mjs';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const SHOTS = new URL('./shots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const server = await preview({ root: new URL('..', import.meta.url).pathname, preview: { port: 4199, strictPort: true }, logLevel: 'silent' });
const URL_BASE = 'http://localhost:4199/';
const browser = await chromium.launch();

const SETTINGS = { googleKey: 'fake-google-key', spotifyClientId: 'fake-client', anthropicKey: 'sk-ant-fake', navMethod: 'link' };
const TOKENS = { accessToken: 'good', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, clientId: 'fake-client' };

/** ドライブ先を聞かれたら、検索 → 候補の表示 → ひとこと、の順に答える */
function driveAdvisor(body) {
  const results = body.messages.at(-1).content;
  const answered = Array.isArray(results) ? results.filter((b) => b.type === 'tool_result').length : 0;
  const asked = body.messages.flatMap((m) => (m.role === 'assistant' && Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_use');
  const last = asked.at(-1)?.name;
  if (!answered) {
    return {
      stop_reason: 'tool_use',
      content: [
        { type: 'thinking', signature: 'sig-1' },
        { type: 'tool_use', id: `s1-${body.messages.length}`, name: 'search_places', input: { query: '三浦半島 海が見える公園' } },
        { type: 'tool_use', id: `s2-${body.messages.length}`, name: 'search_places', input: { query: '箱根 絶景 カフェ' } },
      ],
      delay: 400,
    };
  }
  if (last === 'search_places') {
    return {
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: `d-${body.messages.length}`,
          name: 'show_destinations',
          input: {
            destinations: [
              { place_id: 'fake-tateishi', reason: '夕日と富士山が海越しに見える' },
              { place_id: 'fake-shonandaira', reason: '湘南を360度見渡せる、夜景も名所' },
              { place_id: 'fake-daikanyama', reason: '椿ラインを走った先の絶景カフェ' },
            ],
          },
        },
      ],
      delay: 400,
    };
  }
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: '今からなら立石公園がちょうど夕暮れに間に合います。走りを楽しむなら箱根の椿ラインがおすすめです。' }] };
}

/** ホーム画面から開いたときの iPhone 15 と同じ大きさ・余白 */
const PORTRAIT = { viewport: { width: 393, height: 852 }, insets: { top: 59, bottom: 34, left: 0, right: 0 } };
const LANDSCAPE = { viewport: { width: 852, height: 393 }, insets: { top: 0, bottom: 21, left: 59, right: 59 } };
const SMALL = { viewport: { width: 375, height: 667 }, insets: { top: 20, bottom: 0, left: 0, right: 0 } };

async function open({ screen = PORTRAIT, settings = SETTINGS, tokens = TOKENS, claude = driveAdvisor, geolocation = HERE, path = '', storage = {}, spotifyState = {}, realGoogleKeyCheck = false, locationAllowed = true, homeScreen = false, init } = {}) {
  const context = await browser.newContext({
    ...devices['iPhone 15'],
    viewport: screen.viewport,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    geolocation: geolocation ?? undefined,
    permissions: geolocation ? ['geolocation'] : [],
  });
  const spotify = createSpotifyFake(spotifyState);
  const claudeFake = createClaudeFake(claude);
  await spotify.install(context);
  await claudeFake.install(context);
  if (!realGoogleKeyCheck) {
    // 模擬キーのままだと Google がエラー画面を出すため、キーなし（確認用の透かし入り）で本物の地図を読み込む
    await context.route('https://maps.googleapis.com/maps/api/js?*', (route) => {
      const url = new URL(route.request().url());
      url.searchParams.delete('key');
      return route.continue({ url: url.href });
    });
    await context.addInitScript(installGoogleFakes, PLACES);
  }
  if (homeScreen) {
    // iPhone のホーム画面から開いた状態の真似。100vh は画面全体（852）を指すが、見えている範囲は最初だけ短い。
    await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
    await context.route('**/assets/*.css', async (route) => {
      const response = await route.fetch();
      const css = (await response.text()).replace(/\(display-mode:\s*standalone\)/g, 'all').replace(/\b100vh\b/g, '852px');
      return route.fulfill({ response, body: css });
    });
  }
  if (init) await context.addInitScript(init);
  await context.addInitScript(
    ([s, t, extra]) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      if (s) localStorage.setItem('drive-deck.settings', JSON.stringify(s));
      if (t) localStorage.setItem('drive-deck.spotify.tokens', JSON.stringify(t));
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, JSON.stringify(v));
    },
    [settings, tokens, { ...(locationAllowed ? { 'drive-deck.locationAuto': true } : {}), ...storage }],
  );
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: screen.insets });
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Uncaught/i.test(m.text())) problems.push(m.text());
  });
  await page.goto(URL_BASE + path);
  return { context, page, spotify, claude: claudeFake, problems };
}

/** キーなしの確認用モードで Google が出す案内を閉じる */
async function dismissGoogleDialog(page) {
  await page.locator('.map-host .dismissButton').click({ timeout: 8_000 }).catch(() => {});
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });
const eventually = async (check, message, ms = 6_000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      if (await check()) return;
      last = undefined;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw last ?? new Error(message);
};

const only = process.argv[2];
const queue = [];
const scenario = (name, run, { clipboard = false } = {}) => {
  if (!only || name.includes(only)) queue.push({ name, run, clipboard });
};

let failed = 0;
async function runOne({ name, run }) {
  let session;
  const start = Date.now();
  try {
    await run(async (options) => (session = await open(options)));
    if (session) assert.deepEqual(session.problems, [], '画面のエラー');
    console.log(`✓ ${name} (${Date.now() - start}ms)`);
  } catch (error) {
    failed += 1;
    console.log(`✗ ${name}\n   ${error.message?.split('\n').slice(0, 12).join('\n   ')}`);
    if (session) await shot(session.page, `failed-${name.replace(/[\s:/]+/g, '_')}`).catch(() => {});
  } finally {
    await session?.context.close();
  }
}

const { default: define } = await import('./scenarios.mjs');
define({ assert, dismissGoogleDialog, eventually, scenario, shot, SETTINGS, TOKENS, driveAdvisor, LANDSCAPE, SMALL });

// 場面ごとに独立しているので同時に進める。クリップボードだけは全体で1つなので、使う場面は1列に並べる。
const drain = async (list) => {
  for (let next = list.shift(); next; next = list.shift()) await runOne(next);
};
const clipboardUsers = queue.filter((s) => s.clipboard);
const others = queue.filter((s) => !s.clipboard);
await Promise.all([drain(clipboardUsers).then(() => drain(others)), drain(others), drain(others), drain(others)]);

await browser.close();
await server.close();
console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
