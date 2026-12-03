// Pixel art drawn from character grids, as crisp SVG rectangles. All art here is original:
// "Lumi", the LumaLens firefly with a magnifying glass, and small 8x8 icons for the feature cards.

import type { ReactElement } from 'react';

type Palette = Record<string, string>;

/** One rect per run of equal pixels in a row: far fewer elements than one rect per pixel. */
function PixelArt({
  rows, palette, scale, title, className,
}: { rows: string[]; palette: Palette; scale: number; title?: string; className?: string }) {
  const width = Math.max(...rows.map((r) => r.length));
  const rects: ReactElement[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x]!;
      let run = 1;
      while (row[x + run] === ch) run += 1;
      const fill = palette[ch];
      if (fill) rects.push(<rect key={`${x}-${y}`} x={x} y={y} width={run} height={1} fill={fill} />);
      x += run;
    }
  });
  return (
    <svg
      className={className}
      viewBox={`0 0 ${width} ${rows.length}`}
      width={width * scale}
      height={rows.length * scale}
      shapeRendering="crispEdges"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {rects}
    </svg>
  );
}

// Lumi: antennae with glowing tips, big eyes, wings, a glowing tail, and a magnifying glass.
const LUMI = [
  '....yy......yy...........',
  '....yy......yy...........',
  '.....k......k............',
  '......k....k.......kkkkk.',
  '.....kkkkkkkk.....kWWlllk',
  '....kbbbbbbbbk...kWllllll',
  '...kbbbbbbbbbbk..klllllll',
  '...kbwwbbbbwwbk..klllllll',
  '...kbwpbbbbwpbk..klllllll',
  '...kbmbbppbbmbk...klllllk',
  '....kbbbbbbbbk...hhkkkkk.',
  '.....kkkkkkkk..hh........',
  '.cc..kbbbbbbk.hh.........',
  'cccc.kbbbbbbkh...........',
  '.cccckyyyyyyk............',
  '..ccckyYYYYyk............',
  '.....kyYYYYyk............',
  '.....kyyyyyyk............',
  '......kyyyyk.............',
  '.......kkkk..............',
  '.........................',
  '.....ssssss..............',
];
// Close the right edge of the lens rim.
const LUMI_ROWS = LUMI.map((row, y) => (y >= 5 && y <= 8 ? `${row.slice(0, -1)}k` : row));

const LUMI_PALETTE: Palette = {
  k: 'currentColor', // outline: dark on light pages, light on dark ones (.lumi in CSS)
  p: '#1d1b2e', // pupils and mouth
  b: '#4f6df5', // body
  w: '#ffffff', // eyes
  m: '#ff8fb1', // cheeks
  c: '#bfe6ff', // wings
  y: '#ffc93c', // glow
  Y: '#fff3a8', // glow, brightest
  l: '#8fe3ff', // lens glass
  W: '#ffffff', // lens shine
  h: '#9a6b3f', // handle
  s: 'rgba(0,0,0,0.18)', // shadow
};

export function Lumi({ scale = 10, className }: { scale?: number; className?: string }) {
  return <PixelArt rows={LUMI_ROWS} palette={LUMI_PALETTE} scale={scale} title="Lumi, the LumaLens firefly" className={`lumi ${className ?? ''}`} />;
}

// 8x8 icons. `a` is the accent colour, `k` the outline, `l` a light fill.
const ICON_PALETTE: Palette = { k: 'currentColor', a: '#ffc93c', l: '#8fe3ff', r: '#ff6b6b', g: '#5ed17a' };

const ICONS = {
  alarm: ['...kk...', '..kaak..', '..kaak..', '.kaaaak.', '.kaaaak.', 'kaaaaaak', 'kkkkkkkk', '...kk...'],
  camera: ['........', '..kkk...', 'kkkkkkkk', 'k..kk..k', 'k.kllk.k', 'k.kllk.k', 'k..kk..k', 'kkkkkkkk'],
  scroll: ['.kkkkkk.', 'kllllllk', '.kaaaak.', '.k....k.', '.kaaa.k.', '.k....k.', '.kaaaak.', 'kkkkkkkk'],
  compare: ['kkk..kkk', 'kak..klk', 'kak..klk', 'kak..klk', 'kak..klk', 'kak..klk', 'kkk..kkk', '........'],
  key: ['.kkk....', 'kaaak...', 'ka.ak...', 'kaaakkkk', '.kkk.k.k', '.....k.k', '........', '........'],
  team: ['.kk..kk.', 'kaakkllk', 'kaakkllk', '.kk..kk.', 'kaakkllk', 'kaakkllk', 'kaakkllk', '........'],
  gamepad: ['........', '.kkkkkk.', 'kllllllk', 'klkllrlk', 'kkkklglk', 'klkllllk', '.kk..kk.', '........'],
  check: ['........', '.......g', '......gg', 'g....gg.', 'gg..gg..', '.gggg...', '..gg....', '........'],
} as const;

export type IconName = keyof typeof ICONS;

export function PixelIcon({ name, scale = 4 }: { name: IconName; scale?: number }) {
  return <PixelArt rows={[...ICONS[name]]} palette={ICON_PALETTE} scale={scale} className="pixel-icon" />;
}
