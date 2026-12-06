/** An unknown or switched-off table code: nothing about whose it was, and nothing of ours. */
export default function TableNotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 text-center">
      <div className="max-w-sm">
        <h1 className="text-2xl font-bold tracking-[-0.02em]">This table’s code isn’t working</h1>
        <p className="mt-2 text-muted-foreground">Please ask your waiter.</p>
      </div>
    </main>
  );
}
