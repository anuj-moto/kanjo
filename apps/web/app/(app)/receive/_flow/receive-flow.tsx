'use client';
import { useEffect, useReducer, useRef, useTransition } from 'react';
import { unstable_rethrow, useSearchParams } from 'next/navigation';
import { ArrowLeft, Info } from 'lucide-react';
import { toast } from 'sonner';
import { addBillPhoto, revealBill, submitBill } from '../actions';
import { UNREACHABLE } from '@/lib/brand';
import { useHideTabBar } from '@/components/kanjo/shell/shell-context';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { newKey } from './photo';
import { DuplicateResult, MismatchResult, NotPostedResult, PostedResult, ReviewerResult } from './result';
import { ExpectedToday } from './expected';
import { DetailsStep, LinesStep, PhotosStep, ReviewStep, SupplierStep, TotalStep, type Supplier } from './steps';
import {
  canContinue,
  fixStepFor,
  initFlow,
  isStep,
  reducer,
  stepsFor,
  type ExpectedItem,
  type Photo,
  type PhotoKind,
  type Step,
} from './state';
import { usedLines } from '@/components/kanjo/bill/fields';
import { Notice } from '@/components/kanjo/notice';
import { Spinner } from '@/components/ui/spinner';

const COPY: Record<Step, { title: string; hint: string }> = {
  photos: { title: 'Receive a bill', hint: '' },
  total: {
    title: 'Total printed on the bill',
    hint: 'Type it exactly as printed. Claude’s reading is shown only after this.',
  },
  supplier: { title: 'Who is it from?', hint: '' },
  details: { title: 'Bill details', hint: 'How it was paid, and what is printed at the top.' },
  lines: { title: 'Bill lines', hint: 'Each line is checked: quantity times price, and the lines against the total.' },
  review: { title: 'Check and post', hint: 'Tap Edit on anything that is wrong.' },
};

