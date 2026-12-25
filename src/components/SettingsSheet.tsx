import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isInstalled, isIOS } from '../lib/device';
import { mapsStatus } from '../lib/google';
import { cleanKey, updateSettings, useSettings } from '../lib/settings';
import {
  finishWithPastedCode,
  hasPendingLogin,
  redirectUri,
  spotifyTokens,
  startSpotifyLogin,
  unlinkSpotify,
} from '../lib/spotify-auth';
import { useStore } from '../lib/store';
import { showToast } from '../lib/toast';
import { CloseIcon } from './Icons';

export type SettingsSection = 'google' | 'spotify' | 'claude';

export function SettingsSheet({ section, onClose }: { section: SettingsSection | null; onClose(): void }) {
  const settings = useSettings();
  const tokens = useStore(spotifyTokens);
  const maps = useStore(mapsStatus);
  const linked = tokens !== null && tokens.clientId === settings.spotifyClientId;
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

        <Section id="google" title="Googleマップ" state={!settings.googleKey ? '未設定' : maps === 'bad-key' ? 'エラー' : '設定済み'} ok={!!settings.googleKey && maps !== 'bad-key'}>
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
            Googleのお試し用キーで、地図・検索・ルート計算がそれぞれ1日100回まで。超えると翌日まで止まります。毎日使うなら、Google側で請求先を登録すると同じキーのまま正式なキーになります（毎月の無料枠あり）。
          </p>
        </Section>

        <Section id="spotify" title="Spotify" state={linked ? '連動中' : settings.spotifyClientId ? 'あと少し' : '未設定'} ok={linked}>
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
          {settings.spotifyClientId && !linked && (
            <button type="button" className="primary" onClick={() => void startSpotifyLogin()}>
              Spotifyとつなぐ
            </button>
          )}
          {settings.spotifyClientId && !linked && hasPendingLogin() && <PasteLoginCode />}
          {linked && (
            <button type="button" className="ghost" onClick={unlinkSpotify}>
              連動をやめる
            </button>
          )}
        </Section>

        <Section id="claude" title="Claude" state={settings.anthropicKey ? 'この画面で回答' : 'アプリを開く'} ok>
          <p>
            キーなしでも使えます。質問を選ぶとClaudeのアプリが開き、答えのリンクからナビを始められます（いまのClaudeの契約のまま）。
          </p>
          <p>
            APIキーを入れると、この画面の中で答えて、候補が地図に並び、1回押すだけでナビが始まります。APIの料金はClaudeの契約とは別にかかります。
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

        <Section id="nav" title="ナビの開き方" state="" ok>
          <div className="segmented" role="radiogroup" aria-label="ナビの開き方">
            <button
              type="button"
              role="radio"
              aria-checked={settings.navMethod === 'link'}
              onClick={() => updateSettings({ navMethod: 'link' })}
            >
              すぐ案内開始
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={settings.navMethod === 'app'}
              onClick={() => updateSettings({ navMethod: 'app' })}
            >
              ルート画面を開く
            </button>
          </div>
          <p className="hint">「すぐ案内開始」でGoogleマップのアプリが開かない場合は、もう一方に切り替えてください。</p>
        </Section>

        <p className="hint">キーはこのiPhoneの中にだけ保存され、それぞれのサービス以外には送られません。</p>
      </div>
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
