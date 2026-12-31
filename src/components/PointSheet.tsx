import { useState } from 'react';
import { addStop, dropStop } from '../lib/choose';
import type { Stop } from '../lib/osm/tap';
import type { Place } from '../lib/places';
import { select } from '../lib/trip';
import { CloseIcon } from './Icons';

/** 行き先を決めたあとに、地図で押した所 */
export interface Point {
  stop: Stop;
  /** 行き先を変えるときの場所。null = もう通ることにしてある所 */
  place: Place | null;
}

/** 押した所を通るか、行き先をそこに変えるかを選ぶ。 */
export function PointSheet({ point: { place, stop }, onClose }: { point: Point; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const change = (work: Promise<void>) => {
    setBusy(true);
    void work.finally(onClose);
  };
  return (
    <div className="point-sheet" role="dialog" aria-label={stop.name}>
      <strong>{stop.name}</strong>
      <button type="button" className="point-close" onClick={onClose} aria-label="閉じる">
        <CloseIcon />
      </button>
      {busy ? (
        <p>道を計算しています…</p>
      ) : place ? (
        <>
          <button type="button" className="point-main" onClick={() => change(addStop(stop))}>
            ここを通る
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              select(place);
            }}
          >
            ここへ行く
          </button>
        </>
      ) : (
        <button type="button" className="point-main" onClick={() => change(dropStop(stop))}>
          ここは通らない
        </button>
      )}
    </div>
  );
}
