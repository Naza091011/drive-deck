/** 本物のアカウントがなくても画面全体を動かせるようにする、模擬のサービス群。 */

export const HERE = { latitude: 35.3192, longitude: 139.5467 }; // 鎌倉駅のあたり

export const PLACES = {
  'fake-tateishi': { name: '立石公園', lat: 35.2247, lng: 139.6197, address: '神奈川県横須賀市秋谷3丁目5', category: '公園', rating: 4.3, count: 2841, minutes: 38, km: 16.8, via: [[35.3085, 139.5505], [35.2955, 139.58], [35.272, 139.5832], [35.254, 139.596], [35.236, 139.612]] },
  'fake-shonandaira': { name: '湘南平 高麗山公園', lat: 35.3182, lng: 139.3203, address: '神奈川県平塚市万田790', category: '展望台', rating: 4.4, count: 5120, minutes: 52, km: 27.4, via: [[35.3065, 139.53], [35.306, 139.483], [35.317, 139.43], [35.319, 139.404], [35.321, 139.349]] },
  'fake-daikanyama': { name: 'アネスト岩田 スカイラウンジ', lat: 35.2059, lng: 139.0478, address: '神奈川県足柄下郡湯河原町鍛冶屋955', category: 'カフェ', rating: 4.2, count: 1932, minutes: 78, km: 58.1, via: [[35.3065, 139.53], [35.306, 139.483], [35.319, 139.404], [35.306, 139.312], [35.28, 139.213], [35.248, 139.156], [35.2, 139.143], [35.155, 139.12], [35.15, 139.095], [35.18, 139.062]] },
};

/** Google の検索とルート計算だけを差し替える。地図そのものは本物を読み込む。 */
export function installGoogleFakes(places) {
  window.__googleCalls = { search: [], routes: [] };
  const latLng = (p) => ({ lat: () => p.lat, lng: () => p.lng });
  const toPlace = ([id, p]) => ({
    id,
    displayName: p.name,
    formattedAddress: `日本、〒248-0000 ${p.address}`,
    location: latLng(p),
    primaryTypeDisplayName: p.category,
    rating: p.rating,
    userRatingCount: p.count,
    regularOpeningHours: null,
  });
  class Place {
    constructor({ id }) {
      this.id = id;
    }
    async fetchFields() {
      Object.assign(this, toPlace([this.id, Object.values(places)[0]]));
      return { place: this };
    }
    static async searchByText(request) {
      window.__googleCalls.search.push(request);
      return { places: Object.entries(places).map(toPlace) };
    }
  }
  class Route {
    static async computeRoutes(request) {
      window.__googleCalls.routes.push(request);
      if (window.__routesDown) throw new Error('電波が届かない');
      await new Promise((r) => setTimeout(r, 150));
      const to = request.destination;
      const hit = Object.values(places).find((p) => Math.abs(p.lat - to.lat) < 1e-6) ?? { minutes: 12, km: 4.2 };
      const from = request.origin;
      const path = [from, ...(hit.via ?? []).map(([lat, lng]) => ({ lat, lng })), to].map(({ lat, lng }) => ({ lat, lng }));
      return { routes: [{ durationMillis: hit.minutes * 60_000, distanceMeters: hit.km * 1000, path }] };
    }
  }
  // Google の読み込み口ができたら、検索とルートの部品だけ入れ替える
  let real;
  const maps = {};
  Object.defineProperty(maps, 'importLibrary', {
    configurable: true,
    get: () =>
      real &&
      ((name, ...rest) => {
        if (name === 'places') return Promise.resolve({ Place });
        if (name === 'routes') return Promise.resolve({ Route });
        return real(name, ...rest);
      }),
    set: (v) => {
      real = v;
    },
  });
  window.google = { maps };
  // キーなしの確認用表示でもアプリ側は「使える」とみなす
  Object.defineProperty(window, 'gm_authFailure', { get: () => () => {}, set: () => {} });
}

const TRACKS = [
  { id: 't1', name: 'Night Drive', artist: 'Sample Artist', duration: 214_000, hue: 330 },
  { id: 't2', name: '海沿いの道', artist: 'テスト楽団', duration: 187_000, hue: 205 },
  { id: 't3', name: 'STACK / OVERFLOW', artist: 'Mock Band', duration: 243_000, hue: 28 },
];

const cover = (hue) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${hue} 45% 55%)"/><circle cx="105" cy="120" r="70" fill="hsl(${hue + 25} 60% 80%)"/><path d="M0 230 L120 150 L200 210 L300 120 V300 H0Z" fill="hsl(${hue - 20} 40% 25%)"/></svg>`;

