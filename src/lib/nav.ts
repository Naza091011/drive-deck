import { getSettings } from './settings';

export interface NavTarget {
  name: string;
  lat: number;
  lng: number;
  placeId?: string;
}

const coord = (n: number) => String(Number(n.toFixed(6)));

/**
 * Google マップのリンク。`dir_action=navigate` を付け、出発地を省くと
 * 「現在地からの案内」がそのまま始まる。
 */
export function mapsLink(target: NavTarget): string {
  const params = new URLSearchParams({
    api: '1',
    destination: target.placeId ? target.name : `${coord(target.lat)},${coord(target.lng)}`,
    travelmode: 'driving',
    dir_action: 'navigate',
  });
  if (target.placeId) params.set('destination_place_id', target.placeId);
  return `https://www.google.com/maps/dir/?${params}`;
}

/** Google マップのアプリを直接起動する。ルート画面が出て「開始」をもう1回押す形になる。 */
export function mapsAppLink(target: NavTarget): string {
  const params = new URLSearchParams({
    daddr: `${coord(target.lat)},${coord(target.lng)}`,
    directionsmode: 'driving',
  });
  return `comgooglemaps://?${params}`;
}

export function navHref(target: NavTarget): string {
  return getSettings().navMethod === 'app' ? mapsAppLink(target) : mapsLink(target);
}
