'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Camera } from 'lucide-react';
import { toast } from 'sonner';
import { shrinkPhoto } from '../receive/_flow/photo';
import { addPhotoToBill } from '../record/actions';
import { Spinner } from '@/components/ui/spinner';

/** Adds the missing photo to a bill that was typed in and is waiting for review. */
export function AddPhoto({
  documentId,
  kind,
  label,
}: {
  documentId: number;
  kind: 'bill_photo' | 'goods_photo';
  label: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <label className="grid aspect-[3/4] cursor-pointer place-items-center rounded-xl border-2 border-dashed border-input/60 bg-card text-center hover:border-foreground/25 hover:bg-accent/40 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
      <input
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        aria-label={`Add the ${label.toLowerCase()}`}
        disabled={busy}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusy(true);
          try {
            const fd = new FormData();
            fd.set('photo', await shrinkPhoto(file));
            fd.set('kind', kind);
            fd.set('documentId', String(documentId));
            const r = await addPhotoToBill(fd);
            if (r.ok) {
              toast.success(`${label} added. The GM sees it with the bill.`);
              router.refresh();
            } else toast.error(r.message);
          } catch {
            toast.error('The photo couldn’t be sent. Check the connection and try again.');
          }
          setBusy(false);
        }}
      />
      {busy ? (
        <Spinner aria-label="Sending the photo" className="size-7 text-muted-foreground" />
      ) : (
        <span className="flex flex-col items-center gap-2 p-3">
          <span className="grid size-11 place-items-center rounded-md bg-muted text-foreground">
            <Camera aria-hidden className="size-5" />
          </span>
          <span className="text-sm font-semibold">Add {label.toLowerCase()}</span>
        </span>
      )}
    </label>
  );
}
