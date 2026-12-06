'use client';
import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Notice } from '@/components/ki/notice';

/**
 * Shown when Kanjō stops cash that is more than the till should hold. The message says how much the till should hold;
 * the note says where the cash came from (today's takings, usually) and is kept with the record.
 */
export function TillNote({ message, value, onChange }: { message: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="space-y-3">
      <Notice tone="wait" title="More cash than the till holds">{message}</Notice>
      <div>
        <Label htmlFor={id} className="font-semibold">Where the cash came from</Label>
        <Input id={id} autoFocus className="mt-2" value={value} onChange={(e) => onChange(e.target.value)} placeholder="For example: from today's takings" />
      </div>
    </div>
  );
}
