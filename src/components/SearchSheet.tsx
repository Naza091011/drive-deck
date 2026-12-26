import { useState, type FormEvent } from 'react';
import { formatDistance } from '../lib/format';
import { distanceM, useGeo } from '../lib/geo';
import { placeKey, searchPlaces, type Place } from '../lib/places';
import { useSettings } from '../lib/settings';
import { select } from '../lib/trip';
import { CloseIcon, SearchIcon } from './Icons';

const QUICK = ['ガソリンスタンド', '駐車場', 'コンビニ', '道の駅', 'カフェ', 'ラーメン', '温泉', 'EV充電'];

type Result = { kind: 'idle' } | { kind: 'searching' } | { kind: 'done'; places: Place[] } | { kind: 'failed' };

export function SearchSheet({ onClose }: { onClose(): void }) {
  const { fix } = useGeo();
  const { engine } = useSettings();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<Result>({ kind: 'idle' });

  const run = async (text: string) => {
    if (!text.trim()) return;
    setQuery(text);
    setResult({ kind: 'searching' });
    try {
      setResult({ kind: 'done', places: await searchPlaces(text.trim(), fix, 10) });
    } catch (error) {
      console.warn('検索に失敗', error);
      setResult({ kind: 'failed' });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    void run(query);
  };

  return (
    <div className="sheet" role="dialog" aria-label="場所を検索">
      <form className="search-form" onSubmit={submit} role="search">
        <SearchIcon />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="場所・住所・店の名前"
          enterKeyHint="search"
          autoFocus
          aria-label="検索語"
        />
        <button type="button" className="round" onClick={onClose} aria-label="閉じる">
          <CloseIcon />
        </button>
      </form>

      <div className="sheet-body">
        {result.kind === 'idle' && (
          <div className="quick">
            {QUICK.map((q) => (
              <button type="button" key={q} onClick={() => void run(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        {result.kind === 'searching' && <p className="status">探しています…</p>}
        {result.kind === 'failed' && (
          <p className="error">
            {engine === 'google'
              ? '検索できませんでした。電波か、Googleのキーの1日の上限を確認してください。'
              : '検索できませんでした。混み合っているか、電波が弱いようです。'}
            <button type="button" className="text-button" onClick={() => void run(query)}>
              もう一度
            </button>
          </p>
        )}
        {result.kind === 'done' && result.places.length === 0 && <p className="status">見つかりませんでした。別の言葉で試してください。</p>}
        {result.kind === 'done' && (
          <ul className="results">
            {result.places.map((place) => (
              <li key={placeKey(place)}>
                <button
                  type="button"
                  onClick={() => {
                    select(place);
                    onClose();
                  }}
                >
                  <strong>{place.name}</strong>
                  <span>
                    {fix && <b>{formatDistance(distanceM(fix, place))}</b>}
                    {[place.category, place.rating && `★${place.rating.toFixed(1)}`].filter(Boolean).join(' ・ ')}
                  </span>
                  {place.address && <small>{place.address}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {engine === 'osm' && (
          <p className="hint search-hint">
            {result.kind !== 'searching' && '店や施設の名前、「箱根 カフェ」のような地名と種類、番地までの住所で探せます。'}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
              © OpenStreetMap contributors
            </a>
          </p>
        )}
      </div>
    </div>
  );
}
