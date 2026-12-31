import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { handOver, isInstalled, isIOS } from '../lib/device';
import { getGeo, useGeo } from '../lib/geo';
import { mapsStatus } from '../lib/google';
import {
  arrange,
  backUpLabels,
  EXPORT_PAGE,
  forgetImported,
  importLabels,
  LabelFileError,
  readLabels,
  restoreLabels,
  useBackup,
  useLabels,
  useLabelsDate,
  type LabelFile,
} from '../lib/labels';
import { placeKey } from '../lib/places';
import { cleanKey, updateSettings, useSettings, type Engine } from '../lib/settings';
import {
  canBrowseLibrary,
  finishWithPastedCode,
  hasPendingLogin,
  redirectUri,
  spotifyTokens,
  startSpotifyLogin,
  unlinkSpotify,
} from '../lib/spotify-auth';
import { useStore } from '../lib/store';
import { showToast, showUndo } from '../lib/toast';
import { clearTrip, setTolls } from '../lib/trip';
import { CloseIcon, LabelIcon } from './Icons';
import { placeHere, type LabelTarget } from './LabelSheet';

export type SettingsSection = 'map' | 'labels' | 'spotify' | 'claude';

interface Props {
  /** はじめに開くところ */
  section: SettingsSection | null;
  onClose(): void;
  onLabel(place: LabelTarget): void;
}

