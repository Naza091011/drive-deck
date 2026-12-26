import type { Map as MapLibre } from 'maplibre-gl';
import { POI } from './style';

/** 地図の上に出す小さな絵を、必要になったときに描く。 */
const SCALE = 3;
const FONT = "-apple-system, 'Hiragino Sans', 'Noto Sans JP', sans-serif";

type Draw = (g: CanvasRenderingContext2D, width: number, height: number) => void;
interface Picture {
  width: number;
  height: number;
  draw: Draw;
  /** 文字に合わせて伸ばせる部分 */
  stretch?: { x: [number, number]; y: [number, number]; content: [number, number, number, number] };
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, color: string, room?: number): void {
  g.font = `700 ${size}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.fillText(text, x, y, ...(room === undefined ? [] : [room])); // 幅に Infinity を渡すと何も描かれない
}

function rounded(g: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  g.beginPath();
  g.roundRect(x, y, width, height, radius);
}

/** 国道の「おにぎり」 */
const kokudo = (ref: string): Picture => ({
  width: 28,
  height: 26,
  draw(g, w, h) {
    g.beginPath();
    g.moveTo(5, 2);
    g.lineTo(w - 5, 2);
    g.quadraticCurveTo(w - 1, 2, w - 1.5, 6);
    g.quadraticCurveTo(w - 3, 17, w / 2 + 3, h - 2);
    g.quadraticCurveTo(w / 2, h, w / 2 - 3, h - 2);
    g.quadraticCurveTo(3, 17, 1.5, 6);
    g.quadraticCurveTo(1, 2, 5, 2);
    g.closePath();
    g.fillStyle = '#1553b0';
    g.fill();
    g.lineWidth = 1.4;
    g.strokeStyle = '#fff';
    g.stroke();
    label(g, ref, w / 2, 11.5, ref.length > 2 ? 11.5 : 13.5, '#fff', 20);
  },
});

/** 県道の六角形 */
const kendo = (ref: string): Picture => ({
  width: 28,
  height: 24,
  draw(g, w, h) {
    g.beginPath();
    for (const [x, y] of [[7, 1.5], [w - 7, 1.5], [w - 1, h / 2], [w - 7, h - 1.5], [7, h - 1.5], [1, h / 2]] as const) g.lineTo(x, y);
    g.closePath();
    g.fillStyle = '#2c6fbe';
    g.fill();
    g.lineWidth = 1.2;
    g.strokeStyle = '#fff';
    g.stroke();
    label(g, ref, w / 2, h / 2 + 0.5, ref.length > 2 ? 10.5 : 12, '#fff', 20);
  },
});

/** 高速の番号 */
const kosoku = (ref: string): Picture => ({
  width: 16 + ref.length * 7,
  height: 21,
  draw(g, w, h) {
    rounded(g, 1, 1, w - 2, h - 2, 4.5);
    g.fillStyle = '#00753a';
    g.fill();
    g.lineWidth = 1.6;
    g.strokeStyle = '#fff';
    g.stroke();
    label(g, ref, w / 2, h / 2 + 0.5, 12.5, '#fff', w - 6);
  },
});

/** IC・JCT の名前を載せる緑の板 */
const plate: Picture = {
  width: 20,
  height: 16,
  draw(g, w, h) {
    rounded(g, 0.8, 0.8, w - 1.6, h - 1.6, 4);
    g.fillStyle = '#00753a';
    g.fill();
    g.lineWidth = 1.4;
    g.strokeStyle = '#fff';
    g.stroke();
  },
  stretch: { x: [7, 13], y: [6, 10], content: [4, 3, 16, 13] },
};

/** 番号つきの信号機。曲がる所の信号は大きく、オレンジで目立たせる。 */
function light(n: string, turn: boolean): Picture {
  const [w, h] = turn ? [54, 58] : [40, 42];
  return {
    width: w,
    height: h,
    draw(g) {
      const size = turn ? 27 : 19;
      const middle = w / 2;
      const lampTop = size + 4;
      const lampHeight = turn ? 17 : 12;
      const lampWidth = turn ? 46 : 32;
      // 数字
      g.beginPath();
      g.arc(middle, size / 2 + 2.5, size / 2, 0, Math.PI * 2);
      g.fillStyle = turn ? '#ff7a00' : '#ffffff';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = turn ? '#ffffff' : '#10151d';
      g.stroke();
      label(g, n, middle, size / 2 + 3.2, (turn ? 18 : 13) - (n.length > 1 ? 1.5 : 0), turn ? '#ffffff' : '#10151d', size - 3);
      // 信号機
      rounded(g, middle - lampWidth / 2, lampTop, lampWidth, lampHeight, lampHeight / 2);
      g.fillStyle = '#10151d';
      g.fill();
      g.lineWidth = 1.6;
      g.strokeStyle = '#ffffff';
      g.stroke();
      ['#19c37d', '#ffc531', '#ff453a'].forEach((color, i) => {
        g.beginPath();
        g.arc(middle + (i - 1) * lampWidth * 0.29, lampTop + lampHeight / 2, lampHeight * 0.3, 0, Math.PI * 2);
        g.fillStyle = color;
        g.fill();
      });
      // 場所を指す点
      g.beginPath();
      g.moveTo(middle - 4, lampTop + lampHeight + 0.5);
      g.lineTo(middle + 4, lampTop + lampHeight + 0.5);
      g.lineTo(middle, h);
      g.closePath();
      g.fillStyle = '#10151d';
      g.fill();
    },
  };
}

const poi = ([mark, color]: [string, string, number]): Picture => ({
  width: 21,
  height: 21,
  draw(g, w, h) {
    g.beginPath();
    g.arc(w / 2, h / 2, w / 2 - 1.2, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.lineWidth = 1.6;
    g.strokeStyle = '#fff';
    g.stroke();
    label(g, mark, w / 2, h / 2 + 0.6, mark.length > 1 ? 8.5 : 11.5, '#fff');
  },
});

const arrowhead = (night: boolean): Picture => ({
  width: 30,
  height: 26,
  draw(g, w, h) {
    g.beginPath();
    g.moveTo(w / 2, 2.5);
    g.lineTo(w - 3, h - 4);
    g.lineTo(3, h - 4);
    g.closePath();
    g.lineJoin = 'round';
    g.lineWidth = 5;
    g.strokeStyle = night ? '#04102a' : '#0a3a96';
    g.stroke();
    g.fillStyle = '#fff';
    g.fill();
  },
});

function pictureOf(id: string): Picture | null {
  if (id === 'plate') return plate;
  const dash = id.indexOf('-');
  const [family, rest] = [id.slice(0, dash), id.slice(dash + 1)];
  switch (family) {
    case 'kokudo':
      return kokudo(rest);
    case 'kendo':
      return kendo(rest);
    case 'kosoku':
      return kosoku(rest);
    case 'light':
      return light(rest.replace('-turn', ''), rest.endsWith('-turn'));
    case 'arrowhead':
      return arrowhead(rest === 'night');
    case 'poi':
      return POI[rest] ? poi(POI[rest]) : null;
    default:
      return null;
  }
}

export function supplyImages(map: MapLibre): void {
  map.setMissingStyleImageResolver((id) => {
    const picture = pictureOf(id);
    if (!picture || map.hasImage(id)) return;
    const { width, height, draw, stretch } = picture;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * SCALE);
    canvas.height = Math.ceil(height * SCALE);
    const g = canvas.getContext('2d')!;
    g.scale(SCALE, SCALE);
    draw(g, width, height);
    const scaled = ([a, b]: [number, number]): [number, number] => [a * SCALE, b * SCALE];
    map.addImage(id, g.getImageData(0, 0, canvas.width, canvas.height), {
      pixelRatio: SCALE,
      ...(stretch && {
        stretchX: [scaled(stretch.x)],
        stretchY: [scaled(stretch.y)],
        content: stretch.content.map((n) => n * SCALE) as [number, number, number, number],
      }),
    });
  });
}
