import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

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

const image = (hue) => [{ url: `https://fake-cover.test/${hue}`, width: 300 }, { url: `https://fake-cover.test/${hue}`, width: 64 }];
const song = (i, name = `曲 ${i + 1}`, artist = 'テスト楽団') => ({ id: `s${i}`, uri: `spotify:track:s${i}`, name, type: 'track', is_local: false, artists: [{ name: artist }], album: { images: image((i * 47) % 360) } });
const playlist = (id, name, total, hue, owner = 'わたし') => ({ id, uri: `spotify:playlist:${id}`, name, images: hue === null ? null : image(hue), owner: { display_name: owner }, items: { total } });

/** 模擬のプレイリスト。loud はパソコンから入れた曲と、消えた曲を含む。hidden は中身を見られない。 */
const LIBRARY = {
  playlists: [
    playlist('drive', 'ドライブ', 120, 205),
    playlist('loud', '眠気ざまし', 4, 12),
    playlist('hidden', 'Spotifyが作ったリスト', 50, 130, 'Spotify'),
    null,
    playlist('empty', '', 0, null),
    ...Array.from({ length: 50 }, (_, i) => playlist(`more${i}`, `リスト ${i + 1}`, i + 1, (i * 31) % 360)),
  ],
  songs: {
    drive: Array.from({ length: 120 }, (_, i) => song(i)),
    loud: [song(0, '1曲め'), { ...song(1, '手元の曲'), is_local: true }, null, song(3, '4曲め')],
    empty: [],
  },
  liked: Array.from({ length: 70 }, (_, i) => song(200 + i, `好きな曲 ${i + 1}`)),
};

/** 再生の指示で選ばれた曲。指示がなければ（止めていた曲の続き） undefined。 */
const chosen = ({ context_uri = '', uris, offset } = {}) =>
  uris
    ? [...Object.values(LIBRARY.songs).flat(), ...LIBRARY.liked].find((s) => s?.uri === uris[0])
    : LIBRARY.songs[context_uri.split(':')[2]]?.[offset?.position ?? 0];

const cover = (hue) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${hue} 45% 55%)"/><circle cx="105" cy="120" r="70" fill="hsl(${hue + 25} 60% 80%)"/><path d="M0 230 L120 150 L200 210 L300 120 V300 H0Z" fill="hsl(${hue - 20} 40% 25%)"/></svg>`;