export function SettingsSheet({ section, onClose, onLabel }: Props) {
  const settings = useSettings();
  const tokens = useStore(spotifyTokens);
  const maps = useStore(mapsStatus);
  const labels = useLabels();
  const linked = tokens !== null && tokens.clientId === settings.spotifyClientId;
  const needsRelink = linked && !canBrowseLibrary(tokens);
  const google = settings.engine === 'google';
  const body = useRef<HTMLDivElement>(null);
  const uri = redirectUri();

  useEffect(() => {
    if (section) body.current?.querySelector(`#set-${section}`)?.scrollIntoView();
  }, [section]);

  return (
    <div className="sheet" role="dialog" aria-label="設定">
      <header className="sheet-head">
        <h1>設定</h1>
        <button type="button" className="round" onClick={onClose} aria-label="閉じる">
          <CloseIcon />
        </button>
      </header>

      <div className="sheet-body settings" ref={body}>
        {isIOS && !isInstalled && (
          <p className="callout">
            いまSafariで開いています。ここで入れた設定は、ホーム画面のアイコンには引き継がれません。ホーム画面で使う場合は、先に追加してアイコンから開き直してください。
          </p>
        )}

        <Section
          id="map"
          title="地図"
          state={!google ? '' : !settings.googleKey ? 'キーが未設定' : maps === 'bad-key' ? 'キーのエラー' : '設定済み'}
          ok={!!settings.googleKey && maps !== 'bad-key'}
        >
          <Choice
            label="地図の種類"
            value={settings.engine}
            options={[
              ['osm', '信号の案内つき'],
              ['google', 'Googleマップ'],
            ]}
            onChange={switchEngine}
          />
          {google ? (
            <>
              <p className="hint">
                Googleの決まりで、曲がり角や信号の案内はこの画面に出せません。「ナビ開始」でGoogleマップのアプリが開きます。走っている間も、地図は北が上のままです。
              </p>
              <ol>
                <li>
                  <ExternalLink href="https://mapsplatform.google.com/maps-demo-key/">Maps Demo Keyのページ</ExternalLink>
                  を開き、Googleアカウントでキーを作る（無料・カード登録なし）
                </li>
                <li>できたキーをコピーして、ここに貼り付ける</li>
              </ol>
              <KeyField
                label="Googleのキー"
                value={settings.googleKey}
                onSave={(googleKey) => {
                  updateSettings({ googleKey });
                  location.reload(); // 地図は起動時のキーで読み込むため
                }}
              />
              <p className="hint">
                地図・検索・ルート計算がそれぞれ1日100回まで使えます。超えても翌日まで止まるだけで、請求はされません。無料のまま使うため、Google側で請求先（カード）は登録しないでください。
              </p>
            </>
          ) : (
            <>
              <p className="hint">
                次に曲がる所が何個目の信号かを、この画面で案内します。無料で、キーもいりません。出発前は2〜3本の道から選べて、地図でほかの道を押すと、そこを通る道に変わります。渋滞はわかりませんが、走り出すと、実際の進み具合に合わせて到着時刻を直します。混んでいたら、地図の「迂回」で別の道に変えられます。
              </p>
              <h3>有料道路</h3>
              <Choice
                label="有料道路"
                value={settings.tolls ? 'use' : 'avoid'}
                options={[
                  ['use', '使う'],
                  ['avoid', '使わない'],
                ]}
                onChange={(choice) => void setTolls(choice === 'use')}
              />
              <p className="hint">
                「使わない」では、有料の道とフェリーを避けます。無料の高速やバイパスは通ります。橋など、ほかに行き方がないときだけは、有料の道も使います。
              </p>
              <p className="hint">
                信号の数は、OpenStreetMapの地図のデータから数えています。載っていない信号もあるので、距離・交差点の名前・標識も一緒に見てください。現在地と行き先は、道を計算する無料のサーバー（OpenStreetMapのFOSSGIS・Nominatim、国土地理院）に送られます。
              </p>
              <p className="hint credits">
                <ExternalLink href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</ExternalLink>
                <ExternalLink href="https://openfreemap.org/">OpenFreeMap</ExternalLink>
                <ExternalLink href="https://www.openmaptiles.org/">© OpenMapTiles</ExternalLink>
                <ExternalLink href="https://valhalla.github.io/valhalla/">Valhalla</ExternalLink>
                <ExternalLink href="https://overturemaps.org/">Overture Maps</ExternalLink>
                <ExternalLink href="https://operations.osmfoundation.org/policies/nominatim/">Nominatimの利用の決まり</ExternalLink>
              </p>
            </>
          )}
          <h3>画面の色</h3>
          <Choice
            label="画面の色"
            value={settings.theme}
            options={[
              ['auto', '自動'],
              ['day', '明るい'],
              ['night', '暗い'],
            ]}
            onChange={(theme) => updateSettings({ theme })}
          />
          <p className="hint">「自動」は、日が沈むと暗い色に変わります。</p>
        </Section>

        <Section id="labels" title="ラベル" state={labels.length ? `${labels.length}件` : ''} ok>
          <LabelSettings onLabel={onLabel} />
        </Section>

        <Section id="spotify" title="Spotify" state={needsRelink ? 'つなぎ直しが必要' : linked ? '連動中' : settings.spotifyClientId ? 'あと少し' : '未設定'} ok={linked && !needsRelink}>
          <ol>
            <li>
              <ExternalLink href="https://developer.spotify.com/dashboard">Spotifyの開発者ページ</ExternalLink>
              にいつものアカウントでログインし「Create app」を押す（Premiumが必要）
            </li>
            <li>
              「Redirect URI」に次のアドレスを貼り付ける
              <CopyBox text={uri} />
            </li>
            <li>使うAPIは「Web API」にチェックして保存</li>
            <li>表示された「Client ID」をコピーして、ここに貼り付ける</li>
          </ol>
          <KeyField
            label="Client ID"
            value={settings.spotifyClientId}
            onSave={(spotifyClientId) => {
              unlinkSpotify();
              updateSettings({ spotifyClientId });
            }}
          />
          {needsRelink && <p>プレイリストを開くには、もう一度だけつないで「同意する」を押してください。</p>}
          {settings.spotifyClientId && (!linked || needsRelink) && (
            <button type="button" className="primary" onClick={() => void startSpotifyLogin()}>
              {linked ? 'つなぎ直す' : 'Spotifyとつなぐ'}
            </button>
          )}
          {settings.spotifyClientId && (!linked || needsRelink) && hasPendingLogin() && <PasteLoginCode />}
          {linked && (
            <button type="button" className="ghost" onClick={unlinkSpotify}>
              連動をやめる
            </button>
          )}
        </Section>

        <Section id="claude" title="Claude" state={settings.anthropicKey ? 'この画面で回答' : 'アプリを開く'} ok>
          <p>
            キーなしなら追加料金はかかりません。質問を選ぶとClaudeのアプリが開き、答えのリンクからナビを始められます。
          </p>
          <p>
            APIキー（有料）を入れると、この画面の中で答えて、候補が地図に並び、1回押すだけでナビが始まります。Claudeの契約とは別に、使った分だけ料金がかかります。
          </p>
          <ol>
            <li>
              <ExternalLink href="https://platform.claude.com/settings/keys">Claude Console</ExternalLink>
              でAPIキーを作る（先に残高のチャージが必要）
            </li>
            <li>コピーして、ここに貼り付ける</li>
          </ol>
          <KeyField label="APIキー" value={settings.anthropicKey} onSave={(anthropicKey) => updateSettings({ anthropicKey })} />
          <p className="hint">質問と現在地はAnthropicに送られ、最長30日保存されます。</p>
        </Section>

        <Section id="nav" title="Googleマップの開き方" state="" ok>
          <Choice
            label="Googleマップの開き方"
            value={settings.navMethod}
            options={[
              ['link', 'すぐ案内開始'],
              ['app', 'ルート画面を開く'],
            ]}
            onChange={(navMethod) => updateSettings({ navMethod })}
          />
          <p className="hint">「すぐ案内開始」でGoogleマップのアプリが開かない場合は、もう一方に切り替えてください。</p>
        </Section>

        <p className="hint">キーはこのiPhoneの中にだけ保存され、それぞれのサービス以外には送られません。</p>
      </div>
    </div>
  );
}

