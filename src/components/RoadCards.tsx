import { useEffect } from 'react';
import { addFreeRoad, chooseRoad, roadsToShow } from '../lib/choose';
import { formatDistance, formatDuration } from '../lib/format';
import { useGeo } from '../lib/geo';
import { compareRoads, hasToll, isTapped } from '../lib/osm/choices';
import type { RouteInfo } from '../lib/places';
import { noticeOnce } from '../lib/toast';
import type { Destination } from '../lib/trip';

/** 「1時間30分」の数字だけを大きくする。「12時間30分」のように長いときは、札に収まるように少し小さくする。 */
function Time({ ms }: { ms: number }) {
  const text = formatDuration(ms);
  return <strong className={text.length > 6 ? 'road-long' : undefined}>{text.split(/(\d+)/).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}</strong>;
}

/** 「東京湾岸道路(357号)」が2行になるときは、番号の前で折り返す。 */
function Name({ children }: { children: string }) {
  const [name, number] = children.split(/(?=\()/);
  return (
    <span className="road-name">
      {name}
      {number && <span>{number}</span>}
    </span>
  );
}

/** 押した所を通る道は、その場所の名前で呼ぶ。 */
const through = ({ via = [] }: RouteInfo): string => {
  const stops = via.filter(isTapped).map(({ name }) => name!.replace(/\(.*/, ''));
  return stops.length > 0 ? `${stops.join('・')}経由` : '';
};

/** 出発する前に、2〜3本の道から選ぶ。同じ道を地図にも出す（OsmMap）。 */
export function RoadCards({ destination }: { destination: Destination }) {
  const { fix } = useGeo();
  const { route, freeSearch } = destination;
  const { roads, waiting } = roadsToShow(destination);
  useEffect(() => void addFreeRoad(), [waiting, freeSearch]);
  useEffect(() => {
    if (route) noticeOnce('drive-deck.roadsNoticed', '地図でほかの道を押すと、\nそこを通る道に変えられます');
  }, [!route]);

  if (!route) {
    const message = route === null ? '道を計算できませんでした' : fix ? '道を計算しています…' : '現在地がわかると、道が出ます';
    return <p className={fix ? 'roads-message roads-message--tall' : 'roads-message'}>{message}</p>;
  }
  const looks = compareRoads(roads);
  return (
    <div className="roads" role="radiogroup" aria-label="通る道">
      {roads.map((road, i) => (
        <button key={i} type="button" role="radio" aria-checked={road.path === route.path} className="road" onClick={() => chooseRoad(road)}>
          <Time ms={road.durationMs} />
          <span className="road-length">
            <span>{formatDistance(road.distanceM)}</span>
            {hasToll(road) && <i>有料</i>}
            {road.ferry && <i>フェリー</i>}
          </span>
          <Name>{through(road) || looks[i]!.title}</Name>
        </button>
      ))}
      {waiting && <p className="road road--waiting">有料なしの道を探しています…</p>}
    </div>
  );
}
