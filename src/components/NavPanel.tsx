import type { ReactNode } from 'react';
import { useDrive, type Drive } from '../lib/drive';
import { useNow } from '../lib/device';
import { formatClock, formatDistance, formatDuration } from '../lib/format';
import { useGeo } from '../lib/geo';
import { labelAt, useLabels } from '../lib/labels';
import { plain, roundDistance } from '../lib/osm/guidance';
import type { Step } from '../lib/osm/route';
import type { Place } from '../lib/places';
import { useSettings } from '../lib/settings';
import { clearTrip, refreshRoute, setTolls, useTrip, type Destination } from '../lib/trip';
import { CloseIcon, GearIcon, SearchIcon, TagIcon } from './Icons';
import { GoogleMapsLink, StartButton } from './NavButton';
import { RoadCards } from './RoadCards';
import { Lanes, TurnIcon } from './TurnIcon';

interface Props {
  /** ほかの画面を開いていて場所が狭い。案内の要点だけにする。 */
  compact: boolean;
  onSearch(): void;
  onSettings(): void;
  onLabel(place: Place): void;
}

/** 画面のいちばん上。行き先を選ぶ → 確かめて出発 → 次の曲がり角の案内、と役目が変わる。 */
export function NavPanel({ compact, onSearch, onSettings, onLabel }: Props) {
  const { selected, drivingSince } = useTrip();
  const { engine } = useSettings();
  const drive = useDrive();

  if (!selected) {
    if (compact) return <Bar />;
    return (
      <header className="nav nav--idle">
        <button type="button" className="search-pill" onClick={onSearch}>
          <SearchIcon />
          <span>行き先を検索</span>
        </button>
        <button type="button" className="nav-gear" onClick={onSettings} aria-label="設定">
          <GearIcon />
        </button>
      </header>
    );
  }
  const preview = { destination: selected, onSearch, onLabel };
  if (!drivingSince) return compact ? <Bar /> : <Preview {...preview} />;
  if (engine === 'google') return <Preview {...preview} driving />;
  if (!drive) return <Waiting destination={selected} />;
  return <Guidance drive={drive} destination={selected} compact={compact} />;
}

/** iPhone の時計の後ろだけを塗る。地図の上だと、白い時計が読めないため。 */
const Bar = () => <div className="nav nav--bar" />;

/* ---------- 出発する前 ---------- */

interface PreviewProps extends Pick<Props, 'onSearch' | 'onLabel'> {
  destination: Destination;
  driving?: boolean;
}

function Preview({ destination, onSearch, onLabel, driving }: PreviewProps) {
  const { engine, tolls } = useSettings();
  const label = labelAt(useLabels(), destination);
  const { fix } = useGeo();
  const { route } = destination;
  const now = useNow(15_000, !!route && !driving);
  const arrival = route && formatClock(new Date(now + route.durationMs));

  return (
    <header className="nav nav--preview">
      <div className="preview-head">
        <button
          type="button"
          className={destination.name.length > 14 ? 'preview-name preview-name--long' : 'preview-name'}
          onClick={onSearch}
          aria-label={`目的地 ${destination.name}`}
        >
          <strong>{destination.name}</strong>
        </button>
        {/* Google で探した場所は、規約で保存できない */}
        {!destination.placeId && (
          <button type="button" className="nav-label" onClick={() => onLabel(destination)} aria-label={label ? 'ラベルを直す' : 'ラベルを付ける'}>
            <TagIcon of={label} />
            ラベル
          </button>
        )}
        <button type="button" className="nav-gear" onClick={clearTrip} aria-label="目的地を消す">
          <CloseIcon />
        </button>
      </div>
      {!driving && (
        <>
          {engine === 'osm' ? (
            <RoadCards destination={destination} />
          ) : (
            <p className="preview-time">
              {route ? (
                <>
                  <b>{formatDuration(route.durationMs)}</b>
                  <span>{formatDistance(route.distanceM)}</span>
                  <span>{arrival} 着</span>
                </>
              ) : route === null ? (
                <span>道のりを計算できませんでした</span>
              ) : (
                <span>{fix ? '道のりを計算しています…' : '現在地がわかると、道のりが出ます'}</span>
              )}
            </p>
          )}
          <div className="preview-actions">
            {engine === 'osm' && (
              <button type="button" className="toggle" role="switch" aria-checked={tolls} onClick={() => void setTolls(!tolls)}>
                <i />
                有料道路
              </button>
            )}
            <StartButton target={destination} />
          </div>
          {engine === 'osm' && (
            <p className="preview-note">
              {arrival && <span>渋滞なしなら{arrival}着</span>}
              <GoogleMapsLink target={destination} />
            </p>
          )}
        </>
      )}
      {driving && <StartButton target={destination} again />}
    </header>
  );
}

