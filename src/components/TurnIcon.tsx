import type { ReactNode } from 'react';
import { isRight, type Lane, type Step, type Turn } from '../lib/osm/route';

/** 左へ進む形だけを描き、右は裏返して使う。 */
const SHAPES: Record<'straight' | 'slight' | 'side' | 'sharp' | 'uturn', ReactNode> = {
  straight: <path d="M32 58V12M17 26 32 11l15 15" />,
  slight: <path d="M40 58V40L19 17M38 15H17v21" />,
  side: <path d="M42 58V34a10 10 0 0 0-10-10H12M27 8 11 24l16 16" />,
  sharp: <path d="M44 58V14L19 45M40 47H17V24" />,
  uturn: <path d="M18 58V27a13 13 0 0 1 26 0v17M30 32l14 14 14-14" />,
};

const shapeOf = (turn: Turn): keyof typeof SHAPES =>
  turn === 'straight' || turn === 'uturn' ? turn : turn.startsWith('slight') ? 'slight' : turn.startsWith('sharp') ? 'sharp' : 'side';

const frame = { viewBox: '0 0 64 64', fill: 'none', stroke: 'currentColor', strokeWidth: 9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const flip = (turn: Turn) => (isRight(turn) ? 'matrix(-1 0 0 1 64 0)' : undefined);

/** 次の案内の大きな矢印。分かれ道では、行かないほうの道も薄く描く。 */
export function TurnIcon({ step, className }: { step: Step; className?: string }) {
  const { kind, turn } = step;
  if (kind === 'arrive') {
    return (
      <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden className={className}>
        <path d="M32 4a21 21 0 0 1 21 21c0 14-15 27-21 35C26 52 11 39 11 25A21 21 0 0 1 32 4zm0 12a9 9 0 1 0 0 18 9 9 0 0 0 0-18z" />
      </svg>
    );
  }
  if (kind === 'ring') {
    const angle = { left: -90, 'slight-left': -45, 'sharp-left': -135, straight: 0, 'slight-right': 45, right: 90, 'sharp-right': 135, uturn: 180 }[turn];
    return (
      <svg {...frame} strokeWidth={7} className={className}>
        <circle cx="32" cy="32" r="12" opacity=".45" />
        <path d="M32 61V44" />
        <path d="M32 20V7M23 14l9-9 9 9" transform={`rotate(${angle} 32 32)`} />
      </svg>
    );
  }
  const branches = kind === 'fork' || kind === 'junction' || kind === 'enter' || kind === 'exit' || kind === 'side';
  if (branches && turn !== 'straight' && turn !== 'uturn') {
    const parted = kind === 'fork' || kind === 'junction';
    return (
      <svg {...frame} className={className}>
        <g transform={flip(turn)}>
          <path d={parted ? 'M34 42 50 14' : 'M44 40V8'} opacity=".35" />
          <path d={parted ? 'M34 58V42L16 15M33 12H14v19' : 'M44 58V44L20 17M39 15H18v21'} />
        </g>
      </svg>
    );
  }
  return (
    <svg {...frame} className={className}>
      <g transform={flip(turn)}>{SHAPES[shapeOf(turn)]}</g>
    </svg>
  );
}

/** 車線の案内。進める車線だけを明るくする。 */
export function Lanes({ lanes, turn }: { lanes: Lane[]; turn: Turn }) {
  return (
    <ol className="lanes" aria-label={`左から${lanes.map((l, i) => (l.use ? i + 1 : 0)).filter(Boolean).join('・')}番目の車線`}>
      {lanes.map((lane, i) => {
        const shown = lane.use && lane.to.includes(turn) ? turn : (lane.to[0] ?? 'straight');
        return (
          <li key={i} className={lane.use ? 'lane lane--use' : 'lane'}>
            <svg {...frame}>
              <g transform={flip(shown)}>{SHAPES[shapeOf(shown)]}</g>
            </svg>
          </li>
        );
      })}
    </ol>
  );
}
