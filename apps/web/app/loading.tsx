import { Wordmark } from '@/components/kanjo/brand';
import { PRODUCT_NAME } from '@/lib/brand';

/**
 * The start screen: the wordmark on the page, the green macron of its ō dropping into place. If the first screen takes a
 * while, a quiet line says what's happening; nothing more.
 */
export default function Starting() {
  return (
    <div
      role="status"
      aria-label={`Starting ${PRODUCT_NAME}`}
      className="fixed inset-0 z-50 grid place-items-center bg-background text-foreground"
    >
      <Wordmark animated className="text-[4.5rem]" />
      <p className="absolute bottom-[calc(env(safe-area-inset-bottom)+2.5rem)] animate-in text-sm text-muted-foreground fade-in-0 [animation-delay:1800ms] [animation-duration:600ms] [animation-fill-mode:both]">
        Getting everything ready…
      </p>
    </div>
  );
}