/* ---------- 走っている間 ---------- */

function Waiting({ destination }: { destination: Destination }) {
  const { fix, status } = useGeo();
  const { route } = destination;
  const message =
    status === 'off' || status === 'denied'
      ? '現在地をオンにすると、案内が始まります'
      : !fix
        ? '現在地を探しています…'
        : route === null
          ? '道を計算できませんでした。電波が戻ると、やり直します'
          : '道を探しています…';
  return (
    <Banner>
      <p className="cue-message">{message}</p>
      {route === null && fix && (
        <button type="button" className="nav-action" onClick={() => void refreshRoute()}>
          もう一度
        </button>
      )}
    </Banner>
  );
}

function Guidance({ drive, destination, compact }: { drive: Drive; destination: Destination; compact: boolean }) {
  const { cue, arrived, searching, track } = drive;
  if (arrived) {
    return (
      <Banner>
        <p className="cue-message">
          <strong>目的地に着きました</strong>
          {destination.name}
        </p>
        <button type="button" className="nav-action" onClick={clearTrip}>
          終わる
        </button>
      </Banner>
    );
  }
  if (searching || !cue) {
    return (
      <Banner>
        <p className="cue-message">新しい道を探しています…</p>
      </Banner>
    );
  }

  const { step, distance, phrase, then } = cue;
  // まだ道の上にいないうちは、曲がる向きを大きく出さない
  if (!track.joined) {
    return (
      <Banner>
        <p className="cue-message">赤い線の道に出てください</p>
        {!compact && (
          <p className="cue-then">
            そのあと
            <TurnIcon step={step} />
            <span>{plain(phrase)}</span>
          </p>
        )}
      </Banner>
    );
  }

  const [value, unit] = roundDistance(distance);
  const showLanes = !compact && step.lanes && distance < (step.highway ? 1_500 : 500);
  return (
    <header className={compact ? 'nav nav--cue nav--compact' : 'nav nav--cue'}>
      <div className="cue" aria-live="polite">
        <TurnIcon step={step} className="cue-icon" />
        <p className="cue-distance">
          <b>{value}</b>
          {unit}
        </p>
        <p className={plain(phrase).length > 9 ? 'cue-phrase cue-phrase--long' : 'cue-phrase'}>
          {phrase.map((part, i) => (typeof part === 'string' ? part : <b key={i}>{part.strong}</b>))}
        </p>
        <Detail step={step} name={destination.name} />
      </div>
      {showLanes && <Lanes lanes={step.lanes!} turn={step.turn} />}
      {then && !compact && (
        <p className="cue-then">
          そのあと
          <TurnIcon step={then.step} />
          <span>{plain(then.phrase)}</span>
        </p>
      )}
    </header>
  );
}

/** 案内板と見比べるための、交差点・IC・道・方面の名前 */
function Detail({ step, name }: { step: Step; name: string }) {
  if (step.kind === 'arrive') return <p className="cue-detail">{name}</p>;
  const plate = step.crossing ?? step.sign;
  const road = [step.road, step.toward && `${step.toward}方面`].filter(Boolean).join(' ');
  if (!plate && !step.exit && !step.ref && !road) return null;
  return (
    <p className="cue-detail">
      {plate && <b className={step.crossing ? 'plate' : 'plate plate--highway'}>{plate}</b>}
      {step.exit && <b className="plate plate--exit">{step.kind === 'exit' ? `出口 ${step.exit}` : step.exit}</b>}
      {(step.ref || road) && (
        <span>
          {step.ref && <b className="plate plate--ref">{step.ref}</b>}
          {road}
        </span>
      )}
    </p>
  );
}

function Banner({ children }: { children: ReactNode }) {
  return <header className="nav nav--cue nav--message">{children}</header>;
}

