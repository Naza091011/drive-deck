import { describe, expect, it } from 'vitest';
import { colorsFromPixels } from '../src/lib/artwork';
import { formatClock, formatDistance, formatDuration, formatTrackTime } from '../src/lib/format';
import { distanceM, shareLeft } from '../src/lib/geo';
import { pickToday } from '../src/lib/google';
import { mapsAppLink, mapsLink } from '../src/lib/nav';
import { cleanKey } from '../src/lib/settings';
import { nextDelay, parsePlayback, progressNow, type ApiPlayback, type PlayerState } from '../src/lib/spotify';
import { challengeFor } from '../src/lib/spotify-auth';

describe('ナビのリンク', () => {
  const place = { name: '道の駅 富士川楽座 & 展望ラウンジ', lat: 35.15912345, lng: 138.6219, placeId: 'ChIJ+x/1=' };

  it('場所IDがあれば名前とIDを渡し、すぐ案内が始まる形にする', () => {
    const url = new URL(mapsLink(place));
    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      api: '1',
      destination: place.name,
      destination_place_id: place.placeId,
      travelmode: 'driving',
      dir_action: 'navigate',
    });
  });

  it('地図で選んだ地点は座標を渡す', () => {
    const url = new URL(mapsLink({ name: '地図で選んだ場所', lat: 35.15912345, lng: 138.6 }));
    expect(url.searchParams.get('destination')).toBe('35.159123,138.6');
    expect(url.searchParams.has('destination_place_id')).toBe(false);
  });

  it('アプリを直接開く形も作れる', () => {
    expect(mapsAppLink(place)).toBe('comgooglemaps://?daddr=35.159123%2C138.6219&directionsmode=driving');
  });
});

describe('表示の形', () => {
  it('距離', () => {
    expect([3, 846, 994, 996, 12_340, 99_940, 123_400].map(formatDistance)).toEqual(['10 m', '850 m', '990 m', '1.0 km', '12.3 km', '99.9 km', '123 km']);
  });
  it('時間', () => {
    expect([10_000, 38 * 60_000, 3_600_000, 78 * 60_000, 59.6 * 60_000].map(formatDuration)).toEqual(['1分', '38分', '1時間', '1時間18分', '1時間']);
  });
  it('時刻と曲の位置', () => {
    expect(formatClock(new Date(2026, 0, 2, 9, 5))).toBe('09:05');
    expect([-5, 59_999, 187_000, 3_725_000].map(formatTrackTime)).toEqual(['0:00', '0:59', '3:07', '62:05']);
  });
});

it('2点間の距離（東京駅〜横浜駅 約27km）', () => {
  const km = distanceM({ lat: 35.6812, lng: 139.7671 }, { lat: 35.4657, lng: 139.6224 }) / 1000;
  expect(km).toBeGreaterThan(26.5);
  expect(km).toBeLessThan(28);
});

it('道のりの残り', () => {
  // 東へ1、北へ1の曲がった道（緯度35度あたり）
  const path = [{ lat: 35, lng: 139 }, { lat: 35, lng: 139.01 }, { lat: 35.01, lng: 139.01 }];
  const east = distanceM(path[0]!, path[1]!);
  const north = distanceM(path[1]!, path[2]!);
  const left = (lat: number, lng: number) => shareLeft(path, { lat, lng });
  expect(left(35, 139)).toBe(1);
  expect(left(35.01, 139.01)).toBeCloseTo(0, 6);
  expect(left(35, 139.01)).toBeCloseTo(north / (east + north), 6);
  expect(left(35.0002, 139.005)).toBeCloseTo((east / 2 + north) / (east + north), 3); // 道から20mずれていても
  expect(left(34.99, 138.99)).toBe(1); // 出発点より手前
  expect(shareLeft([], path[0]!)).toBe(0);
  // 同じ道を往復するときは、先に通るほうとみなす
  expect(shareLeft([path[0]!, path[1]!, path[0]!], { lat: 35, lng: 139.0025 })).toBeCloseTo(0.875, 3);
});

