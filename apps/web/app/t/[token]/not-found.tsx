/** An unknown or switched-off table code: nothing about whose it was, and nothing of ours. */
export default function TableNotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 text-center">
      <div className="max-w-sm">
        <h1 className="font-title text-xl leading-tight font-semibold">This table’s code isn’t working</h1>
        <p className="mt-2 text-muted-foreground">Please ask your waiter.</p>
      </div>
    </main>
  );
}
