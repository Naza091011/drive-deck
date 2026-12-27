/** 850 → "850 m" / 12_340 → "12.3 km" / 123_400 → "123 km" */
export function formatDistance(meters: number): string {
  if (meters < 995) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  const km = meters / 1000;
  return km < 99.95 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

/** 5_400_000 → "1時間30分" */
export function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}分`;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

export function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 曲の再生位置 "3:07" */
export function formatTrackTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 「日本、〒248-0005 神奈川県鎌倉市…」→「神奈川県鎌倉市…」 */
export const formatAddress = (text: string): string =>
  text
    .replace(/^日本、\s*/, '')
    .replace(/^〒\d{3}-\d{4}\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