it('今日の営業時間は、並び順に頼らず曜日名で選ぶ', () => {
  const lines = ['日曜日: 9時00分～17時00分', '月曜日: 定休日', '金曜日: 10時00分～18時00分'];
  expect(pickToday(lines, new Date(2026, 11, 25))).toBe(lines[2]);
  expect(pickToday(lines, new Date(2026, 11, 24))).toBeUndefined();
  expect(pickToday(undefined)).toBeUndefined();
});

it('貼り付けたキーから余計な文字を落とす', () => {
  expect(cleanKey(' “sk-ant_Ab1”\n\u3000\u200b')).toBe('sk-ant_Ab1');
});

it('ログインの合言葉（RFC 7636 の例と一致）', async () => {
  expect(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

describe('Spotify の再生状態', () => {
  const song: ApiPlayback = {
    is_playing: true,
    progress_ms: 60_000,
    currently_playing_type: 'track',
    device: { name: 'iPhone' },
    item: {
      id: 'x',
      name: '曲',
      type: 'track',
      duration_ms: 200_000,
      artists: [{ name: 'A' }, { name: 'B' }],
      album: { images: [{ url: 'big', width: 640 }, { url: 'mid', width: 300 }, { url: 'small', width: 64 }] },
    },
  };
  const active = (data: ApiPlayback, at: number): PlayerState => ({ kind: 'active', playback: parsePlayback(data, at), notice: null });

  it('曲・ポッドキャスト・広告を読み取る', () => {
    expect(parsePlayback(song, 0).track).toMatchObject({ title: '曲', artist: 'A、B', artUrl: 'mid', uri: null });
    const episode = parsePlayback({ ...song, item: { id: 'e', name: '第1回', type: 'episode', duration_ms: 1, show: { name: '番組' }, images: [{ url: 'only', width: null }] } });
    expect(episode.track).toMatchObject({ title: '第1回', artist: '番組', artUrl: 'only' });
    expect(parsePlayback({ ...song, item: null, progress_ms: null, currently_playing_type: 'ad' }, 0)).toMatchObject({ track: null, isAd: true, progressMs: 0 });
  });

  it('経過時間を足し、曲の長さは超えない', () => {
    expect(progressNow(parsePlayback(song, 1_000), 6_000)).toBe(65_000);
    expect(progressNow(parsePlayback(song, 1_000), 999_000)).toBe(200_000);
    expect(progressNow(parsePlayback({ ...song, is_playing: false }, 1_000), 6_000)).toBe(60_000);
  });

  it('ふだんは8秒おき、曲の終わり際は終わる瞬間、止まっている間は20秒おきに確認する', () => {
    expect(nextDelay(active(song, 0), 0)).toBe(8_000);
    expect(nextDelay(active({ ...song, progress_ms: 197_000 }, 0), 0)).toBe(3_700);
    expect(nextDelay(active({ ...song, progress_ms: 200_000 }, 0), 0)).toBe(1_000);
    expect(nextDelay(active({ ...song, is_playing: false }, 0), 0)).toBe(20_000);
    expect(nextDelay({ kind: 'inactive', playback: null, notice: null })).toBe(20_000);
  });
});

describe('ジャケットの色', () => {
  const fill = (...pixels: number[][]) => new Uint8ClampedArray(pixels.flatMap((p) => [...p, 255]));
  const hue = (c: { from: string }) => Number(/hsl\((\d+)/.exec(c.from)![1]);

  it('白黒のジャケットは灰色にする', () => {
    expect(colorsFromPixels(fill([0, 0, 0], [255, 255, 255], [90, 90, 90])).from).toBe('hsl(0 0% 66%)');
  });
  it('主な色味を使う（赤のように0度をまたぐ色も）', () => {
    expect(hue(colorsFromPixels(fill([20, 60, 200], [30, 70, 210], [128, 128, 128])))).toBeCloseTo(227, -1);
    const red = hue(colorsFromPixels(fill([200, 10, 40], [200, 40, 10])));
    expect(Math.min(red, 360 - red)).toBeLessThanOrEqual(2);
  });
});
