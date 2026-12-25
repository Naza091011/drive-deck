import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ask, chat, resetChat, stopAsking, warmUpClaude, type Entry, type Part } from '../lib/chat';
import { buildAppPrompt, claudeAppUrl } from '../lib/claude-app';
import { formatDistance, formatDuration } from '../lib/format';
import { useGeo } from '../lib/geo';
import { useSettings } from '../lib/settings';
import { useStore } from '../lib/store';
import { showToast } from '../lib/toast';
import { isSame, select, useTrip, type Destination } from '../lib/trip';
import { ChevronDownIcon, ChevronUpIcon, DotStar, SendIcon, StopIcon } from './Icons';
import { LocationButton } from './Location';
import { NavButton } from './NavButton';

const SUGGESTIONS = [
  'おすすめのドライブ先を教えて',
  '1時間以内で海が見える所は？',
  '夜景がきれいな所に行きたい',
  '近くでおいしいお昼ごはん',
  '休憩できる道の駅を探して',
];

export function ClaudeBar({ onOpen }: { onOpen(): void }) {
  const { entries, busy } = useStore(chat);
  return (
    <button type="button" className="claude-bar" onClick={onOpen}>
      <ChevronUpIcon />
      <DotStar className={busy ? 'is-thinking' : undefined} />
      <strong>Claudeに聞く</strong>
      <span>{busy ? '考えています' : (entries.at(-1)?.question ?? 'おすすめのドライブ先は？')}</span>
    </button>
  );
}

export function ClaudePanel(props: { onClose(): void; onSetup(): void; onLocationHelp(): void }) {
  const { onClose, onSetup, onLocationHelp } = props;
  const { anthropicKey } = useSettings();
  const { entries, busy } = useStore(chat);
  const [text, setText] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const inApp = anthropicKey !== '';
  useGeo(); // 現在地が変わったら、Claude アプリへのリンクも作り直す

  useEffect(() => {
    if (inApp) warmUpClaude();
  }, [inApp]);

  // 新しい質問を上端に置き、答えはその下に伸ばす。カードが出ても画面が動かないので押し間違えない。
  const latest = entries.at(-1)?.id;
  useEffect(() => {
    const element = body.current?.querySelector(`[data-entry="${latest}"]`);
    element?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [latest]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const question = text.trim();
    if (!question || busy) return;
    if (inApp) void ask(question);
    else openClaudeApp(question);
    setText('');
    (document.activeElement as HTMLElement | null)?.blur();
  };

  return (
    <section className="card claude" aria-label="Claude">
      <header>
        <button type="button" className="claude-close" onClick={onClose} aria-label="閉じる">
          <ChevronDownIcon />
          <DotStar className={busy ? 'is-thinking' : undefined} />
          <strong>Claude</strong>
        </button>
        {entries.length > 0 && (
          <button type="button" className="text-button" onClick={resetChat}>
            新しい相談
          </button>
        )}
      </header>

      <div className="claude-body" ref={body}>
        {entries.length === 0 ? (
          <div className="suggestions">
            <h2>どこへ行きますか？</h2>
            {!inApp && (
              <p className="hint">
                Claudeのアプリが開きます。この画面で答えてほしいときは
                <button type="button" className="text-button" onClick={onSetup}>
                  APIキーを設定
                </button>
              </p>
            )}
            <LocationButton onHelp={onLocationHelp} />
            {SUGGESTIONS.map((s) =>
              inApp ? (
                <button type="button" key={s} onClick={() => void ask(s)}>
                  {s}
                </button>
              ) : (
                <AppLink key={s} question={s} />
              ),
            )}
          </div>
        ) : (
          entries.map((entry) => <EntryView key={entry.id} entry={entry} onSetup={onSetup} />)
        )}
      </div>

      <form onSubmit={submit}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="聞きたいことを入力（音声入力もOK）"
          enterKeyHint="send"
          aria-label="Claudeへの質問"
        />
        {busy ? (
          <button type="button" className="send" onClick={stopAsking} aria-label="止める">
            <StopIcon />
          </button>
        ) : (
          <button type="submit" className="send" disabled={!text.trim()} aria-label="送る">
            <SendIcon />
          </button>
        )}
      </form>
    </section>
  );
}

function copyPrompt(prompt: string): void {
  navigator.clipboard?.writeText(prompt).then(
    () => showToast({ message: '質問をコピーしました。Claudeに入っていなければ貼り付けてください。' }, 10_000),
    () => {},
  );
}

function openClaudeApp(question: string): void {
  const prompt = buildAppPrompt(question);
  copyPrompt(prompt);
  window.open(claudeAppUrl(prompt), '_blank', 'noopener');
}

function AppLink({ question }: { question: string }) {
  const prompt = buildAppPrompt(question);
  return (
    <a href={claudeAppUrl(prompt)} target="_blank" rel="noopener" onClick={() => copyPrompt(prompt)}>
      {question}
    </a>
  );
}

function EntryView({ entry, onSetup }: { entry: Entry; onSetup(): void }) {
  return (
    <article className="entry" data-entry={entry.id}>
      <p className="question">{entry.question}</p>
      {entry.parts.map((part, i) => (
        <PartView key={i} part={part} />
      ))}
      {entry.status && (
        <p className="status" role="status">
          <DotStar className="is-thinking" />
          {entry.status}
        </p>
      )}
      {entry.error && (
        <p className="error" role="alert">
          {entry.error}
          {entry.needsSetup && (
            <button type="button" className="text-button" onClick={onSetup}>
              設定を開く
            </button>
          )}
          <button type="button" className="text-button" onClick={() => void ask(entry.question)}>
            もう一度
          </button>
        </p>
      )}
    </article>
  );
}

function PartView({ part }: { part: Part }) {
  if (part.type === 'text') return part.text.trim() ? <p className="answer">{part.text.trim()}</p> : null;
  if (part.type === 'sources') {
    return (
      <p className="sources">
        出典:{' '}
        {part.sources.slice(0, 3).map((s) => (
          <a key={s.url} href={s.url} target="_blank" rel="noopener">
            {s.title}
          </a>
        ))}
      </p>
    );
  }
  return (
    <ol className="places">
      {part.places.map((place, i) => (
        <PlaceRow key={`${place.placeId}-${i}`} place={place} number={part.places.length > 1 ? i + 1 : null} />
      ))}
    </ol>
  );
}

function PlaceRow({ place, number }: { place: Destination; number: number | null }) {
  const { selected, candidates } = useTrip();
  const { fix } = useGeo();
  const { route } = candidates.find((c) => isSame(c, place)) ?? place;
  return (
    <li className={isSame(place, selected) ? 'place place--selected' : 'place'}>
      <button type="button" className="place-main" onClick={() => select(place)}>
        <span className="place-name">
          {number && <b>{number}</b>}
          <strong>{place.name}</strong>
        </span>
        <span className="place-time">
          {route ? (
            <>
              <em>{formatDuration(route.durationMs)}</em> {formatDistance(route.distanceM)}
            </>
          ) : route === null || !fix ? (
            '所要時間は不明'
          ) : (
            '所要時間を計算中…'
          )}
          {place.category && ` ・ ${place.category}`}
        </span>
        {place.reason && <span className="place-reason">{place.reason}</span>}
      </button>
      <NavButton target={place} small />
    </li>
  );
}
