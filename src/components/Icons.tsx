import type { SVGProps } from 'react';
import { shapeOf, type Label } from '../lib/labels';

const line = {
  viewBox: '0 0 24 24',
  width: 24,
  height: 24,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;
const solid = { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'currentColor', 'aria-hidden': true } as const;

type P = SVGProps<SVGSVGElement>;

export const SearchIcon = (p: P) => (
  <svg {...line} {...p}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m20 20-4.8-4.8" />
  </svg>
);
export const LabelIcon = ({ of: label }: { of: Pick<Label, 'kind'> }) => (
  <svg {...solid} width={20} height={20}>
    <path fillRule="evenodd" d={shapeOf(label)} />
  </svg>
);
/** ラベルを付ける。もう付いていれば、その印。 */
export const TagIcon = ({ of: label }: { of: Pick<Label, 'kind'> | undefined }) =>
  label ? (
    <LabelIcon of={label} />
  ) : (
    <svg {...line} width={20} height={20}>
      <path d="M6.5 3.5h11a1 1 0 0 1 1 1V20L12 15.6 5.5 20V4.5a1 1 0 0 1 1-1zM12 6.7v5.6M9.2 9.5h5.6" />
    </svg>
  );
export const LocateIcon = (p: P) => (
  <svg {...line} {...p}>
    <circle cx="12" cy="12" r="7" />
    <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
  </svg>
);
export const GearIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </svg>
);
export const CloseIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
export const ChevronUpIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="m6 15 6-6 6 6" />
  </svg>
);
export const ChevronDownIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
export const OpenIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M8 16 17 7M9.5 7H17v7.5" />
  </svg>
);
export const SendIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
  </svg>
);
export const StopIcon = (p: P) => (
  <svg {...solid} {...p}>
    <rect x="7" y="7" width="10" height="10" rx="1.5" />
  </svg>
);
export const NavIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M12 2.6 20 20.4a.6.6 0 0 1-.8.8L12 18l-7.2 3.2a.6.6 0 0 1-.8-.8z" />
  </svg>
);
export const PlayIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8A.8.8 0 0 0 8 5.2z" />
  </svg>
);
export const PauseIcon = (p: P) => (
  <svg {...solid} {...p}>
    <rect x="6.5" y="5" width="4" height="14" rx=".6" />
    <rect x="13.5" y="5" width="4" height="14" rx=".6" />
  </svg>
);
export const PrevIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M19.5 6.3v11.4a.8.8 0 0 1-1.2.7l-8.7-5.7a.8.8 0 0 1 0-1.4l8.7-5.7a.8.8 0 0 1 1.2.7z" />
    <rect x="4.5" y="5.5" width="3" height="13" rx=".8" />
  </svg>
);
export const NextIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M4.5 6.3v11.4a.8.8 0 0 0 1.2.7l8.7-5.7a.8.8 0 0 0 0-1.4L5.7 5.6a.8.8 0 0 0-1.2.7z" />
    <rect x="16.5" y="5.5" width="3" height="13" rx=".8" />
  </svg>
);

export const BackIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="m14.5 6-6 6 6 6" />
  </svg>
);
export const ListIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M4 7h11M4 12h11M4 17h7" />
    <path d="M18.5 17V8l2.5 1.5" />
    <circle cx="16.5" cy="17" r="2" />
  </svg>
);
export const NoteIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M9 18V6l10-2v12" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="16.5" cy="16" r="2.5" />
  </svg>
);
export const HeartIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M12 20.5C5.5 15.8 3 12.7 3 9.2A4.7 4.7 0 0 1 7.7 4.5c1.8 0 3.4.9 4.3 2.5.9-1.6 2.5-2.5 4.3-2.5A4.7 4.7 0 0 1 21 9.2c0 3.5-2.5 6.6-9 11.3z" />
  </svg>
);
export const ShuffleIcon = (p: P) => (
  <svg {...line} {...p}>
    <path d="M3 7h3.5c5 0 6 10 11 10H21M3 17h3.5c1.8 0 3-1.3 4-3M13.5 10c1-1.7 2.2-3 4-3H21M18.5 4.5 21 7l-2.5 2.5M18.5 14.5 21 17l-2.5 2.5" />
  </svg>
);

/** ドットで描いた星。Claude の入口の目印。 */
const STAR = ['...#...', '.#.#.#.', '..###..', '#######', '..###..', '.#.#.#.', '...#...'];
export const DotStar = (p: P) => (
  <svg viewBox="0 0 7 7" width="22" height="22" fill="currentColor" aria-hidden {...p}>
    {STAR.flatMap((row, y) =>
      [...row].map((c, x) => (c === '#' ? <circle key={`${x}-${y}`} cx={x + 0.5} cy={y + 0.5} r="0.42" /> : null)),
    )}
  </svg>
);
