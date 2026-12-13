/** While the table loads: the page's shape in plain grey, nothing of ours (the app's own start screen shows its wordmark). */
export default function GuestLoading() {
  return (
    <div role="status" aria-label="Loading the menu" className="min-h-dvh">
      <div className="h-[calc(env(safe-area-inset-top)+5.75rem)] bg-muted" />
      <div className="mx-auto max-w-xl space-y-3 px-4 pt-8">
        <div className="h-6 w-24 animate-pulse rounded-md bg-muted" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
        ))}
      </div>
    </div>
  );
}
