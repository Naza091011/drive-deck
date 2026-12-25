export interface CardColors {
  from: string;
  to: string;
}

/** ジャケットが読めないときの色（写真のカードに近い、くすんだ藤色）。 */
export const DEFAULT_COLORS: CardColors = { from: 'hsl(330 8% 66%)', to: 'hsl(330 7% 48%)' };

export function colorsFromPixels(data: Uint8ClampedArray): CardColors {
  let x = 0;
  let y = 0;
  let weight = 0;
  let saturation = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma === 0) continue;
    let h = max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    h *= Math.PI / 3;
    x += Math.cos(h) * chroma;
    y += Math.sin(h) * chroma;
    weight += chroma;
    saturation += chroma * chroma;
  }
  const count = data.length / 4;
  if (count === 0 || weight / count < 0.03) return { from: 'hsl(0 0% 66%)', to: 'hsl(0 0% 47%)' };
  const hue = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
  // 文字を黒で載せるので、明るさは固定し、色味だけをジャケットから借りる。
  const s = Math.round(Math.min(26, 6 + (saturation / weight) * 34));
  return { from: `hsl(${hue} ${s}% 67%)`, to: `hsl(${hue} ${s}% 50%)` };
}

export async function colorsFromArtwork(url: string): Promise<CardColors> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(img, 0, 0, 24, 24);
    return colorsFromPixels(context.getImageData(0, 0, 24, 24).data);
  } catch {
    return DEFAULT_COLORS;
  }
}
