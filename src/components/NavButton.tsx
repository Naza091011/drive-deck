import { updateSettings, useSettings } from '../lib/settings';
import { mapsAppLink, navHref, type NavTarget } from '../lib/nav';
import { hideToast, showToast } from '../lib/toast';
import { startDriving, type Destination } from '../lib/trip';
import { NavIcon } from './Icons';

const CHECK_AFTER_MS = 2_500;

/** 押すと Google マップの案内へ。開かなかったときだけ、別の開き方を提案して次回から覚える。 */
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

interface Props {
  target: Destination;
  /** Claude の候補の横に置く小さい形 */
  small?: boolean;
  /** もう走り始めている。地図が見えるように控えめにする。 */
  again?: boolean;
}

export function NavButton({ target, small, again }: Props) {
  const { navMethod } = useSettings();
  return (
    <a
      className={['nav-button', small && 'nav-button--small', again && 'nav-button--again'].filter(Boolean).join(' ')}
      href={navHref(target)}
      {...(navMethod === 'link' ? { target: '_blank', rel: 'noopener' } : {})}
      aria-label={`${target.name}へナビ開始`}
      onClick={(event) => {
        event.stopPropagation();
        if (navMethod === 'link') offerFallback(target);
        setTimeout(() => startDriving(target)); // このボタンが消える前に、リンクを開かせる
      }}
    >
      <NavIcon />
      <span>{again ? 'Googleマップの案内を開く' : 'ナビ開始'}</span>
    </a>
  );
}
