import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { formatDistance } from '../lib/format';
import { distanceM, getGeo, useGeo } from '../lib/geo';
import { arrange, findLabels, useLabels, type Label } from '../lib/labels';
import { placeKey, prepareSearch, searchPlaces, suggestPlaces, type Place } from '../lib/places';
import { useSettings } from '../lib/settings';
import { select } from '../lib/trip';
import { CloseIcon, LabelIcon, SearchIcon, TagIcon } from './Icons';
import { placeHere, type LabelTarget } from './LabelSheet';

const QUICK = ['ガソリンスタンド', '駐車場', 'コンビニ', '道の駅', 'カフェ', 'ラーメン', '温泉', 'トイレ'];
/** 最初の画面に並べるラベルの数。残りは「すべてのラベル」で開く。 */
const FIRST = 6;
/** 打つ手が止まってから候補を探すまで */
const PAUSE_MS = 120;

type Result =
  | { kind: 'idle' | 'labels' | 'failed' }
  /** typing = 打っている間の候補 / searching = 先に見つかったもの */
  | { kind: 'typing' | 'searching' | 'done'; places: Place[] };

interface Props {
  onClose(): void;
  onLabel(place: LabelTarget): void;
  onImport(): void;
}

export function SearchSheet({ onClose, onLabel, onImport }: Props) {
  const { fix } = useGeo();
  const { engine } = useSettings();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<Result>({ kind: 'idle' });
  const saved = useLabels();
  // 押そうとしたときに入れ替わらないよう、開いた場所からの近い順のままにする
  const labels = useMemo(() => arrange(saved, getGeo().fix), [saved]);
  const found = query.trim() ? findLabels(labels, query) : result.kind === 'labels' ? labels : [];
  const first = labels.length > FIRST ? labels.slice(0, FIRST - 1) : labels;
  const places = 'places' in result ? result.places : [];

  useEffect(prepareSearch, []);

  /** 最後に頼んだものだけを出す。前の言葉の答えが、あとから届くことがある。 */
  const turn = useRef(0);
  const begin = () => {
    const mine = ++turn.current;
    return (next: Result) => {
      if (mine === turn.current) setResult(next);
    };
  };

  const type = (text: string) => {
    setQuery(text);
    if (engine === 'google') return;
    const show = begin();
    if (!text.trim()) return show({ kind: 'idle' });
    const mine = turn.current;
    setTimeout(() => {
      if (mine !== turn.current) return;
      suggestPlaces(text, getGeo().fix, 10).then(
        (places) => show({ kind: 'typing', places }),
        (error) => console.warn('候補を出せません', error),
      );
    }, PAUSE_MS);
  };

  const run = async (text: string) => {
    if (!text.trim()) return;
    const show = begin();
    setQuery(text);
    show({ kind: 'searching', places: [] });
    try {
      show({ kind: 'done', places: await searchPlaces(text.trim(), fix, 10, (places) => show({ kind: 'searching', places })) });
    } catch (error) {
      console.warn('検索に失敗', error);
      show({ kind: 'failed' });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    void run(query);
  };

  const choose = (place: Place) => {
    select(place);
    onClose();
  };
  const row = (place: Place, label?: Label) => (
    <li key={`${place.name} ${placeKey(place)}`}>
      <button type="button" onClick={() => choose(place)}>
        <strong>
          {label && <LabelIcon of={label} />}
          {place.name}
        </strong>
        <span>
          {fix && <b>{formatDistance(distanceM(fix, place))}</b>}
          {[place.category, place.rating && `★${place.rating.toFixed(1)}`].filter(Boolean).join(' ・ ')}
          {place.address && <small>{place.address}</small>}
        </span>
      </button>
    </li>
  );

  return (
    <div className="sheet" role="dialog" aria-label="場所を検索">
      <form className="search-form" onSubmit={submit} role="search">
        <SearchIcon />
        <input
          type="search"
          value={query}
          onChange={(e) => type(e.target.value)}
          placeholder="場所・住所・店の名前"
          enterKeyHint="search"
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          aria-label="検索語"
        />
        <button type="button" className="round" onClick={onClose} aria-label="閉じる">
          <CloseIcon />
        </button>
      </form>

      <div className="sheet-body">
        {found.length > 0 && (
          <ul className="results" aria-label="ラベル">
            {found.map((label) => row(label, label))}
          </ul>
        )}
        {result.kind === 'idle' && found.length === 0 && (labels.length > 0 || fix) && (
          <div className="quick quick--labels">
            {first.map((label) => (
              <button type="button" key={`${label.name} ${placeKey(label)}`} onClick={() => choose(label)}>
                <LabelIcon of={label} />
                <span>
                  <b>{label.name}</b>
                  {fix && <small>{formatDistance(distanceM(fix, label))}</small>}
                </span>
              </button>
            ))}
            {labels.length > first.length && (
              <button type="button" onClick={() => setResult({ kind: 'labels' })}>
                すべてのラベル（{labels.length}）
              </button>
            )}
            {fix && (
              <button
                type="button"
                className="quick-add"
                onClick={() => {
                  onClose();
                  onLabel(placeHere(fix));
                }}
              >
                <TagIcon of={undefined} />
                現在地にラベルを付ける
              </button>
            )}
          </div>
        )}
        {result.kind === 'idle' && (
          <div className="quick">
            {QUICK.map((q) => (
              <button type="button" key={q} onClick={() => void run(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        {places.length > 0 && (
          <ul className="results" aria-label={result.kind === 'typing' ? '候補' : '見つかった場所'}>
            {places.map((place) => row(place))}
          </ul>
        )}
        {result.kind === 'typing' && (
          <button type="button" className="text-button more" onClick={() => void run(query)}>
            「{query.trim()}」をもっと探す
          </button>
        )}
        {result.kind === 'searching' && <p className="status">{places.length > 0 ? 'ほかにも探しています…' : '探しています…'}</p>}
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
        {result.kind === 'done' && places.length === 0 && found.length === 0 && <p className="status">見つかりませんでした。別の言葉で試してください。</p>}
        {labels.length === 0 && result.kind === 'idle' && (
          <button type="button" className="text-button" onClick={onImport}>
            Googleマップのラベルを取り込む
          </button>
        )}
        {engine === 'osm' && (
          <p className="hint search-hint">
            {result.kind === 'idle' && <span>店や施設の名前、「箱根 カフェ」のような地名と種類、番地までの住所で探せます。</span>}
            <span>閉店した店や、場所が少しずれている店もあります。</span>
            <span className="credits">
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
                © OpenStreetMap contributors
              </a>
              <a href="./places/LICENSE.txt" target="_blank" rel="noopener">
                Overture Maps・Geolonia ほか
              </a>
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
