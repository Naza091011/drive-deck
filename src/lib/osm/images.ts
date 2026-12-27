import type { Map as MapLibre } from 'maplibre-gl';
import { SHAPES } from '../labels';
import { WAY } from './style';

/** 地図の上に出す小さな絵を、必要になったときに描く。 */

const BLACK = '#0a0a0a';
const WHITE = '#ffffff';
const GREEN = '#00753a';

/** ink は地図の上で目立つ色、paper はその反対。昼と夜で入れ替わる。 */
const COLORS = {
  day: { ink: BLACK, paper: WHITE, way: WAY.day },
  night: { ink: WHITE, paper: BLACK, way: WAY.night },
};
type Colors = (typeof COLORS)['day'];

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
const kokudo = (ref: string, { ink, paper }: Colors): Picture => ({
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
    g.fillStyle = ink;
    g.fill();
    g.lineWidth = 1.4;
    g.strokeStyle = paper;
    g.stroke();
    label(g, ref, w / 2, 11.5, ref.length > 2 ? 11.5 : 13.5, paper, 20);
  },
});

/** 県道の六角形 */
const kendo = (ref: string, { ink, paper }: Colors): Picture => ({
  width: 28,
  height: 24,
  draw(g, w, h) {
    g.beginPath();
    for (const [x, y] of [[7, 1.5], [w - 7, 1.5], [w - 1, h / 2], [w - 7, h - 1.5], [7, h - 1.5], [1, h / 2]] as const) g.lineTo(x, y);
    g.closePath();
    g.fillStyle = ink;
    g.fill();
    g.lineWidth = 1.2;
    g.strokeStyle = paper;
    g.stroke();
    label(g, ref, w / 2, h / 2 + 0.5, ref.length > 2 ? 10.5 : 12, paper, 20);
  },
});

/** 高速の番号 */
const kosoku = (ref: string): Picture => ({
  width: 16 + ref.length * 7,
  height: 21,
  draw(g, w, h) {
    rounded(g, 1, 1, w - 2, h - 2, 4.5);
    g.fillStyle = GREEN;
    g.fill();
    g.lineWidth = 1.6;
    g.strokeStyle = WHITE;
    g.stroke();
    label(g, ref, w / 2, h / 2 + 0.5, 12.5, WHITE, w - 6);
  },
});

/** IC・JCT の名前を載せる緑の板 */
const plate: Picture = {
  width: 20,
  height: 16,
  draw(g, w, h) {
    rounded(g, 0.8, 0.8, w - 1.6, h - 1.6, 4);
    g.fillStyle = GREEN;
    g.fill();
    g.lineWidth = 1.4;
    g.strokeStyle = WHITE;
    g.stroke();
  },
  stretch: { x: [7, 13], y: [6, 10], content: [4, 3, 16, 13] },
};

/** 番号つきの信号機。曲がる所の信号は、大きくして白黒を逆にする。 */
function light(n: string, turn: boolean, { ink, paper }: Colors): Picture {
  const [w, h] = turn ? [54, 58] : [40, 42];
  const [disc, digit] = turn ? [ink, paper] : [paper, ink];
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
      g.fillStyle = disc;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = digit;
      g.stroke();
      label(g, n, middle, size / 2 + 3.2, (turn ? 18 : 13) - (n.length > 1 ? 1.5 : 0), digit, size - 3);
      // 信号機
      rounded(g, middle - lampWidth / 2, lampTop, lampWidth, lampHeight, lampHeight / 2);
      g.fillStyle = BLACK;
      g.fill();
      g.lineWidth = 1.6;
      g.strokeStyle = WHITE;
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
      g.fillStyle = BLACK;
      g.fill();
    },
  };
}

const poi = (mark: string, { ink, paper }: Colors): Picture => ({
  width: 21,
  height: 21,
  draw(g, w, h) {
    g.beginPath();
    g.arc(w / 2, h / 2, w / 2 - 1.2, 0, Math.PI * 2);
    g.fillStyle = paper;
    g.fill();
    g.lineWidth = 1.2;
    g.strokeStyle = ink;
    g.stroke();
    label(g, mark, w / 2, h / 2 + 0.6, mark.length > 1 ? 8.5 : 11.5, ink);
  },
});

/** 自分で付けたラベルの印。施設の印とは、白と黒を逆にする。 */
const mark = (kind: keyof typeof SHAPES, { ink, paper }: Colors): Picture => ({
  width: 28,
  height: 28,
  draw(g, w, h) {
    g.beginPath();
    g.arc(w / 2, h / 2, w / 2 - 1.2, 0, Math.PI * 2);
    g.fillStyle = ink;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = paper;
    g.stroke();
    g.translate(w / 2 - 8, h / 2 - 8.3);
    g.scale(16 / 24, 16 / 24);
    g.fillStyle = paper;
    g.fill(new Path2D(SHAPES[kind]), 'evenodd');
  },
});

/** 名前を置かせないための、何も描かない絵 */
const gap: Picture = { width: 6, height: 6, draw() {} };

const arrowhead = ({ way }: Colors): Picture => ({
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
    g.strokeStyle = way;
    g.stroke();
    g.fillStyle = WHITE;
    g.fill();
  },
});

/** 絵の名前は「昼か夜か-種類-中身」。例: night-kendo-217 */
function pictureOf(id: string): Picture | null {
  const [theme, family, ...parts] = id.split('-');
  const rest = parts.join('-');
  const colors = COLORS[theme === 'night' ? 'night' : 'day'];
  switch (family) {
    case 'plate':
      return plate;
    case 'arrowhead':
      return arrowhead(colors);
    case 'kokudo':
      return kokudo(rest, colors);
    case 'kendo':
      return kendo(rest, colors);
    case 'kosoku':
      return kosoku(rest);
    case 'light':
    case 'turn':
      return light(rest, family === 'turn', colors);
    case 'poi':
      return poi(rest, colors);
    case 'gap':
      return gap;
    case 'label':
      return mark(rest as keyof typeof SHAPES, colors);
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
