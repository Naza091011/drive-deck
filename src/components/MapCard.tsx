import { useEffect, useState, type ComponentType } from 'react';
import { detour } from '../lib/detour';
import { isInstalled, isIOS, useNow } from '../lib/device';
import { remaining, useDrive } from '../lib/drive';
import { formatClock, formatDistance, formatDuration } from '../lib/format';
import { shareLeft, startGeo, useGeo } from '../lib/geo';
import { mapsStatus } from '../lib/google';
import { useSettings } from '../lib/settings';
import { storage, useStore } from '../lib/store';
import { keepRouteFresh, stopDriving, useTrip } from '../lib/trip';
import { GoogleMap } from './GoogleMap';
import { LocateIcon, SearchIcon } from './Icons';
import { LocationButton } from './Location';

/** 2種類の地図（OsmMap・GoogleMap）に共通の受け口 */
export interface MapViewProps {
  /** Claude や音楽の画面を開いている間は、地図が小さくなる */
  compact: boolean;
  /** 車を追うか。指で動かしたら onFollow(false) を呼ぶ。 */
  follow: boolean;
  onFollow(follow: boolean): void;
  /** 「現在地に戻る」を押した回数 */
  recenter: number;
  onReady(): void;
  /** 電波が弱く、地図の絵が何も出ていない */
  onBlank(blank: boolean): void;
  /** この端末では地図を描けない */
  onFail(): void;
}

/** 案内中に地図を動かしても、触らずにこれだけたてば車に戻る */
const RETURN_MS = 12_000;

interface Props {
  compact: boolean;
  onSearch(): void;
  onSettings(): void;
  onLocationHelp(): void;
}

export function MapCard({ compact, onSearch, onSettings, onLocationHelp }: Props) {
  const { engine, googleKey } = useSettings();
  const googleStatus = useStore(mapsStatus);
  const { status: geoStatus, fix } = useGeo();
  const { selected, drivingSince } = useTrip();
  const driving = drivingSince !== null;
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [blank, setBlank] = useState(false);
  const [{ follow }, setFollow] = useState({ follow: true, at: 0 });
  const [recenter, setRecenter] = useState(0);
  const OsmMap = useOsmMap(engine === 'osm', () => setState('failed'));

  // eslint-disable-next-line react-hooks/exhaustive-deps -- 位置が届くたび
  useEffect(keepRouteFresh, [fix]);

  const back = () => {
    setFollow({ follow: true, at: Date.now() });
    setRecenter((n) => n + 1);
  };
  const onFollow = (next: boolean) => setFollow({ follow: next, at: Date.now() });

  /* ナビの始まりと終わり */
  useEffect(() => setFollow({ follow: driving || !selected, at: Date.now() }), [driving, !selected]);

  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (follow || !driving) return;
    const timer = setTimeout(back, RETURN_MS);
    return () => clearTimeout(timer);
  }, [follow, driving, waiting]);

  const locate = () => {
    if (geoStatus === 'denied') onLocationHelp();
    else if (geoStatus === 'off' || geoStatus === 'unavailable') startGeo(onLocationHelp);
    back();
  };

  const view: MapViewProps = {
    compact,
    follow,
    onFollow,
    recenter,
    onReady: () => setState('ready'),
    onBlank: setBlank,
    onFail: () => setState('failed'),
  };
  const needsKey = engine === 'google' && !googleKey;

  return (
    <section className="map-card" aria-label="地図" onPointerDown={() => setWaiting((n) => n + 1)}>
      {engine === 'google' ? !needsKey && <GoogleMap {...view} /> : OsmMap && <OsmMap {...view} />}

      {needsKey ? (
        <MapMessage
          title="Googleのキーが必要です"
          body="Googleマップで表示するには、無料のキーを一度だけ設定します。"
          action="設定する"
          onAction={onSettings}
        />
      ) : engine === 'google' && googleStatus === 'bad-key' ? (
        <MapMessage
          title="Googleのキーが使えません"
          body="キーのコピー漏れか、地図の利用が有効になっていない可能性があります。"
          action="設定を開く"
          onAction={onSettings}
        />
      ) : state === 'failed' || (engine === 'google' && googleStatus === 'offline' && state === 'loading') ? (
        <MapMessage title="地図を読み込めません" body="電波の良い所で、もう一度お試しください。" action="もう一度" onAction={() => location.reload()} />
      ) : blank ? (
        <p className="map-loading">電波が弱いため、地図を表示できません</p>
      ) : state === 'loading' ? (
        <p className="map-loading">地図を読み込んでいます…</p>
      ) : (
        !selected && !compact && <InstallHint />
      )}

      {!needsKey && !compact && (
        <>
          <div className="map-tools">
            <DetourButton />
            {selected && (
              <button type="button" className="round" onClick={onSearch} aria-label="場所を検索">
                <SearchIcon />
              </button>
            )}
            <button type="button" className={follow && fix ? 'round round--on' : 'round'} onClick={locate} aria-label="現在地に戻る">
              <LocateIcon />
            </button>
          </div>
          <footer className="map-bottom">
            {geoStatus === 'searching' && <span className="gps">GPSを探しています…</span>}
            <LocationButton onAsk={() => setFollow({ follow: true, at: Date.now() })} onHelp={onLocationHelp} />
            {driving && <EtaStrip />}
          </footer>
        </>
      )}
    </section>
  );
}