export function createSpotifyFake(preset = {}) {
  const state = { index: 0, playing: true, progress: 62_000, at: Date.now(), active: true, calls: [], failWith: null, loginExpired: false, ...preset };
  const position = () => state.progress + (state.playing ? Date.now() - state.at : 0);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const json = (route, status, body) =>
    route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });

  async function install(context) {
    await context.route('https://fake-cover.test/**', (route) =>
      route.fulfill({ headers: cors, contentType: 'image/svg+xml', body: cover(Number(new URL(route.request().url()).pathname.slice(1))) }),
    );
    await context.route('https://accounts.spotify.com/api/token', (route) => {
      state.calls.push(`TOKEN ${new URLSearchParams(route.request().postData()).get('grant_type')}`);
      if (state.loginExpired) return json(route, 400, { error: 'invalid_grant', error_description: 'Refresh token expired' });
      return json(route, 200, { access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600, token_type: 'Bearer' });
    });
    await context.route('https://api.spotify.com/**', (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const url = new URL(request.url());
      const path = url.pathname.replace('/v1/me/player', '') || '/';
      state.calls.push(`${request.method()} ${path}`);
      if (state.failWith) return json(route, state.failWith.status, state.failWith.body);
      if (request.headers().authorization === 'Bearer expired') return json(route, 401, { error: { status: 401 } });

      if (request.method() === 'GET' && path === '/') {
        if (!state.active) return route.fulfill({ status: 204, headers: cors });
        const t = TRACKS[state.index];
        return json(route, 200, {
          is_playing: state.playing,
          progress_ms: Math.min(position(), t.duration),
          currently_playing_type: 'track',
          device: { name: 'iPhone' },
          item: {
            id: t.id,
            name: t.name,
            type: 'track',
            duration_ms: t.duration,
            artists: [{ name: t.artist }],
            uri: `spotify:track:${t.id}`,
            album: { images: [{ url: `https://fake-cover.test/${t.hue}`, width: 300 }, { url: `https://fake-cover.test/${t.hue}`, width: 64 }] },
          },
        });
      }
      if (path === '/devices') return json(route, 200, { devices: [{ id: 'phone', type: 'Smartphone', is_active: false, is_restricted: false }] });
      if (path === '/play' && !state.active) return json(route, 404, { error: { status: 404, reason: 'NO_ACTIVE_DEVICE' } });

      state.progress = position();
      state.at = Date.now();
      if (path === '/pause') state.playing = false;
      if (path === '/play') state.playing = true;
      if (path === '/') Object.assign(state, { active: true, playing: true });
      if (path === '/seek') state.progress = 0;
      if (path === '/next' || path === '/previous') {
        state.index = (state.index + (path === '/next' ? 1 : TRACKS.length - 1)) % TRACKS.length;
        state.progress = 0;
      }
      return route.fulfill({ status: 204, headers: cors });
    });
  }
  return { state, install };
}

/** Claude の返事を、本物と同じストリーミング形式で返す。 */
export function createClaudeFake(script) {
  const requests = [];
  const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

  function stream(message, id) {
    const events = [
      {
        type: 'message_start',
        message: { id, type: 'message', role: 'assistant', model: 'fake-model', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
      },
    ];
    message.content.forEach((block, index) => {
      if (block.type === 'text') {
        events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        for (const part of block.text.match(/.{1,6}/gs)) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
        for (const citation of block.citations ?? []) events.push({ type: 'content_block_delta', index, delta: { type: 'citations_delta', citation } });
      } else if (block.type === 'thinking') {
        events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } });
      } else if (block.type === 'web_search_tool_result') {
        events.push({ type: 'content_block_start', index, content_block: block });
      } else {
        events.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
        for (const part of JSON.stringify(block.input).match(/.{1,20}/gs)) events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } });
      }
      events.push({ type: 'content_block_stop', index });
    });
    events.push({ type: 'message_delta', delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 50 } });
    events.push({ type: 'message_stop' });
    return sse(events);
  }

  async function install(context) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    await context.route('https://api.anthropic.com/**', async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = request.postDataJSON();
      requests.push({ body, headers: await request.allHeaders() });
      const answer = script(body, requests.length);
      if (answer.delay) await new Promise((r) => setTimeout(r, answer.delay));
      if (answer.status) {
        return route.fulfill({ status: answer.status, headers: cors, contentType: 'application/json', body: JSON.stringify(answer.body) });
      }
      const text = stream(answer, `msg_${requests.length}`);
      return route.fulfill({ headers: cors, contentType: 'text/event-stream', body: answer.cut ? text.slice(0, answer.cut) : text });
    });
  }
  return { requests, install };
}
