import { useEffect, useState } from 'react';

export const isIOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** ホーム画面のアイコンから開いているか */
export const isInstalled =
  (navigator as { standalone?: boolean }).standalone === true ||
  matchMedia('(display-mode: standalone)').matches;

/** 運転中に画面が消えないようにする。別アプリから戻ると解除されるので取り直す。 */
export function useWakeLock(): void {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let active = true;
    const acquire = async () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (active) lock = next;
        else void next.release();
      } catch {
        /* 低電力モードなどでは断られる。次の機会にまた頼む */
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    // iPhone では最初に画面へ触れるまで許可されないことがある
    document.addEventListener('pointerup', acquire);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', acquire);
      document.removeEventListener('pointerup', acquire);
      void lock?.release();
    };
  }, []);
}

/**
 * アプリの高さを、見えている範囲に合わせ続ける。
 * - キーボードが出ても iPhone は自動では縮めない。
 * - ホーム画面から開くと、起動の少し後に画面の下まで広がる（styles.css の 100vh を参照）。
 */
export function useVisibleHeight(): boolean {
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const apply = () => {
      const open = window.innerHeight - viewport.height > 120;
      const full = isInstalled ? `${window.innerHeight}px` : '100dvh';
      document.documentElement.style.setProperty('--app-h', open ? `${viewport.height}px` : full);
      if (open) window.scrollTo(0, 0);
      setKeyboard(open);
    };
    apply();
    viewport.addEventListener('resize', apply);
    viewport.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    return () => {
      viewport.removeEventListener('resize', apply);
      viewport.removeEventListener('scroll', apply);
      window.removeEventListener('resize', apply);
    };
  }, []);
  return keyboard;
}

/**
 * 横向きのとき、カメラの切り欠きがどちら側にあるかを styles.css に伝える。
 * iPhone は左右どちらにも同じ余白を求めてくるので、切り欠きのない側の余白を使えるようにするため。
 */
export function useIslandSide(): void {
  useEffect(() => {
    const apply = () => {
      const angle = screen.orientation?.angle ?? (window as { orientation?: number }).orientation ?? 0;
      document.documentElement.dataset.island = angle === 270 || angle === -90 ? 'right' : 'left';
    };
    apply();
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    return () => {
      window.removeEventListener('resize', apply);
      window.removeEventListener('orientationchange', apply);
    };
  }, []);
}

/** 一定間隔で描き直す（到着予想や曲の進みぐあい用）。 */
export function useNow(everyMs: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs, active]);
  return now;
}