/** OpenStreetMap の地図の部品は大きいので、選ばれているときだけ読み込む。 */
function useOsmMap(enabled: boolean, onFail: () => void) {
  const [view, setView] = useState<ComponentType<MapViewProps> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    import('./OsmMap').then(
      (module) => current && setView(() => module.default),
      (error: unknown) => {
        console.warn('地図の部品を読み込めません', error);
        if (current) onFail();
      },
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return view;
}

/** 案内中に、この先の道を避けて別の道に変える。 */
function DetourButton() {
  const drive = useDrive();
  const [busy, setBusy] = useState(false);
  if (!drive || drive.arrived) return null;
  return (
    <button
      type="button"
      className="round detour"
      disabled={busy || drive.searching}
      aria-busy={busy}
      onClick={() => {
        setBusy(true);
        void detour().finally(() => setBusy(false));
      }}
    >
      迂回
    </button>
  );
}

/** 案内中の到着予想。Google のルートでは、最後に計算した到着時刻に向けて減らしていく。 */
function EtaStrip() {
  const { selected } = useTrip();
  const drive = useDrive();
  const { fix } = useGeo();
  const now = useNow(15_000);
  const route = selected?.route;
  if (drive?.arrived) return null; // 上の「終わる」で終える
  let left: { distanceM: number; durationMs: number } | null = null;
  if (drive) left = remaining(drive);
  else if (route && !route.guide) {
    const share = fix ? shareLeft(route.path, fix) : 1;
    left = { distanceM: route.distanceM * share, durationMs: Math.max(0, route.at + route.durationMs - now) };
  }
  return (
    <div className="eta">
      {left && (
        <p>
          <b>{formatClock(new Date(now + left.durationMs))}</b>
          <span>到着</span>
          <span className="eta-time">{formatDuration(left.durationMs)}</span>
          <span>{formatDistance(left.distanceM)}</span>
        </p>
      )}
      <button type="button" onClick={stopDriving}>
        終了
      </button>
    </div>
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

const HINT_KEY = 'drive-deck.installHintClosed';

/** Safari で開いた人に、ホーム画面への追加を勧める。 */
function InstallHint() {
  const [closed, setClosed] = useState(() => storage.read<boolean>(HINT_KEY) === true);
  if (!isIOS || isInstalled || closed) return null;
  return (
    <div className="map-message">
      <h2>まずホーム画面に追加</h2>
      <ol>
        <li>Safariの共有ボタン（□に↑）を押す。見当たらなければ右下の「…」→「共有」</li>
        <li>「ホーム画面に追加」→「追加」。見当たらなければ「その他」の中</li>
        <li>できたアイコンから開き直す</li>
      </ol>
      <p>設定はSafariと共有されないので、アイコンから開いて始めてください。</p>
      <button
        type="button"
        className="ghost"
        onClick={() => {
          storage.write(HINT_KEY, true);
          setClosed(true);
        }}
      >
        Safariのまま使う
      </button>
    </div>
  );
}
