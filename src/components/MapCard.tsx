import { useEffect, useRef, useState } from 'react';
import { isInstalled, isIOS, useNow } from '../lib/device';
import { formatClock, formatDistance, formatDuration } from '../lib/format';
import { getGeo, lastKnownPosition, shareLeft, startGeo, useGeo, type GeoStatus, type LatLng } from '../lib/geo';
import { loadMaps, lookupPlace, MAP_STYLES, mapsStatus } from '../lib/google';
import { addHtmlMarker, type HtmlMarker } from '../lib/marker';
import { useSettings } from '../lib/settings';
import { useStore } from '../lib/store';
import { clearTrip, destinationId, isSame, keepRouteFresh, select, useTrip } from '../lib/trip';
import { CloseIcon, GearIcon, LocateIcon, SearchIcon } from './Icons';
import { LocationButton } from './Location';
import { NavButton } from './NavButton';

const TOKYO: LatLng = { lat: 35.6812, lng: 139.7671 };
const ZOOM = 15;
const ROUTE_COLOR = '#ff2531';

interface Props {
  /** Claude と話している間は地図が小さくなるので、ピンとルートだけにする */
  compact: boolean;
  onSearch(): void;
  onSettings(): void;
  onLocationHelp(): void;
}

function useMap(enabled: boolean, onTap: (at: LatLng, placeId: string | null) => void, onDrag: () => void) {
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const handlers = useRef({ onTap, onDrag });
  handlers.current = { onTap, onDrag };

  useEffect(() => {
    if (!enabled || map) return;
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
            center: getGeo().fix ?? lastKnownPosition() ?? TOKYO,
            zoom: ZOOM,
            colorScheme: 'DARK',
            styles: MAP_STYLES,
            backgroundColor: '#0c0c0e',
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
  }, [enabled, map]);

  return { host, map };
}

