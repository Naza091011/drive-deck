import { useEffect } from 'react';
import { startGeo, useGeo } from '../lib/geo';
import { CloseIcon } from './Icons';

/** 現在地が使えない間だけ出るボタン。許可を求めるか、断られていれば直し方を開く。 */
export function LocationButton({ onAsk, onHelp }: { onAsk?(): void; onHelp(): void }) {
  const { status } = useGeo();
  if (status !== 'off' && status !== 'denied') return null;
  return (
    <button
      type="button"
      className="locate-button"
      onClick={() => {
        if (status === 'denied') return onHelp();
        // 押した流れの中で直接頼む。間があくと、iPhone は確認を出さずに断ることがある。
        startGeo(onHelp);
        onAsk?.();
      }}
    >
      {status === 'denied' ? '現在地が使えないとき' : '現在地をオンにする'}
    </button>
  );
}

/** 位置情報を断られたときの直し方。Web アプリから iPhone の設定は開けないので、場所を案内する。 */
export function LocationHelp({ onClose }: { onClose(): void }) {
  const { status } = useGeo();
  useEffect(() => {
    if (status === 'ok') onClose();
  }, [status, onClose]);

  return (
    <div className="sheet" role="dialog" aria-label="現在地の直し方">
      <header className="sheet-head">
        <h1>現在地が使えません</h1>
        <button type="button" className="round" onClick={onClose} aria-label="閉じる">
          <CloseIcon />
        </button>
      </header>
      <div className="sheet-body settings">
        <section className="card setting">
          <p>iPhoneが位置情報の利用を断っています。iPhoneの「設定」アプリで、上から順に確かめてください。</p>
          <ol>
            <li>「プライバシーとセキュリティ」→「位置情報サービス」をオンにする</li>
            <li>その下の一覧で「SafariのWebサイト」を開き、「使用中」と付くほうを選ぶ</li>
            <li>一覧に「Drive Deck」があれば、それも同じように選ぶ</li>
            <li>それでもだめなら、いちばん下の「システムサービス」を開き、アプリの中でWebを見るときの項目があればオンにする</li>
          </ol>
          {/* 一度断られると、ページを開き直すまで WebKit は二度と確認しない */}
          <button type="button" className="primary" onClick={() => location.reload()}>
            直したので、もう一度
          </button>
          <p className="hint">このあと「現在地をオンにする」を押し、確認が出たら「許可」を選んでください。</p>
        </section>
      </div>
    </div>
  );
}
