import type { Feature as GeoFeature, FeatureCollection, LineString, Point } from 'geojson';
import { Map as MapLibre, Marker, setWorkerUrl, type GeoJSONSource, type VectorTileSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useEffect, useRef, useState } from 'react';
import { useDrive } from '../lib/drive';
import { getGeo, lastKnownPosition, useGeo, type LatLng } from '../lib/geo';
import { useLabels } from '../lib/labels';
import { CarView, ZOOM } from '../lib/osm/camera';
import { numberedLights } from '../lib/osm/guidance';
import { supplyImages } from '../lib/osm/images';
import { Landmarks } from '../lib/osm/landmarks';
import { labelOf } from '../lib/osm/search';
import { CREDIT, hubFilter, mapStyle, poiFilter, TILES } from '../lib/osm/style';
import { pointAt, slice, type Line } from '../lib/osm/track';
import { placeKey, UNNAMED } from '../lib/places';
import { useTheme } from '../lib/theme';
import { isSame, select, useTrip } from '../lib/trip';
import type { MapViewProps } from './MapCard';

setWorkerUrl(workerUrl);

const TOKYO: LatLng = { lat: 35.6812, lng: 139.7671 };
/** 車の近くの線だけを細かく書き換え、残りは時々しか触らない */
const NEAR_M = 3_000;

type Feature = GeoFeature<LineString | Point>;
const collect = (features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });
const lineOf = (path: LatLng[]): Feature[] =>
  path.length < 2
    ? []
    : [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: path.map((p) => [p.lng, p.lat]) } }];

/** 絵文字は、地図の上では塗りつぶした影になってしまう。 */
const withoutEmoji = (text: string) => text.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu, '').trim();

