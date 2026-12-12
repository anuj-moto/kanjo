import { cn } from 'cn';

/**
 * A QR code drawn as an SVG on the server: `figure` is what server/tables.ts's qrFigure() makes from a link (the size in
 * modules, quiet zone included, and one path of the dark modules). Black on white whatever the theme, so it scans.
 */
export function QrCode({
  figure,
  label,
  className,
}: {
  figure: { size: number; path: string };
  label: string;
  className?: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${figure.size} ${figure.size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={cn('block bg-white', className)}
    >
      <rect width={figure.size} height={figure.size} fill="#ffffff" />
      <path d={figure.path} fill="#000000" />
    </svg>
  );
}
