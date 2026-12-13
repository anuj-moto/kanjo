import { Skeleton } from '@/components/ui/skeleton';

/** Placeholder with the shape of a screen: title, the lead figure, a grid of figures, a list. */
export function ScreenSkeleton({ hero = true }: { hero?: boolean }) {
  return (
    <div aria-busy aria-label="Loading" className="space-y-7">
      <div className="space-y-2.5">
        <Skeleton className="h-7 w-44" />
        <Skeleton className="h-4 w-60" />
      </div>
      {hero ? (
        <div className="space-y-3 border-b pb-5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-11 w-56" />
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <div className="divide-y rounded-2xl bg-card">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3.5 px-4 py-3.5">
            <Skeleton className="size-10 rounded-md" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <Skeleton className="h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