/** OpenStreetMap の地図。曲がり角・信号・これから通る道を重ねて描く。 */
export default function OsmMap({ compact, follow, onFollow, recenter, onReady, onBlank, onFail }: MapViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibre | null>(null);
  const car = useRef<CarView | null>(null);
  const landmarks = useRef<Landmarks | null>(null);
  const theme = useTheme();
  const { fix } = useGeo();
  const { selected, candidates, drivingSince } = useTrip();
  const drive = useDrive();
  const driving = drivingSince !== null;
  const labels = useLabels();
  const latest = useRef({ compact, driving, follow, onFollow, labels });
  latest.current = { compact, driving, follow, onFollow, labels };

  useEffect(() => {
    const start = getGeo().fix ?? lastKnownPosition() ?? TOKYO;
    let instance: MapLibre;
    try {
      instance = new MapLibre({
        container: host.current!,
        style: mapStyle(theme),
        center: [start.lng, start.lat],
        zoom: ZOOM,
        minZoom: 4,
        maxZoom: 18.5,
        attributionControl: false, // 下の <Credit> で常に出す
        pixelRatio: Math.min(devicePixelRatio, 2), // 見た目はほぼ同じで、熱と電池の減りがずっと少ない
        localIdeographFontFamily: "-apple-system, 'Hiragino Sans', 'Noto Sans JP', sans-serif",
        fadeDuration: 200,
        dragRotate: false,
        touchPitch: false,
        renderWorldCopies: false,
      });
    } catch (error) {
      console.warn('地図を描けません', error);
      onFail();
      return;
    }
    instance.touchZoomRotate.disableRotation();
    instance.keyboard.disable();
    supplyImages(instance);

    /* 指で動かしたら、車を追うのをやめる */
    const touch = (on: boolean) => () => {
      if (car.current) car.current.touched = on;
      if (!on) car.current?.start();
    };
    const drag = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) latest.current.onFollow(false);
    };
    for (const name of ['mousedown', 'touchstart'] as const) instance.on(name, touch(true));
    for (const name of ['mouseup', 'touchend', 'touchcancel'] as const) instance.on(name, touch(false));
    instance.on('dragstart', drag);
    instance.on('zoomstart', drag);
    instance.on('resize', () => car.current?.start()); // 止まっていても、新しい大きさに合わせて車を置き直す

    instance.on('click', ({ point, lngLat }) => {
      if (latest.current.compact || latest.current.driving) return;
      const around: [[number, number], [number, number]] = [[point.x - 16, point.y - 16], [point.x + 16, point.y + 16]];
      const [mine] = instance.queryRenderedFeatures(around, { layers: ['label'] });
      const label = mine && latest.current.labels[mine.properties.n];
      if (label) return select(label);
      const [shop] = instance.queryRenderedFeatures(around, { layers: ['shop-way', 'shop'] });
      const place = shop && landmarks.current?.placeAt(shop.properties.n);
      if (place) return select(place);
      const hit = instance
        .queryRenderedFeatures(around, { layers: ['junction', 'hub', 'poi'] })
        .find((f) => f.geometry.type === 'Point' && f.properties.name);
      if (hit?.geometry.type === 'Point') {
        const [lng, lat] = hit.geometry.coordinates as [number, number];
        select({ name: String(hit.properties.name).normalize('NFKC'), category: labelOf(String(hit.properties.subclass)), lat, lng });
      } else select({ name: UNNAMED, lat: lngLat.lat, lng: lngLat.lng });
    });

    /* 電波が悪くて欠けたところは、つながってから取り直す */
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = 4_000;
    let broken = false;
    let blank = false;
    /** 道が1本も出ていなければ、地図の絵がない。一部が欠けただけなら何も言わない。 */
    const check = () => {
      const empty = instance.querySourceFeatures('tiles', { sourceLayer: 'transportation' }).length === 0;
      if (empty !== blank) onBlank((blank = empty));
    };
    const reload = () => {
      if (!broken) return;
      broken = false;
      (instance.getSource('tiles') as VectorTileSource | undefined)?.setUrl(TILES);
    };
    instance.on('sourcedata', ({ tile }) => {
      if (blank && tile) check();
    });
    instance.on('error', () => {
      broken = true;
      check();
      clearTimeout(retry);
      retry = setTimeout(reload, wait);
      wait = Math.min(wait * 2, 60_000);
    });
    instance.on('idle', () => {
      if (!broken) wait = 4_000;
    });
    window.addEventListener('online', reload);

    instance.once('load', () => {
      setMap(instance);
      onReady();
    });
    // 地図の絵が届かなくても、道の線と案内は出す
    const giveUpWaiting = setTimeout(() => {
      if (instance.isStyleLoaded()) setMap((m) => m ?? instance);
      onReady();
    }, 6_000);
    return () => {
      clearTimeout(retry);
      clearTimeout(giveUpWaiting);
      window.removeEventListener('online', reload);
      car.current?.stop();
      car.current = null;
      instance.remove();
      setMap(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 地図は1度だけ作る。色の切り替えは下で行う
  }, []);

  const put = (source: string, features: Feature[]) =>
    (map?.getSource(source) as GeoJSONSource | undefined)?.setData(collect(features));

  /* 昼と夜の切り替え。スタイルを替えると線が消えるので、epoch を進めて描き直す。 */
  const [epoch, setEpoch] = useState(0);
  const shownTheme = useRef(theme);
  useEffect(() => {
    if (!map || shownTheme.current === theme) return;
    shownTheme.current = theme;
    map.setStyle(mapStyle(theme));
    setEpoch((e) => e + 1);
  }, [map, theme]);

  /* 店と施設の名前。店のデータを読めない間は、地図のタイルに入っている店を出す。 */
  const [shops, setShops] = useState(true);
  useEffect(() => {
    if (!map) return;
    landmarks.current = new Landmarks(map, setShops);
    return () => landmarks.current?.stop();
  }, [map]);
  useEffect(() => {
    map?.setFilter('poi', poiFilter(driving, shops));
    map?.setFilter('hub', hubFilter(shops));
  }, [map, epoch, driving, shops]);

  /* 車 */
  useEffect(() => {
    if (!map || !fix) return;
    if (!car.current) {
      const element = document.createElement('div');
      element.className = 'map-marker me';
      element.innerHTML = '<i></i>';
      const marker = new Marker({ element, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([fix.lng, fix.lat]).addTo(map);
      car.current = new CarView(map, marker);
      if (!selected || driving) map.jumpTo({ center: [fix.lng, fix.lat] });
    }
    car.current.following = follow;
    car.current.update(fix, drive);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selected は最初の1回だけ見る
  }, [map, fix, drive, follow]);

  /* 「現在地に戻る」・行き先を消したとき・ナビを始めたときとやめたとき */
  useEffect(() => {
    if (drivingSince) car.current?.snap();
    else if (follow) car.current?.glide();
  }, [map, recenter, drivingSince, follow]);

  /* 行き先のピン */
  const pins = candidates.length > 0 && !driving ? candidates : selected ? [selected] : [];
  const pinKey = pins.map(placeKey).join('|');
  const selectedKey = selected ? placeKey(selected) : '';
  useEffect(() => {
    if (!map) return;
    const markers = pins.map((place, i) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = isSame(place, selected) ? 'map-marker pin pin--selected' : 'map-marker pin';
      element.innerHTML = '<b></b>';
      element.querySelector('b')!.textContent = pins.length > 1 ? String(i + 1) : '';
      element.setAttribute('aria-label', place.name);
      element.addEventListener('click', (event) => {
        event.stopPropagation();
        select(place);
      });
      return new Marker({ element }).setLngLat([place.lng, place.lat]).addTo(map);
    });
    return () => markers.forEach((m) => m.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 場所と選択が変わったときだけ作り直す
  }, [map, pinKey, selectedKey]);

  /* 自分で付けたラベル。行き先にしたものは、ピンが立つので出さない。 */
  useEffect(() => {
    if (!map) return;
    const pinned = pins.map(placeKey);
    put(
      'labels',
      labels.flatMap((label, n) => {
        const { name, kind = 'place', lat, lng } = label;
        if (pinned.includes(placeKey(label))) return [];
        return { type: 'Feature', properties: { n, name: withoutEmoji(name), kind, order: kind === 'place' ? 1 : 0 }, geometry: { type: 'Point', coordinates: [lng, lat] } };
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, epoch, labels, pinKey]);

  /* 道の線。走っている間は、通り過ぎた所を消していく。 */
  const route = selected?.route;
  const path = route?.path;
  const along = route?.guide?.along;
  useEffect(() => {
    put('way', path ? lineOf(path) : []);
    landmarks.current?.follow(route?.guide ? { path: route.path, guide: route.guide } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, path, epoch]);

  const cut = useRef(0);
  useEffect(() => {
    if (!map) return;
    if (!path || !along) {
      put('route-near', []);
      put('route-far', []);
      return;
    }
    if (drive) {
      cut.current = -1; // 下の処理で、車の位置から引き直す
      return;
    }
    put('route-near', []);
    put('route-far', lineOf(path));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, path, epoch, drive === null]);

  const progress = drive ? drive.track.progress : null;
  useEffect(() => {
    if (!map || progress === null || !path || !along) return;
    const line: Line = { path, along };
    const total = along.at(-1) ?? 0;
    if (cut.current < 0 || (cut.current < total && cut.current - progress < NEAR_M / 3)) {
      cut.current = Math.min(total, progress + NEAR_M);
      put('route-far', lineOf(slice(line, cut.current, total)));
    }
    // 車の印は次の位置が届くまで先へ進むので、その分だけ先から描いて、線が車の後ろに残らないようにする
    const lead = Math.min(12, (getGeo().fix?.speed ?? 0) * 0.6);
    put('route-near', lineOf(slice(line, progress + lead, cut.current)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, path, epoch, progress]);

  /* 次に曲がる所の矢印と、そこまでの信号 */
  const cue = drive?.cue ?? null;
  const lights = drive && cue ? numberedLights(drive.route.guide, drive.track.progress) : [];
  const lightKey = lights.map((l) => `${Math.round(l.at)}:${l.n}${l.turn ? '!' : ''}`).join(' ');
  const turnKey = cue ? `${cue.step.kind}${Math.round(cue.step.at)}` : '';
  useEffect(() => {
    if (!map) return;
    if (!path || !along || !cue || cue.step.kind === 'arrive') {
      put('turn', []);
      return;
    }
    const line: Line = { path, along };
    const { at, highway, kind } = cue.step;
    const leaves = kind === 'ring' ? (drive!.route.guide.steps.find((s) => s.kind === 'ring-exit' && s.at > at)?.at ?? at) : at;
    const end = Math.min(along.at(-1) ?? 0, leaves + (highway ? 90 : 38));
    const tip = pointAt(line, end);
    put('turn', [
      ...lineOf(slice(line, Math.max(0, at - (highway ? 90 : 38)), end)),
      { type: 'Feature', properties: { bearing: tip.bearing }, geometry: { type: 'Point', coordinates: [tip.lng, tip.lat] } },
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, path, epoch, turnKey]);
  useEffect(() => {
    if (!map) return;
    const line: Line | null = path && along ? { path, along } : null;
    put(
      'lights',
      line
        ? lights.map(({ at, n, turn }) => {
            const p = pointAt(line, at);
            return { type: 'Feature', properties: { n, turn }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] } };
          })
        : [],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, path, epoch, lightKey]);

  /* 見える範囲を合わせる。候補が出た直後は全体を、選んだ後はその道のりを映す。 */
  const shownPins = useRef('');
  const fitted = useRef('');
  useEffect(() => {
    if (!map || !selected || driving) {
      fitted.current = '';
      return;
    }
    const subject = `${selectedKey} ${pinKey} ${!!path}`;
    // 「現在地に戻る」を押した後は、音楽などの画面を開け閉めしても車を追い続ける
    if (subject === fitted.current && latest.current.follow) return;
    const overview = compact && pins.length > 1 && shownPins.current !== pinKey;
    const timer = setTimeout(() => {
      const points: LatLng[] = overview ? [...pins] : [selected, ...(path ?? [])];
      const here = getGeo().fix;
      if (here) points.push(here);
      const [lngs, lats] = [points.map((p) => p.lng), points.map((p) => p.lat)];
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const side = Math.min(48, w * 0.12);
      map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], {
        padding: { top: Math.min(64, h * 0.24), bottom: Math.min(compact ? 36 : 76, h * 0.2), left: side, right: side },
        absolutePadding: true, // 車を下に寄せていた余白を残さない
        maxZoom: 16,
        bearing: 0,
        pitch: 0,
        duration: 700,
      });
      onFollow(false);
      fitted.current = subject;
      if (overview && path) shownPins.current = pinKey;
    }, 80); // 地図の大きさが変わり終わるのを待つ
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 行き先や表示の大きさが変わったときだけ
  }, [map, selectedKey, pinKey, !!path, compact, driving]);

  return (
    <>
      <div className="map-host" ref={host} />
      <p className="map-credit">
        {CREDIT.map(({ label, href }) => (
          <a key={href} href={href} target="_blank" rel="noopener">
            {label}
          </a>
        ))}
      </p>
    </>
  );
}
