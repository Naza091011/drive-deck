import { updateSettings, useSettings } from '../lib/settings';
import { mapsAppLink, navHref, type NavTarget } from '../lib/nav';
import { hideToast, showToast } from '../lib/toast';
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

export function NavButton({ target, small = false }: { target: NavTarget; small?: boolean }) {
  const { navMethod } = useSettings();
  return (
    <a
      className={small ? 'nav-button nav-button--small' : 'nav-button'}
      href={navHref(target)}
      {...(navMethod === 'link' ? { target: '_blank', rel: 'noopener' } : {})}
      aria-label={`${target.name}へナビ開始`}
      onClick={(event) => {
        event.stopPropagation();
        if (navMethod === 'link') offerFallback(target);
      }}
    >
      <NavIcon />
      <span>ナビ開始</span>
    </a>
  );
}