/** 地図を替えると、地図・検索・ルートがまとめて替わる。前の地図で調べた結果は持ち越さない（Google の規約）。 */
function switchEngine(engine: Engine): void {
  clearTrip();
  updateSettings({ engine });
  location.reload();
}

function Choice<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange(value: T): void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map(([value, text]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={props.value === value}
          onClick={() => value !== props.value && props.onChange(value)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Section(props: { id: string; title: string; state: string; ok: boolean; children: ReactNode }) {
  return (
    <section className="card setting" id={`set-${props.id}`}>
      <h2>
        {props.title}
        {props.state && (
          <small>
            <i className={props.ok ? 'dot' : 'dot dot--red'} /> {props.state}
          </small>
        )}
      </h2>
      {props.children}
    </section>
  );
}

const ExternalLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener">
    {children}
  </a>
);

/** 設定に並べるラベルの数。残りは「すべて表示」で開く。 */
const SHOWN = 5;

function LabelSettings({ onLabel }: { onLabel(place: LabelTarget): void }) {
  const { fix } = useGeo();
  const saved = useLabels();
  const date = useLabelsDate();
  const labels = useMemo(() => arrange(saved, getGeo().fix), [saved]);
  const [all, setAll] = useState(false);

  return (
    <>
      <p>自宅や友達の家などに名前を付けると、地図と検索に出て、押すだけで行き先になります。地図か検索で場所を選んで、上の「ラベル」を押すと付けられます。</p>
      {labels.length > 0 && (
        <ul className="label-rows" aria-label="ラベルの一覧">
          {(all ? labels : labels.slice(0, SHOWN)).map((label) => (
            <li key={`${label.name} ${placeKey(label)}`}>
              <button type="button" onClick={() => onLabel(label)} aria-label={`${label.name}を直す`}>
                <LabelIcon of={label} />
                <span>
                  <b>{label.name}</b>
                  {label.address && <small>{label.address}</small>}
                </span>
                <i>直す</i>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!all && labels.length > SHOWN && (
        <button type="button" className="text-button" onClick={() => setAll(true)}>
          すべて表示（{labels.length}）
        </button>
      )}
      {fix && (
        <button type="button" className="ghost" onClick={() => onLabel(placeHere(fix))}>
          現在地にラベルを付ける
        </button>
      )}
      <LabelBackup empty={labels.length === 0} />
      <h3>Googleマップのラベルを取り込む</h3>
      <p>
        {date
          ? `${dayOf(date)}に取り込みました。Googleマップで付け足したときは、同じ手順で新しいファイルを選ぶと、取り込んだ分だけが入れ替わります。`
          : 'Googleマップで付けたラベルは、まとめて取り込めます。'}
      </p>
      <ol>
        <li>
          <ExternalLink href={EXPORT_PAGE}>Google データ エクスポート</ExternalLink>
          を開き、「マップ」だけが選ばれているのを確かめて、下の「次のステップ」→「エクスポートを作成」を押す
        </li>
        <li>しばらくすると（ふつうは数分）メールが届くので、中のボタンからファイルをダウンロードする</li>
        <li>「takeout-」で始まるそのファイルを、下のボタンで選ぶ（ZIPのままで大丈夫です）</li>
      </ol>
      <LabelFileButton>{date ? '新しいファイルを選ぶ' : 'ファイルを選ぶ'}</LabelFileButton>
      {date && (
        <button type="button" className="ghost" onClick={forgetImported}>
          取り込んだラベルを消す
        </button>
      )}
      <p className="hint">
        ラベルはこのiPhoneの中にだけ保存し、行き先に選んだとき以外は、どこにも送りません。控えのファイルには、自宅などの場所が入っています。
      </p>
    </>
  );
}

const dayOf = (time: number) => new Date(time).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' });

/** ラベルの控えを作る・戻す */
function LabelBackup({ empty }: { empty: boolean }) {
  const backup = useBackup();
  const state = backup
    ? `${dayOf(backup.at)}${backup.complete ? 'の控えに、いまのラベルが全部入っています。' : 'に控えを作ったあと、ラベルが変わっています。'}`
    : 'ラベルは、ホーム画面のアイコンを消すと一緒に消えます。ファイルに控えておくと、あとで戻せます。';

  return (
    <>
      <h3>ラベルの控え</h3>
      <p>{empty ? '前に作った控えのファイルを選ぶと、ラベルが戻ります。' : state}</p>
      {!empty && !backup?.complete && (
        <p>「控えを作る」を押して、「“ファイル”に保存」を選んでください。iCloud Driveに入れておくと、iPhoneを替えても戻せます。</p>
      )}
      <div className="pair">
        {!empty && (
          <button
            type="button"
            className="ghost"
            onClick={() => void backUpLabels(handOver).then((done) => done && showToast({ message: 'ラベルの控えを作りました' }, 2_500))}
          >
            控えを作る
          </button>
        )}
        <LabelFileButton wrong="このファイルは、ラベルの控えではないようです。「Drive Deckのラベル」で始まるファイルを選んでください。">控えから戻す</LabelFileButton>
      </div>
    </>
  );
}

/** ラベルのファイルを選ぶボタン。控えか Google の書き出しかは、中身で見分ける。 */
function LabelFileButton({ children, wrong }: { children: string; wrong?: string }) {
  const [state, setState] = useState<{ reading?: true; error?: string }>({});

  const choose = async ({ currentTarget: input }: ChangeEvent<HTMLInputElement>) => {
    const file = input.files?.[0];
    if (!file) return;
    setState({ reading: true });
    try {
      takeLabels(await readLabels(file));
      setState({});
    } catch (error) {
      console.warn('ラベルを読めません', error);
      setState({ error: wrong ?? (error instanceof LabelFileError ? error.message : 'ファイルを読み取れませんでした。もう一度ダウンロードしてから選んでください。') });
    }
    input.value = ''; // 同じファイルを選び直せるようにする
  };

  return (
    <>
      {state.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
      <label className="ghost file-button">
        {state.reading ? '読み取っています…' : children}
        <input type="file" accept=".zip,.json,application/zip,application/json" onChange={(event) => void choose(event)} disabled={state.reading} />
      </label>
    </>
  );
}

/** ファイルから読み取ったラベルを入れて、知らせる。 */
function takeLabels({ labels, skipped, backup }: LabelFile): void {
  if (!backup) {
    importLabels(labels);
    showToast({ message: `ラベルを${labels.length}件、取り込みました${skipped ? `。ほかの${skipped}件は、ファイルに場所が入っていませんでした` : ''}` });
    return;
  }
  const { added, undo } = restoreLabels(labels, backup);
  if (added) showUndo(`控えから、ラベルを${added}件入れました`, undo);
  else showToast({ message: '控えのラベルは、もう全部あります' });
}

function CopyBox({ text }: { text: string }) {
  return (
    <span className="copy-box">
      <code>{text}</code>
      <button
        type="button"
        className="ghost"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => showToast({ message: 'コピーしました' }, 2_500),
            () => showToast({ message: 'コピーできませんでした。長押しで選んでコピーしてください。' }),
          )
        }
      >
        コピー
      </button>
    </span>
  );
}

function KeyField({ label, value, onSave }: { label: string; value: string; onSave(value: string): void }) {
  const [draft, setDraft] = useState<string | null>(null);

  if (value && draft === null) {
    return (
      <div className="key-saved">
        <span>
          {label} <code>••••{value.slice(-4)}</code>
        </span>
        <button type="button" className="text-button" onClick={() => setDraft('')}>
          変更
        </button>
        <button type="button" className="text-button" onClick={() => onSave('')}>
          削除
        </button>
      </div>
    );
  }

  const save = (raw: string) => {
    const next = cleanKey(raw);
    if (!next) return;
    onSave(next);
    setDraft(null);
    showToast({ message: `${label}を保存しました` }, 2_500);
  };
  const paste = () =>
    void navigator.clipboard.readText().then(save, () =>
      showToast({ message: '貼り付けできませんでした。入力欄を長押しして「ペースト」を選んでください。' }),
    );

  return (
    <form
      className="key-field"
      onSubmit={(event) => {
        event.preventDefault();
        save(draft ?? '');
      }}
    >
      <input
        value={draft ?? ''}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={label}
        aria-label={label}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
      />
      {draft?.trim() ? (
        <button type="submit" className="primary">
          保存
        </button>
      ) : (
        <button type="button" className="primary" onClick={paste}>
          貼り付け
        </button>
      )}
    </form>
  );
}

function PasteLoginCode() {
  const submit = async (raw: string) => {
    const result = await finishWithPastedCode(raw);
    showToast({ message: result.kind === 'linked' ? 'Spotifyとつながりました' : result.kind === 'failed' ? result.message : '' });
  };
  return (
    <div className="paste-code">
      <p className="hint">ログイン後にSafariでコードが表示された場合は、コピーしてここを押してください。</p>
      <button
        type="button"
        className="ghost"
        onClick={() =>
          void navigator.clipboard.readText().then(submit, () => showToast({ message: '貼り付けを許可してください。' }))
        }
      >
        コードを貼り付け
      </button>
    </div>
  );
}
