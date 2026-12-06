'use client';

/** The table didn't load (the database didn't answer): a plain retry, instead of the app's own error screen and name. */
export default function GuestError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="grid min-h-dvh place-items-center px-6 text-center">
      <div className="max-w-sm">
        <h1 className="text-2xl font-bold tracking-[-0.02em]">The menu didn’t load</h1>
        <p className="mt-2 text-muted-foreground">Check your connection and try again, or ask your waiter.</p>
        <button type="button" onClick={() => retry()}
          className="mt-8 h-12 w-full rounded-xl border border-input bg-card font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground">
          Try again
        </button>
      </div>
    </main>
  );
}