export function MapCard({ compact, onSearch, onSettings, onLocationHelp }: Props) {
  const { googleKey } = useSettings();
  const status = useStore(mapsStatus);
  const { status: geoStatus, fix } = useGeo();
  const located = geoStatus !== 'off' && geoStatus !== 'denied';
  const { selected, candidates, drivingSince } = useTrip();
  const [follow, setFollow] = useState(true);

  const { host, map } = useMap(
    googleKey !== '',
    (at, placeId) => {
      if (compact) return;
      select({ ...at, placeId: placeId ?? undefined, name: placeId ? '読み込み中…' : '地図で選んだ場所' });
      if (placeId) void lookupPlace(placeId, at).then(select);
    },
    () => setFollow(false),
  );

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
    keepRouteFresh();
  }, [map, fix, follow]);

  /* 行き先のピン */
  const pins = candidates.length > 0 ? candidates : selected ? [selected] : [];
  const pinKey = pins.map(destinationId).join('|');
  const selectedId = selected ? destinationId(selected) : '';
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
  }, [map, pinKey, selectedId]);

  /* ルートの線 */
  const path = selected?.route?.path;
  const hasPath = !!path?.length;
  useEffect(() => {
    if (!map || !path?.length) return;
    const casing = new google.maps.Polyline({ map, path, clickable: false, strokeColor: '#000', strokeWeight: 10, strokeOpacity: 0.85, zIndex: 1 });
    const line = new google.maps.Polyline({ map, path, clickable: false, strokeColor: ROUTE_COLOR, strokeWeight: 5, strokeOpacity: 1, zIndex: 2 });
    return () => {
      casing.setMap(null);
      line.setMap(null);
    };
  }, [map, path]);

  /* 見える範囲を合わせる。候補が出た直後は全体を、選んだ後はその道のりを映す。走り始めたら車を追う。 */
  const shownPins = useRef('');
  useEffect(() => {
    if (!map || !selected || drivingSince) return;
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
      map.fitBounds(bounds, compact ? 44 : { top: 96, right: 40, bottom: 120, left: 40 });
      setFollow(false);
      if (overview && path) shownPins.current = pinKey;
    }, 80); // 地図の大きさが変わり終わるのを待つ
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 行き先や表示の大きさが変わったときだけ。同じ道のりの計算し直しでは動かさない
  }, [map, selectedId, pinKey, hasPath, compact]);

  const recenter = () => {
    setFollow(true);
    if (map && fix) {
      map.setZoom(ZOOM);
      map.panTo(fix);
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- ナビを始めた瞬間だけ
  useEffect(() => void (drivingSince && recenter()), [drivingSince]);

  const locate = () => {
    if (geoStatus === 'denied') onLocationHelp();
    else if (geoStatus === 'off' || geoStatus === 'unavailable') startGeo(onLocationHelp);
    recenter();
  };

  const clear = () => {
    clearTrip();
    shownPins.current = '';
    recenter();
  };

  return (
    <section className={compact ? 'card map-card map-card--compact' : 'card map-card'} aria-label="地図">
      <div className="map-host" ref={host} />
      {!googleKey ? (
        <FirstRun onSettings={onSettings} />
      ) : status === 'bad-key' ? (
        <MapMessage
          title="Googleのキーが使えません"
          body="キーのコピー漏れか、地図の利用が有効になっていない可能性があります。"
          action="設定を開く"
          onAction={onSettings}
        />
      ) : status === 'offline' && !map ? (
        <MapMessage title="地図を読み込めません" body="電波が戻ると自動で表示します。" action="もう一度" onAction={() => location.reload()} />
      ) : !map ? (
        <p className="map-loading">地図を読み込んでいます…</p>
      ) : null}

      {!compact && googleKey && (
        <>
          <header className="map-top">
            <div className={selected ? 'target target--set' : 'target'}>
              <button type="button" className="target-main" onClick={onSearch}>
                <i className="dot dot--red" />
                <span>
                  <small>{selected ? '目的地' : '目的地を設定'}</small>
                  <strong>{selected ? selected.name : '地図をタップしてルート検索'}</strong>
                </span>
              </button>
              {selected && (
                <button type="button" className="target-clear" onClick={clear} aria-label="目的地を消す">
                  <CloseIcon />
                </button>
              )}
            </div>
            <GpsBadge status={geoStatus} />
          </header>

          <div className="map-tools">
            <button type="button" className="round" onClick={onSearch} aria-label="場所を検索">
              <SearchIcon />
            </button>
            <button type="button" className="round" onClick={onSettings} aria-label="設定">
              <GearIcon />
            </button>
          </div>

          <footer className="map-bottom">
            {located ? <Eta /> : <LocationButton onAsk={() => setFollow(true)} onHelp={onLocationHelp} />}
            <button
              type="button"
              className={follow && located ? 'round round--on' : 'round'}
              onClick={locate}
              aria-label="現在地に戻る"
            >
              <LocateIcon />
            </button>
            {selected && <NavButton target={selected} again={drivingSince !== null} />}
          </footer>
        </>
      )}
    </section>
  );
}

function Eta() {
  const { selected, drivingSince } = useTrip();
  const { fix } = useGeo();
  const route = selected?.route;
  const now = useNow(15_000, !!route);
  if (selected && route === null) return <p className="eta eta--note">到着時刻は計算できませんでした</p>;
  // 出発前は「いま出たら」の時刻。走り始めたら、最後に計算した到着時刻に向けて減らしていく。
  const left = route && fix && drivingSince ? shareLeft(route.path, fix) : 1;
  const arrival = route ? (drivingSince ? route.at : now) + route.durationMs : 0;
  const [distance, unit] = route ? formatDistance(route.distanceM * left).split(' ') : ['-.-', 'km'];
  return (
    <p className="eta">
      <b>{route ? formatClock(new Date(arrival)) : '--:--'}</b>
      <span>到着</span>
      <b>{distance}</b>
      <span>{unit}</span>
      {route && <em>{formatDuration(arrival - now)}</em>}
    </p>
  );
}

function GpsBadge({ status }: { status: GeoStatus }) {
  const off = status === 'off' || status === 'denied';
  return (
    <span className={status === 'ok' || off ? 'gps' : 'gps gps--searching'} aria-label={off ? '現在地はオフ' : undefined}>
      <i className={off ? 'dot dot--red' : 'dot'} /> GPS
    </span>
  );
}

function MapMessage(props: { title: string; body: string; action: string; onAction(): void }) {
  return (
    <div className="map-message">
      <h2>{props.title}</h2>
      <p>{props.body}</p>
      <button type="button" className="primary" onClick={props.onAction}>
        {props.action}
      </button>
    </div>
  );
}

function FirstRun({ onSettings }: { onSettings(): void }) {
  if (isIOS && !isInstalled) {
    return (
      <div className="map-message">
        <h2>まずホーム画面に追加</h2>
        <ol>
          <li>Safariの共有ボタン（□に↑）を押す。見当たらなければ右下の「…」→「共有」</li>
          <li>「ホーム画面に追加」→「追加」。見当たらなければ「その他」の中</li>
          <li>できたアイコンから開き直す</li>
        </ol>
        <p>設定はSafariと共有されないので、アイコンから開いて始めてください。</p>
        <button type="button" className="ghost" onClick={onSettings}>
          Safariのまま使う
        </button>
      </div>
    );
  }
  return (
    <MapMessage
      title="はじめに"
      body="地図・Spotify・Claudeをつなぎます。どれも一度だけの設定です。"
      action="設定をはじめる"
      onAction={onSettings}
    />
  );
}
