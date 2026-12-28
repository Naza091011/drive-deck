/*
 * 電波が弱い所でも起動して、案内を続けられるようにする。
 * 保存するのは、アプリの部品と、通った地域の信号・店のデータだけ。曲や会話は保存しない。
 * __FILES__・__VERSION__・__PLACES__ は、ビルドのときに vite.config.ts が書き込む。
 */
const FILES = __FILES__;
const APP = 'drive-deck-__VERSION__';
const LIGHTS = 'drive-deck-lights';
const PLACES = 'drive-deck-places-__PLACES__';
const KEPT = [APP, LIGHTS, PLACES];
/** 前の版の保存か。同じ github.io に置いたほかのアプリの保存も一覧に出てくるので、名前で見分ける。 */
const isOld = (key) => /^drive-deck-(v1|[0-9a-f]{12}|places-.+)$/.test(key) && !KEPT.includes(key);

self.addEventListener('install', (event) => {
  // 地図の部品はあとから読み込まれるので、起動に要るものと一緒に先に取っておく
  const page = new Request('./', { cache: 'reload' }); // 使い回しの古い画面と、新しい部品が混ざらないように
  event.waitUntil(caches.open(APP).then((cache) => cache.addAll([page, ...FILES])));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter(isOld).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** 保存したもの。配信元が付ける Vary は、名前で中身が決まるファイルには関係ないので見ない。 */
const saved = (request) => caches.match(request, { ignoreVary: true });

/** 通信して、うまくいけば保存もする。 */
async function fetchAndKeep(event, cacheName, key, request) {
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(caches.open(cacheName).then((cache) => cache.put(key, copy)));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  if (request.mode === 'navigate') {
    // 画面は常に最新を優先し、つながらないときだけ保存したものを使う。
    // 配信元は10分間の使い回しを許しているので、直した内容がすぐ届くように毎回確かめる。
    const latest = new Request(request.url, { cache: 'no-cache' });
    const answer = url.search ? fetch(latest) : fetchAndKeep(event, APP, './', latest);
    event.respondWith(answer.catch(() => saved('./')));
    return;
  }

  // 中身が変わると名前も変わるファイルなので、一度取れば使い回せる。
  if (url.pathname.includes('/assets/')) {
    event.respondWith(saved(request).then((hit) => hit ?? fetchAndKeep(event, APP, request, request)));
    return;
  }

  // 店のデータは、日付の付いたフォルダに入っていて中身が変わらない。
  if (/\/places\/\d/.test(url.pathname)) {
    event.respondWith(saved(request).then((hit) => hit ?? fetchAndKeep(event, PLACES, request, request)));
    return;
  }

  // 信号のデータは、保存したものをすぐ使い、裏で新しいものに替えておく。
  if (url.pathname.includes('/lights/')) {
    event.respondWith(
      saved(request).then((hit) => {
        const latest = fetchAndKeep(event, LIGHTS, request, request);
        if (!hit) return latest;
        event.waitUntil(latest.catch(() => {}));
        return hit;
      }),
    );
  }
});
