import { ImageOff } from 'lucide-react';
import { cn } from 'cn';

/** A stored bill or goods photo, through the permission-checked /evidence route. Tapping opens it full size. */
export function EvidenceImage({
  id,
  label,
  className,
  link = true,
}: {
  id: number | null | undefined;
  label: string;
  className?: string;
  link?: boolean;
}) {
  if (!id) {
    return (
      <span
        className={cn(
          'grid place-items-center rounded-xl border border-dashed bg-muted/50 p-3 text-center text-xs text-muted-foreground',
          className,
        )}
      >
        <span className="flex flex-col items-center gap-1.5">
          <ImageOff aria-hidden className="size-5" />
          No {label.toLowerCase()} kept
        </span>
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- served by our own permission-checked route
  const img = <img src={`/evidence/${id}`} alt={label} className="size-full object-cover" />;
  if (!link) return <span className={cn('block overflow-hidden rounded-xl border bg-muted', className)}>{img}</span>;
  return (
    <a
      href={`/evidence/${id}`}
      target="_blank"
      rel="noreferrer"
      className={cn('block overflow-hidden rounded-xl border bg-muted transition-opacity hover:opacity-90', className)}
    >
      {img}
    </a>
  );
}
