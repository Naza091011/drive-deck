import { useState } from 'react';

/**
 * Spotify のログイン後、ホーム画面のアプリではなく Safari に戻ってきたときの画面。
 * iPhone では両者の保存場所が別なので、コードをコピーして渡してもらう。
 */
export function LoginHandoff({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <main className="handoff">
      <h1>あと1ステップです</h1>
      <ol>
        <li>下のボタンでコードをコピー</li>
        <li>ホーム画面のDrive Deckに戻る</li>
        <li>設定の「コードを貼り付け」を押す</li>
      </ol>
      <button
        type="button"
        className="primary"
        onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}
      >
        {copied ? 'コピーしました' : 'コードをコピー'}
      </button>
      <p className="hint">コードは10分ほどで使えなくなります。</p>
    </main>
  );
}
