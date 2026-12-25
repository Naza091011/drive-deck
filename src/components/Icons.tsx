import type { SVGProps } from 'react';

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
    <path d="M12 2.6 20 20.4a.6.6 0 0 1-.8.8L12 18l-7.200 3.200a.6.6 0 0 1-.8-.8z" />
  </svg>
);
export const PlayIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M8 5.200v13.600a.8.8 0 0 0 1.200.7l11-6.800a.8.8 0 0 0 0-1.400l-11-6.800A.8.8 0 0 0 8 5.200z" />
  </svg>
);
export const PauseIcon = (p: P) => (
  <svg {...solid} {...p}>
    <rect x="6.500" y="5" width="4" height="14" rx=".6" />
    <rect x="13.500" y="5" width="4" height="14" rx=".6" />
  </svg>
);
export const PrevIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M17 6.500v11a.7.7 0 0 1-1.100.6L7.500 12.600a.7.7 0 0 1 0-1.200l8.400-5.500a.7.7 0 0 1 1.100.6z" />
  </svg>
);
export const NextIcon = (p: P) => (
  <svg {...solid} {...p}>
    <path d="M7 6.500v11a.7.7 0 0 0 1.100.6l8.400-5.500a.7.7 0 0 0 0-1.200L8.100 5.900A.7.7 0 0 0 7 6.500z" />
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
