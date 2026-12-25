import { getGeo } from './geo';

/**
 * API キーなしで使う方法。質問と現在地を添えて Claude のアプリ（または claude.ai）を開く。
 * 答えに Google マップの案内リンクを付けてもらうので、Claude の画面から1回押せばナビが始まる。
 */
export function buildAppPrompt(question: string): string {
  const { fix } = getGeo();
  const where = fix ? `${fix.lat.toFixed(4)}, ${fix.lng.toFixed(4)}` : '（位置情報なし）';
  return `${question}

・車で行きます。現在地: ${where}
・候補は3つまで。実在する場所だけ、短く。
・それぞれに、押すとすぐ案内が始まるリンクを付けて:
https://www.google.com/maps/dir/?api=1&destination=【場所の名前をURLエンコード】&travelmode=driving&dir_action=navigate`;
}

export const claudeAppUrl = (prompt: string): string => `https://claude.ai/new?q=${encodeURIComponent(prompt)}`;
