import { useEffect } from 'react';
import { getGeo, lastKnownPosition, onGeo, type LatLng } from './geo';
import { getSettings, onSettings } from './settings';
import { createStore, useStore } from './store';

export type Theme = 'day' | 'night';

const RAD = Math.PI / 180;

/** 太陽の高さ（度）。天文年鑑の略算式で、誤差は1度もない。 */
export function sunAltitude({ lat, lng }: LatLng, at: number): number {
  const days = at / 86_400_000 - 10_957.5; // 2000年1月1日正午（世界時）から
  const anomaly = (357.529 + 0.98560028 * days) * RAD;
  const longitude = (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = 23.439 * RAD;
  const rightAscension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude));
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));
  const hourAngle = (280.46062 + 360.98564737 * days + lng) * RAD - rightAscension;
  return Math.asin(Math.sin(lat * RAD) * Math.sin(declination) + Math.cos(lat * RAD) * Math.cos(declination) * Math.cos(hourAngle)) / RAD;
}

const TOKYO: LatLng = { lat: 35.68, lng: 139.77 };

function current(): Theme {
  const { theme } = getSettings();
  if (theme !== 'auto') return theme;
  // 日が沈んでも10分ほどは明るい
  return sunAltitude(getGeo().fix ?? lastKnownPosition() ?? TOKYO, Date.now()) > -2 ? 'day' : 'night';
}

const store = createStore<Theme>(current());
export const useTheme = () => useStore(store);

/** 昼は明るく、夜はまぶしくない色にする。設定で固定もできる。 */
export function useThemeSwitch(): void {
  useEffect(() => {
    const apply = () => {
      const theme = current();
      store.set(theme);
      document.documentElement.dataset.theme = theme;
    };
    apply();
    const timer = setInterval(apply, 60_000);
    let located = false;
    const stops = [
      onSettings(apply),
      onGeo(() => {
        if (located || !getGeo().fix) return;
        located = true;
        apply();
      }),
    ];
    return () => {
      clearInterval(timer);
      stops.forEach((stop) => stop());
    };
  }, []);
}
