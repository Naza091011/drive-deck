import { useEffect, useRef, useState } from 'react';
import { getGeo, lastKnownPosition, useGeo, type LatLng } from '../lib/geo';
import { loadMaps, lookupPlace, mapOptions } from '../lib/google';
import { shapeOf, useLabels } from '../lib/labels';
import { addHtmlMarker, type HtmlMarker } from '../lib/marker';
import { WAY } from '../lib/osm/style';
import { placeKey, UNNAMED } from '../lib/places';
import { useTheme } from '../lib/theme';
import { isSame, select, useTrip } from '../lib/trip';
import type { MapViewProps } from './MapCard';

const TOKYO: LatLng = { lat: 35.6812, lng: 139.7671 };
const ZOOM = 15;

function useMap(onTap: (at: LatLng, placeId: string | null) => void, onDrag: () => void) {
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const theme = useTheme();
  const handlers = useRef({ onTap, onDrag });
  handlers.current = { onTap, onDrag };

  useEffect(() => {
    if (map) return;
    let done = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = 2_000;
    const create = () => {
      clearTimeout(retry);
      loadMaps()
        .then(() => {
          if (done || !host.current) return;
          done = true;
          const instance = new google.maps.Map(host.current, {
            ...mapOptions(theme),
            center: getGeo().fix ?? lastKnownPosition() ?? TOKYO,
            zoom: ZOOM,
            disableDefaultUI: true,
            keyboardShortcuts: false,
            gestureHandling: 'greedy',
          });
          instance.addListener('dragstart', () => handlers.current.onDrag());
          instance.addListener('click', (event: google.maps.MapMouseEvent | google.maps.IconMouseEvent) => {
            event.stop(); // 施設アイコンの標準の吹き出しは出さない
            if (event.latLng) {
              handlers.current.onTap(event.latLng.toJSON(), 'placeId' in event ? event.placeId : null);
            }
          });
          setMap(instance);
        })
        .catch(() => {
          if (done) return;
          // 電波が戻った直後はまだつながらないことがあるので、つながるまで間隔を空けて試す
          retry = setTimeout(create, wait);
          wait = Math.min(wait * 2, 30_000);
        });
    };
    create();
    window.addEventListener('online', create);
    return () => {
      done = true;
      clearTimeout(retry);
      window.removeEventListener('online', create);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 色は作るときに決まる。昼夜が変わっても作り直さない（1日の回数に限りがある）
  }, [map]);

  return { host, map };
}

/** Google マップ。地図・検索・ルートをすべて Google のものにする。 */
export function GoogleMap({ compact, follow, onFollow, recenter, onReady }: MapViewProps) {
  const { fix } = useGeo();
  const { selected, candidates, drivingSince } = useTrip();
  const theme = useTheme();
  const driving = drivingSince !== null;

  const { host, map } = useMap(
    (at, placeId) => {
      if (compact || driving) return;
      select({ ...at, placeId: placeId ?? undefined, name: placeId ? '読み込み中…' : UNNAMED });
      if (placeId) void lookupPlace(placeId, at).then(select);
    },
    () => onFollow(false),
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 地図ができた瞬間だけ
  useEffect(() => void (map && onReady()), [map]);

  /* 現在地 */
  const me = useRef<{ marker: HtmlMarker; element: HTMLElement } | null>(null);
  useEffect(() => {
    if (!map || !fix) return;
    if (!me.current) {
      const element = document.createElement('div');
      element.className = 'me';
      element.innerHTML = '<i></i>';
      me.current = { element, marker: addHtmlMarker(map, element, fix) };
      if (follow) map.setCenter(fix);
    } else {
      me.current.marker.move(fix);
      if (follow) map.panTo(fix);
    }
    const { element } = me.current;
    element.classList.toggle('me--moving', fix.heading !== null);
    if (fix.heading !== null) element.style.setProperty('--heading', `${fix.heading}deg`);
  }, [map, fix, follow]);

  /* 「現在地に戻る」と、ナビを始めたとき */
  useEffect(() => {
    const here = getGeo().fix;
    if (!map || !here || (recenter === 0 && !drivingSince)) return;
    map.setZoom(ZOOM);
    map.panTo(here);
  }, [map, recenter, drivingSince]);

  /* 行き先のピン */
  const pins = candidates.length > 0 ? candidates : selected ? [selected] : [];
  const pinKey = pins.map(placeKey).join('|');
  const selectedKey = selected ? placeKey(selected) : '';
  useEffect(() => {
    if (!map) return;
    const markers = pins.map((place, i) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = isSame(place, selected) ? 'pin pin--selected' : 'pin';
      element.innerHTML = '<b></b>';
      element.querySelector('b')!.textContent = pins.length > 1 ? String(i + 1) : '';
      element.setAttribute('aria-label', place.name);
      element.addEventListener('click', () => select(place));
      return addHtmlMarker(map, element, place, { interactive: true });
    });
    return () => markers.forEach((m) => m.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 場所と選択が変わったときだけ作り直す
  }, [map, pinKey, selectedKey]);

  /* 自分で付けたラベル。行き先にしたものは、ピンが立つので出さない。 */
  const labels = useLabels();
  const tappable = useRef(true);
  tappable.current = !compact && !driving;
  useEffect(() => {
    if (!map) return;
    const pinned = pins.map(placeKey);
    const markers = labels
      .filter((label) => !pinned.includes(placeKey(label)))
      .map((label) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'label-mark';
        element.innerHTML = `<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="${shapeOf(label)}"/></svg><span></span>`;
        element.querySelector('span')!.textContent = label.name;
        element.addEventListener('click', () => tappable.current && select(label));
        return addHtmlMarker(map, element, label, { interactive: true });
      });
    // 広く見ているときは名前が重なり合うので、印だけにする
    const hideNames = () => host.current?.classList.toggle('map-host--wide', map.getZoom()! < 13);
    hideNames();
    const listener = map.addListener('zoom_changed', hideNames);
    return () => {
      listener.remove();
      markers.forEach((m) => m.remove());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, labels, pinKey]);

  /* ルートの線 */
  const path = selected?.route?.path;
  const hasPath = !!path?.length;
  useEffect(() => {
    if (!map || !path?.length) return;
    const casing = new google.maps.Polyline({ map, path, clickable: false, strokeColor: '#ffffff', strokeWeight: 12, strokeOpacity: 1, zIndex: 1 });
    const line = new google.maps.Polyline({ map, path, clickable: false, strokeColor: WAY[theme], strokeWeight: 7, strokeOpacity: 1, zIndex: 2 });
    return () => {
      casing.setMap(null);
      line.setMap(null);
    };
  }, [map, path, theme]);

  /* 見える範囲を合わせる。候補が出た直後は全体を、選んだ後はその道のりを映す。走り始めたら車を追う。 */
  const shownPins = useRef('');
  useEffect(() => {
    if (!map || !selected || driving) return;
    const overview = compact && pins.length > 1 && shownPins.current !== pinKey;
    const timer = setTimeout(() => {
      const bounds = new google.maps.LatLngBounds();
      const here = getGeo().fix;
      if (here) bounds.extend(here);
      if (overview) pins.forEach((p) => bounds.extend(p));
      else {
        bounds.extend(selected);
        path?.forEach((p) => bounds.extend(p));
      }
      map.fitBounds(bounds, compact ? 40 : { top: 56, right: 40, bottom: 64, left: 40 });
      onFollow(false);
      if (overview && path) shownPins.current = pinKey;
    }, 80); // 地図の大きさが変わり終わるのを待つ
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 行き先や表示の大きさが変わったときだけ。同じ道のりの計算し直しでは動かさない
  }, [map, selectedKey, pinKey, hasPath, compact, driving]);

  return <div className="map-host map-host--google" ref={host} />;
}
