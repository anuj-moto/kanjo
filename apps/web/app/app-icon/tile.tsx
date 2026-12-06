import { MARK } from '@/components/ki/wordmark-paths';

// Drawn by next/og for the home-screen icons, so inline styles only (ImageResponse has no stylesheet), and the tile's
// own colours: forest #16191c, the k white, and the leaf green that reads on the dark tile (#3cc48d), as in icon.svg.
/** The mark as a full-bleed tile `size` pixels square. `inset` keeps room around it, for maskable icons. */
export function AppIconTile({ size, inset = 0 }: { size: number; inset?: number }) {
  const h = size * (1 - inset * 2) * 0.625;
  const w = (MARK.width / MARK.height) * h;
  return (
    <div style={{ width: size, height: size, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#16191c' }}>
      <svg width={w} height={h} viewBox={`0 0 ${MARK.width} ${MARK.height}`}>
        <path d={MARK.k} fill="#ffffff" />
        <path d={MARK.macron} fill="#3cc48d" />
      </svg>
    </div>
  );
}
