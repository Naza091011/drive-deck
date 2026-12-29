import { updateSettings, useSettings } from '../lib/settings';
import { mapsAppLink, navHref, type NavTarget } from '../lib/nav';
import { storage } from '../lib/store';
import { hideToast, showToast } from '../lib/toast';
import { startDriving, type Destination } from '../lib/trip';
import { NavIcon } from './Icons';

const CHECK_AFTER_MS = 2_500;

/** Google マップが開かなかったときだけ、別の開き方を提案して次回から覚える。 */
function offerFallback(target: NavTarget): void {
  const cancel = () => {
    if (document.visibilityState === 'hidden') clearTimeout(timer);
  };
  document.addEventListener('visibilitychange', cancel);
  const timer = setTimeout(() => {
    document.removeEventListener('visibilitychange', cancel);
    showToast(
      {
        message: 'Googleマップが開かないときは',
        action: {
          label: 'アプリで開く',
          href: mapsAppLink(target),
          onClick: () => {
            updateSettings({ navMethod: 'app' });
            hideToast();
          },
        },
      },
      30_000,
    );
  }, CHECK_AFTER_MS);
}

/** Google マップへのリンクに共通の設定 */
function useMapsLink(target: NavTarget) {
  const { navMethod } = useSettings();
  return {
    href: navHref(target),
    ...(navMethod === 'link' ? { target: '_blank', rel: 'noopener' } : {}),
    offer: () => {
      if (navMethod === 'link') offerFallback(target);
    },
  };
}

const NOTICED_KEY = 'drive-deck.lightsNoticed';

/** 信号の数は間違うこともあるので、最初の1回だけ伝える。 */
function noticeOnce(): void {
  if (storage.read(NOTICED_KEY)) return;
  storage.write(NOTICED_KEY, true);
  showToast({ message: '信号の数は地図のデータから数えています。地図にない信号もあるので、距離と標識も見てください。' }, 12_000);
}

interface Props {
  target: Destination;
  /** Claude の候補の横に置く小さい形 */
  small?: boolean;
  /** もう走り始めている（Google マップのとき）。控えめにする。 */
  again?: boolean;
}

/** ナビを始めるボタン。この画面で案内するか、Google マップの案内を開くかは、選んだ地図で決まる。 */
export function StartButton({ target, small, again }: Props) {
  const { engine } = useSettings();
  const { offer, ...link } = useMapsLink(target);
  const className = ['nav-button', small && 'nav-button--small', again && 'nav-button--again'].filter(Boolean).join(' ');

  if (engine === 'osm') {
    return (
      <button
        type="button"
        className={className}
        aria-label={`${target.name}へナビ開始`}
        onClick={() => {
          noticeOnce();
          startDriving(target);
        }}
      >
        <NavIcon />
        <span>ナビ開始</span>
      </button>
    );
  }
  return (
    <a
      {...link}
      className={className}
      aria-label={`${target.name}へナビ開始`}
      onClick={() => {
        offer();
        setTimeout(() => startDriving(target)); // このボタンが消える前に、リンクを開かせる
      }}
    >
      <NavIcon />
      <span>{again ? 'Googleマップの案内へ' : 'ナビ開始'}</span>
    </a>
  );
}

/** この画面の案内の代わりに、Google マップの案内を使う。渋滞も見て道を選び、声でも案内してくれる。 */
export function GoogleMapsLink({ target }: { target: Destination }) {
  const { offer, ...link } = useMapsLink(target);
  return (
    <a {...link} className="maps-link" onClick={offer}>
      渋滞も見るならGoogleマップ
    </a>
  );
}
