import { useState, type FormEvent } from 'react';
import { formatDistance } from '../lib/format';
import { distanceM, useGeo, type Fix } from '../lib/geo';
import { kindOf, labelAt, putLabel, removeLabel, tidyName, useLabels } from '../lib/labels';
import { UNNAMED, type Place } from '../lib/places';
import { hideToast, showToast } from '../lib/toast';
import { renameDestination } from '../lib/trip';
import { CloseIcon, LabelIcon } from './Icons';

/** ラベルを付ける場所。いまいる場所に付けるときは、位置のずれ（m）も渡す。 */
export type LabelTarget = Place & { accuracy?: number };

/** 押した時点の場所。名前を打っている間に車が動いても変わらない。 */
export const placeHere = ({ lat, lng, accuracy }: Fix): LabelTarget => ({ name: '現在地', lat, lng, accuracy });

/** 位置のずれがこれより大きいときは、違う場所に付くかもしれないと伝える */
const ROUGH_M = 25;
const UNDO_MS = 8_000;

/** 場所に名前（ラベル）を付ける。もう付いていれば、名前を直すか消す。 */
export function LabelSheet({ place, onClose }: { place: LabelTarget; onClose(): void }) {
  const labels = useLabels();
  const { fix } = useGeo();
  const old = labelAt(labels, place);
  const [name, setName] = useState(old?.name ?? '');
  const title = old ? 'ラベルを直す' : 'ラベルを付ける';
  const here = place.accuracy !== undefined;
  const error = place.accuracy ?? 0;
  const known = !here && place.name !== UNNAMED;
  const choices = ['自宅', '職場', ...(known ? [place.name] : [])].filter((choice) => choice !== old?.name);

  const finish = (message: string, undo: () => void) => {
    showToast({ message, action: { label: '元に戻す', onClick: () => (undo(), hideToast()) } }, UNDO_MS);
    onClose();
  };
  const save = (text: string) => {
    const next = tidyName(text);
    if (!next) return;
    if (next === old?.name) return onClose();
    const undo = putLabel(place, next);
    renameDestination(place, next);
    finish(old ? `「${next}」に直しました` : `「${next}」を付けました`, () => {
      undo();
      renameDestination(place, place.name);
    });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save(name);
  };

  return (
    <div className="sheet" role="dialog" aria-label={title}>
      <header className="sheet-head">
        <h1>{title}</h1>
        <button type="button" className="round" onClick={onClose} aria-label="閉じる">
          <CloseIcon />
        </button>
      </header>
      <div className="sheet-body naming">
        <form className="key-field" onSubmit={submit}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="名前（友達の家 など）"
            aria-label="ラベルの名前"
            enterKeyHint="done"
            maxLength={40}
            autoFocus={!old}
            autoComplete="off"
            autoCorrect="off"
          />
          <button type="submit" className="primary" disabled={!tidyName(name)}>
            保存
          </button>
        </form>
        <div className="quick quick--labels">
          {choices.map((choice) => {
            const kind = kindOf(choice);
            return (
              <button type="button" key={choice} onClick={() => save(choice)}>
                <LabelIcon of={{ kind }} />
                <span>
                  <b>{choice}</b>
                  {kind && labels.some((l) => l.kind === kind) && <small>ここに変える</small>}
                </span>
              </button>
            );
          })}
        </div>
        <p className="naming-place">
          <b>{old ? old.name : place.name}</b>
          {place.address && <span>{place.address}</span>}
          {!here && fix && <span>ここから {formatDistance(distanceM(fix, place))}</span>}
          {error > ROUGH_M && (
            <span>約{Math.round(error / 10) * 10}mずれているかもしれません。違っていたら、地図でその場所を押して付けてください。</span>
          )}
        </p>
        {old && (
          <button type="button" className="ghost" onClick={() => finish(`「${old.name}」を消しました`, removeLabel(old))}>
            このラベルを消す
          </button>
        )}
      </div>
    </div>
  );
}