export function createSpotifyFake(preset = {}) {
  const state = { index: 0, playing: true, progress: 62_000, at: Date.now(), active: true, device: true, calls: [], bodies: [], failWith: null, loginExpired: false, ...preset };
  const position = () => state.progress + (state.playing ? Date.now() - state.at : 0);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const json = (route, status, body) =>
    route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });

  /** 自分のプレイリスト・お気に入り・検索 */
  function library(route, url) {
    const [limit, offset] = [Number(url.searchParams.get('limit') ?? 20), Number(url.searchParams.get('offset') ?? 0)];
    const page = (all, wrap = (x) => x) =>
      json(route, 200, { items: all.slice(offset, offset + limit).map(wrap), total: all.length, next: offset + limit < all.length ? 'next' : null });
    const path = url.pathname.replace('/v1', '');
    if (path === '/me/playlists') return page(LIBRARY.playlists);
    if (path === '/me/tracks') return page(LIBRARY.liked, (track) => ({ track }));
    const list = /^\/playlists\/(\w+)\/items$/.exec(path)?.[1];
    if (list) {
      if (!LIBRARY.songs[list]) return json(route, 404, { error: { status: 404, message: 'Resource not found' } });
      return page(LIBRARY.songs[list], (item) => ({ item }));
    }
    if (/^\/albums\/\w+\/tracks$/.test(path)) return page([song(900, 'アルバムの1曲め'), song(901, 'アルバムの2曲め')]);
    if (path === '/search') {
      const q = url.searchParams.get('q');
      if (limit > 10) return json(route, 400, { error: { status: 400, message: 'Invalid limit' } });
      if (q === 'ない曲') return json(route, 200, { tracks: { items: [] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } });
      return json(route, 200, {
        tracks: { items: Array.from({ length: limit }, (_, i) => song(500 + i, `${q} の曲 ${i + 1}`, `${q} の歌手`)) },
        artists: { items: [{ id: 'a1', uri: 'spotify:artist:a1', name: `${q} の歌手`, images: image(300) }] },
        albums: { items: [{ id: 'al1', uri: 'spotify:album:al1', name: `${q} アルバム`, images: image(80), artists: [{ name: `${q} の歌手` }] }] },
        playlists: { items: [null, playlist('p1', `${q} まとめ`, 30, 170, 'だれか')] },
      });
    }
    return json(route, 404, { error: { status: 404 } });
  }

  async function install(context) {
    await context.route('https://fake-cover.test/**', (route) =>
      route.fulfill({ headers: cors, contentType: 'image/svg+xml', body: cover(Number(new URL(route.request().url()).pathname.slice(1))) }),
    );
    await context.route('https://accounts.spotify.com/api/token', (route) => {
      const grant = new URLSearchParams(route.request().postData()).get('grant_type');
      state.calls.push(`TOKEN ${grant}`);
      if (state.loginExpired) return json(route, 400, { error: 'invalid_grant', error_description: 'Refresh token expired' });
      const scope = 'user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative user-library-read';
      return json(route, 200, { access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600, token_type: 'Bearer', ...(grant === 'authorization_code' ? { scope } : {}) });
    });
    await context.route('https://api.spotify.com/**', (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const url = new URL(request.url());
      const path = url.pathname.replace('/v1/me/player', '') || '/';
      state.calls.push(`${request.method()} ${path}`);
      if (request.method() === 'PUT') state.bodies.push({ path, query: Object.fromEntries(url.searchParams), body: request.postDataJSON() });
      if (state.failWith) return json(route, state.failWith.status, state.failWith.body);
      if (request.headers().authorization === 'Bearer expired') return json(route, 401, { error: { status: 401 } });

      if (!url.pathname.startsWith('/v1/me/player')) return library(route, url);
      if (request.method() === 'GET' && path === '/') {
        if (!state.active) return route.fulfill({ status: 204, headers: cors });
        const t = TRACKS[state.index];
        return json(route, 200, {
          is_playing: state.playing,
          progress_ms: Math.min(position(), t.duration),
          currently_playing_type: 'track',
          device: { name: 'iPhone' },
          item: state.song ? { ...state.song, duration_ms: t.duration } : {
            id: t.id,
            name: t.name,
            type: 'track',
            duration_ms: t.duration,
            artists: [{ name: t.artist }],
            uri: `spotify:track:${t.id}`,
            album: { images: image(t.hue) },
          },
        });
      }
      if (path === '/devices') return json(route, 200, { devices: state.device ? [{ id: 'phone', type: 'Smartphone', is_active: false, is_restricted: false }] : [] });
      if (path === '/play' && !state.active && url.searchParams.get('device_id') === 'phone') state.active = true;
      if (path === '/play' && !state.active) return json(route, 404, { error: { status: 404, reason: 'NO_ACTIVE_DEVICE' } });

      state.progress = position();
      state.at = Date.now();
      if (path === '/pause') state.playing = false;
      if (path === '/play') Object.assign(state, { playing: true, song: chosen(request.postDataJSON() ?? {}) ?? state.song });
      if (path === '/') Object.assign(state, { active: true, playing: true });
      if (path === '/seek') state.progress = 0;
      if (path === '/next' || path === '/previous') {
        state.song = undefined;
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

/* ---------- OpenStreetMap の地図 ---------- */

const CACHE = new URL('./.cache/', import.meta.url).pathname;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

/** 地図の絵は本物を使う。一度取ったものは手元に残し、無料のサーバーに何度も取りに行かない。 */
async function fulfillFromCache(route) {
  const url = route.request().url();
  const file = CACHE + createHash('sha1').update(url).digest('hex');
  mkdirSync(CACHE, { recursive: true });
  if (!existsSync(file)) {
    const response = await fetch(url);
    if (!response.ok) return route.fulfill({ status: response.status, headers: CORS });
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  const body = readFileSync(file);
  const zipped = body[0] === 0x1f && body[1] === 0x8b;
  return route.fulfill({
    headers: { ...CORS, 'content-type': /\.pbf$/.test(url) ? 'application/x-protobuf' : 'application/json', ...(zipped ? { 'content-encoding': 'gzip' } : {}) },
    body,
  });
}

const fixture = (name) => JSON.parse(readFileSync(new URL(`../test/fixtures/${name}.json`, import.meta.url), 'utf8'));

/** 符号化された道の線（polyline6）を、[緯度, 経度] の並びに戻す。 */
function decode(text) {
  const points = [];
  let [index, lat, lng] = [0, 0, 0];
  const next = () => {
    let [value, shift, byte] = [0, 0, 0];
    do {
      byte = text.charCodeAt(index++) - 63;
      value += (byte & 31) * 2 ** shift;
      shift += 5;
    } while (byte >= 32);
    return value % 2 ? -(value + 1) / 2 : value / 2;
  };
  while (index < text.length) {
    lat += next();
    lng += next();
    points.push([lat / 1e6, lng / 1e6]);
  }
  return points;
}

/** 記録した道のり。at(m) で、出発から m メートルの場所と向きがわかる。 */
function recorded(name, answer) {
  const points = decode(answer.geometry);
  const along = [0];
  const shrinkAt = (lat) => Math.cos((lat * Math.PI) / 180);
  for (let i = 1; i < points.length; i++) {
    const [dy, dx] = [points[i][0] - points[i - 1][0], (points[i][1] - points[i - 1][1]) * shrinkAt(points[i][0])];
    along.push(along[i - 1] + Math.hypot(dx, dy) * 111_195);
  }
  const at = (m, { left = 0, ...rest } = {}) => {
    const found = along.findIndex((a) => a >= m);
    const i = found === -1 ? points.length - 1 : Math.max(1, found);
    const [[aLat, aLng], [bLat, bLng]] = [points[i - 1], points[i]];
    const shrink = shrinkAt(aLat);
    const share = Math.min(1, Math.max(0, (m - along[i - 1]) / (along[i] - along[i - 1] || 1)));
    const heading = (Math.atan2((bLng - aLng) * shrink, bLat - aLat) * 180) / Math.PI;
    const side = ((heading - 90) * Math.PI) / 180; // left: 進む向きの左へずらす距離（m）
    return {
      lat: aLat + (bLat - aLat) * share + (Math.cos(side) * left) / 111_195,
      lng: aLng + (bLng - aLng) * share + (Math.sin(side) * left) / 111_195 / shrink,
      heading: (heading + 360) % 360,
      ...rest,
    };
  };
  const clock = [];
  let passed = 0;
  for (const step of answer.legs.flatMap((leg) => leg.steps)) {
    clock.push([along[step.intersections[0].geometry_index], passed]);
    passed += step.duration;
  }
  /** 計算では、出発から m メートルまで何秒かかるか */
  const secondsAt = (m) => {
    const i = Math.max(1, clock.findIndex(([from]) => from > m));
    if (m >= clock.at(-1)[0]) return passed;
    const [[a, start], [b, end]] = [clock[i - 1], clock[i]];
    return start + ((m - a) / (b - a)) * (end - start);
  };
  const [lat, lng] = points.at(-1);
  return { name, answer, length: along.at(-1), at, secondsAt, lat, lng };
}

/** 本物の返事を記録した道のり */
export const ROUTES = {
  umihotaru: recorded('海ほたるPA', fixture('kamakura-kisarazu')),
  haneda: recorded('羽田空港', fixture('shinjuku-haneda')),
  toyota: recorded('豊田市', fixture('nagoya-toyota')),
  hoshigaoka: recorded('星ヶ丘駅', fixture('nagoya-hoshigaoka')),
  /** 上の道を2km走った所で「迂回」を頼んだときの返事 */
  detour: recorded('星ヶ丘駅', fixture('nagoya-hoshigaoka-detour')),
};

/** 出発前に選べる、何本かの道 */
export const ROADS = {
  /** 太閤通（24分）・名古屋高速（23分、有料）・桜通（26分） */
  hoshigaoka: fixture('nagoya-hoshigaoka-roads').map((road) => recorded('星ヶ丘駅', road)),
  /** 地図で出来町通を押したときの返事（29分） */
  hoshigaokaVia: recorded('星ヶ丘駅', fixture('nagoya-hoshigaoka-via')),
  /** 3本とも首都高（43分・44分・48分） */
  haneda: fixture('shinjuku-haneda-roads').map((road) => recorded('羽田空港', road)),
  /** 有料を使わない道（1時間） */
  hanedaFree: recorded('羽田空港', fixture('shinjuku-haneda-free')),
};

/** 有料の道もフェリーも通らないか */
const isFree = ({ legs }) => !/"(toll|ferry)"/.test(JSON.stringify(legs));

/**
 * ルート計算・検索の模擬。
 * answer: 依頼の中身（locations など）を受け取って、返すルート（何本か返すなら配列、断るなら {status, body}）を決める。null なら圏外。
 * 返事を待たせるときは、Promise を返す。
 * places: 検索の言葉に含まれる語 → 返す場所
 */
export function createMapFake({ answer = () => ROUTES.umihotaru.answer, places = {}, addresses = {}, tiles = true } = {}) {
  const state = { routes: [], searches: [], addresses: [], tilesDown: !tiles, answer };
  const json = (route, status, body) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });

  async function install(context) {
    await context.route('https://tiles.openfreemap.org/**', (route) => (state.tilesDown ? route.abort() : fulfillFromCache(route)));
    await context.route('https://valhalla1.openstreetmap.de/**', async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const body = request.postDataJSON();
      state.routes.push({ ...body, headers: request.headers(), at: Date.now() });
      const result = await state.answer(body, state.routes.length);
      if (result === null) return route.abort();
      if (result.status) return json(route, result.status, result.body);
      // 本物と同じに、有料の道を通らないように頼まれたら、有料の道やフェリーがある道は返さない
      const roads = [result].flat().filter((road) => !body.costing_options.auto.exclude_tolls || isFree(road));
      return roads.length > 0 ? json(route, 200, { code: 'Ok', routes: roads }) : json(route, 400, { code: 'NoRoute', message: 'Impossible route between points' });
    });
    await context.route('https://nominatim.openstreetmap.org/**', (route) => {
      const query = new URL(route.request().url()).searchParams;
      state.searches.push(Object.fromEntries(query));
      const key = Object.keys(places).find((k) => query.get('q').includes(k));
      return json(route, 200, key ? places[key] : []);
    });
    await context.route('https://msearch.gsi.go.jp/**', (route) => {
      const query = new URL(route.request().url()).searchParams.get('q');
      state.addresses.push(query);
      return json(route, 200, addresses[query] ?? []);
    });
  }
  return { state, install };
}

/** GPS の代わり。window.__gps({lat, lng, heading, speed, time}) で位置を送る。time は測った時刻（省くと、いま）。 */
export function installGpsFake() {
  let ok = null;
  let last = null;
  const send = () => {
    if (!ok || !last) return;
    const { lat, lng, heading = null, speed = 0, accuracy = 8, time = Date.now() } = last;
    ok({ timestamp: time, coords: { latitude: lat, longitude: lng, accuracy, heading, speed, altitude: null, altitudeAccuracy: null } });
  };
  Object.defineProperty(Navigator.prototype, 'geolocation', {
    get: () => ({
      watchPosition: (onOk) => {
        ok = onOk;
        setTimeout(send, 50);
        return 1;
      },
      clearWatch: () => (ok = null),
      getCurrentPosition: (onOk) => last && onOk({ timestamp: Date.now(), coords: last }),
    }),
  });
  window.__gps = (fix) => {
    last = fix;
    send();
  };
}