export function ReceiveFlow({
  suppliers,
  expected,
  initialKey,
  billDate,
  businessDayLabel,
  outletName,
  readOnly,
}: {
  suppliers: Supplier[];
  expected: ExpectedItem[];
  initialKey: string;
  billDate: string;
  businessDayLabel: string;
  outletName: string;
  readOnly: boolean;
}) {
  // The server's key seeds the first bill. It is never used as a React key: posting re-renders this page with a new one.
  const [flow, dispatch] = useReducer(reducer, { key: initialKey, billDate }, initFlow);
  const [busy, startTransition] = useTransition();
  const { step, draft, result } = flow;
  const steps = stepsFor(draft);
  const index = Math.max(steps.indexOf(step), 0);

  // The bottom action bar and the floating tab bar share the same spot. On the first step the tab bar stays (so the
  // receiver can still leave) until both photos are kept; then it steps aside and Continue takes its place.
  const inFlow = step !== 'photos' || canContinue('photos', draft);
  const actionBar = inFlow && step !== 'supplier';
  useHideTabBar(!result && inFlow);
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step, result]);

  // Each step has its own address (?step=total), so the phone's back button steps back instead of losing the bill.
  const urlStep = useSearchParams().get('step');
  const firstSync = useRef(true);
  useEffect(() => {
    const actual = new URLSearchParams(window.location.search).get('step');
    if (firstSync.current) {
      firstSync.current = false;
      if (actual) window.history.replaceState(null, '', '/receive'); // a reload starts a fresh bill
      return;
    }
    dispatch({ type: 'sync', step: isStep(actual) ? actual : 'photos' });
  }, [urlStep]);
  useEffect(() => {
    const actual = new URLSearchParams(window.location.search).get('step') ?? 'photos';
    if (actual !== step) window.history.pushState(null, '', step === 'photos' ? '/receive' : `/receive?step=${step}`);
  }, [step]);

  // Photo previews are object URLs; give them back when the screen goes away.
  const photos = useRef<(Photo | null)[]>([]);
  useEffect(() => {
    photos.current = [draft.billPhoto, draft.goodsPhoto];
  }, [draft.billPhoto, draft.goodsPhoto]);
  useEffect(() => () => photos.current.forEach((p) => p && URL.revokeObjectURL(p.url)), []);

  const guard = (work: () => Promise<void>) =>
    startTransition(async () => {
      try {
        await work();
      } catch (e) {
        unstable_rethrow(e); // a signed-out session redirects to sign-in
        toast.error(UNREACHABLE);
      }
    });

  // Each photo is stored the moment it is taken; the bill itself is created with the first one.
  const setPhoto = async (kind: PhotoKind, file: File) => {
    const old = draft[kind];
    if (old) URL.revokeObjectURL(old.url);
    const url = URL.createObjectURL(file);
    dispatch({ type: 'photo', kind, photo: { file, url, upload: 'saving' } });
    const fd = new FormData();
    fd.set('photo', file);
    fd.set('kind', kind === 'billPhoto' ? 'bill_photo' : 'goods_photo');
    fd.set('docKey', flow.key);
    try {
      const r = await addBillPhoto(fd);
      dispatch(
        r.ok
          ? { type: 'photo-done', kind, url, evidenceId: r.evidenceId, documentId: r.documentId }
          : { type: 'photo-done', kind, url, error: r.message },
      );
    } catch (e) {
      unstable_rethrow(e);
      dispatch({
        type: 'photo-done',
        kind,
        url,
        error: 'The photo couldn’t be sent. Check the connection and take it again.',
      });
    }
  };

  const next = () => {
    if (!canContinue(step, draft)) return;
    if (step === 'total' && !draft.revealed) {
      if (readOnly || !draft.documentId) return;
      const documentId = draft.documentId;
      guard(async () => {
        const r = await revealBill(documentId, draft.typedTotal);
        if (r.kind === 'invalid') dispatch({ type: 'banner', message: r.message });
        else
          dispatch(
            r.reader === 'on'
              ? { type: 'revealed', reader: 'on', reading: r.prefill }
              : { type: 'revealed', reader: r.reader, ...(r.message ? { note: r.message } : {}) },
          );
      });
      return;
    }
    dispatch({ type: 'next' });
  };

  const send = (opts: { sendToReviewer?: boolean; duplicateOverride?: boolean } = {}) => {
    if (!draft.documentId) return;
    const documentId = draft.documentId;
    guard(async () => {
      const r = await submitBill({
        documentId,
        supplierId: draft.supplierId ?? '',
        invoiceNo: draft.invoiceNo,
        noInvoiceNo: draft.noInvoiceNo,
        billDate: draft.billDate,
        mode: draft.mode ?? '',
        lines: draft.lines,
        orderId: draft.orderId,
        ...opts,
      });
      dispatch({ type: 'result', result: r });
    });
  };
  const another = () => {
    [draft.billPhoto, draft.goodsPhoto].forEach((p) => p && URL.revokeObjectURL(p.url));
    dispatch({ type: 'reset', key: newKey(), billDate });
  };
  const retake = () => {
    if (draft.billPhoto) URL.revokeObjectURL(draft.billPhoto.url);
    dispatch({ type: 'retake' });
  };

  if (result?.kind === 'posted') return <PostedResult result={result} onAnother={another} />;
  if (result?.kind === 'exception') return <ReviewerResult result={result} onAnother={another} />;
  if (result?.kind === 'checked') {
    const flags = result.outcome.flags;
    if (result.outcome.verdict === 'blocked')
      return (
        <DuplicateResult
          result={result}
          asking={busy}
          onAnother={another}
          onAsk={() => send({ duplicateOverride: true })}
        />
      );
    if (
      !flags.includes('missing') &&
      flags.some((f) => f === 'typed_differs' || f === 'reads_disagree' || f === 'unreadable')
    ) {
      return (
        <MismatchResult
          result={result}
          readTotals={draft.reading?.totals ?? [null, null]}
          sending={busy}
          onRetake={retake}
          onSend={() => send({ sendToReviewer: true })}
        />
      );
    }
    return (
      <NotPostedResult
        result={result}
        onReview={() => dispatch({ type: 'goto', step: 'review' })}
        onFix={(c) => dispatch({ type: 'goto', step: fixStepFor(c, draft), returnTo: 'review' })}
      />
    );
  }
  const supplierName = suppliers.find((s) => s.id === draft.supplierId)?.name ?? 'Not chosen';
  const readingNote =
    step !== 'photos' && step !== 'total' && draft.revealed
      ? draft.reader === 'on'
        ? 'Filled in from Claude’s reading. Check anything marked against the paper.'
        : (draft.readerNote ?? 'Claude’s reading is switched off here. Fill this in from the paper.')
      : null;

  return (
    <div>
      <div className="mb-5">
        <div className="flex h-11 items-center gap-1">
          {index > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="-ml-3"
              aria-label="Back"
              onClick={() => dispatch({ type: 'back' })}
            >
              <ArrowLeft aria-hidden className="size-5" />
            </Button>
          ) : null}
          <span className="text-sm font-medium text-muted-foreground">
            Step {index + 1} of {steps.length}
          </span>
        </div>
        <Progress
          value={((index + 1) / steps.length) * 100}
          aria-label={`Step ${index + 1} of ${steps.length}`}
          className="h-1.5"
        />
        <h1 className="mt-5 font-title text-xl font-semibold">{COPY[step].title}</h1>
        <p className="mt-1 text-muted-foreground">
          {step === 'photos'
            ? `Goes into ${businessDayLabel}'s books at ${outletName}. Start with a photo of the bill and one of the goods.`
            : step === 'supplier'
              ? draft.reader === 'on'
                ? 'The printed name didn’t match a supplier on the list.'
                : 'Pick the supplier from the list.'
              : COPY[step].hint}
        </p>
        {readingNote ? (
          <Notice tone="info" className="mt-3">
            {readingNote}
          </Notice>
        ) : null}
      </div>

      {flow.banner ? (
        <Notice tone="stop" className="mb-4">
          {flow.banner}
        </Notice>
      ) : null}

      {step === 'photos' && expected.length ? (
        <ExpectedToday
          expected={expected}
          selected={draft.orderId}
          readOnly={readOnly}
          onSelect={(e) =>
            dispatch({ type: 'order', order: e ? { orderId: e.orderId, supplierId: e.supplierId } : null })
          }
        />
      ) : null}
      {step === 'photos' ? <PhotosStep draft={draft} onPhoto={setPhoto} /> : null}
      {step === 'total' ? (
        <TotalStep
          value={draft.typedTotal}
          locked={draft.totalLocked}
          onChange={(v) => dispatch({ type: 'set', patch: { typedTotal: v } })}
          onEnter={next}
        />
      ) : null}
      {step === 'supplier' ? (
        <SupplierStep
          suppliers={suppliers}
          selected={draft.supplierId}
          printed={draft.reading?.supplier.value || null}
          onPick={(id) => {
            dispatch({ type: 'set', patch: { supplierId: id } });
            dispatch({ type: 'next' });
          }}
        />
      ) : null}
      {step === 'details' ? <DetailsStep draft={draft} onChange={(patch) => dispatch({ type: 'set', patch })} /> : null}
      {step === 'lines' ? (
        <LinesStep draft={draft} onLines={(lines) => dispatch({ type: 'set', patch: { lines } })} />
      ) : null}
      {step === 'review' ? (
        <>
          <ReviewStep
            draft={draft}
            supplierName={supplierName}
            order={expected.find((e) => e.orderId === draft.orderId) ?? null}
            onEdit={(s) => dispatch({ type: 'goto', step: s, returnTo: 'review' })}
          />
          <p className="mt-4 flex gap-2 text-sm text-muted-foreground">
            <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
            Goes into {businessDayLabel}&apos;s books at {outletName} only if every check passes. Otherwise it waits for
            the GM.
          </p>
          {readOnly ? (
            <p className="mt-2 text-sm font-medium text-warning">
              You are viewing as someone else, so posting is switched off.
            </p>
          ) : null}
        </>
      ) : null}

      {actionBar ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-background/60 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] backdrop-blur-2xl backdrop-saturate-150 md:static md:mt-8 md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
          <div className="mx-auto max-w-2xl">
            {step === 'review' ? (
              <Button size="lg" className="w-full" disabled={readOnly || busy} onClick={() => send()}>
                {busy ? (
                  <>
                    <Spinner aria-hidden />
                    Checking and posting
                  </>
                ) : (
                  'Post bill'
                )}
              </Button>
            ) : (
              <Button
                size="lg"
                className="w-full"
                disabled={!canContinue(step, draft) || busy || (step === 'total' && !draft.revealed && readOnly)}
                onClick={next}
              >
                {busy && step === 'total' ? (
                  <>
                    <Spinner aria-hidden />
                    Reading the bill
                  </>
                ) : flow.returnTo ? (
                  'Back to review'
                ) : step === 'lines' && usedLines(draft.lines).length === 0 ? (
                  'Skip lines'
                ) : (
                  'Continue'
                )}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
