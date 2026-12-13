'use client';
import { useEffect, useState, type ReactNode } from 'react';
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

/**
 * A panel that asks why before doing something that needs a reason: declining an order, cancelling or voiding a dish,
 * refusing a request, reopening a bill. `optional` makes the note optional (a refusal's note). `children` sits above
 * the reason, for anything else the action needs (how many, an amount).
 */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  label = 'Reason',
  placeholder,
  confirm,
  busy,
  problem,
  optional,
  destructive,
  onConfirm,
  children,
  extraValid = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  label?: string;
  placeholder?: string;
  confirm: string;
  busy: boolean;
  problem: string | null;
  optional?: boolean;
  destructive?: boolean;
  onConfirm: (reason: string) => void;
  children?: ReactNode;
  extraValid?: boolean;
}) {
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  const r = reason.trim();
  const valid = (optional ? r.length <= 200 : r.length >= 3 && r.length <= 200) && extraValid;
  const fieldId = `reason-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} repositionInputs={false}>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
            {description ? <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription> : null}
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-4">
            {children}
            <div>
              <Label htmlFor={fieldId} className="font-semibold">
                {optional ? `${label} (optional)` : label}
              </Label>
              <Textarea
                id={fieldId}
                rows={3}
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={placeholder}
                className="mt-2"
              />
              {!optional ? <p className="mt-1.5 text-sm text-muted-foreground">At least 3 characters.</p> : null}
            </div>
            {problem ? (
              <p role="alert" className="text-sm font-medium text-destructive">
                {problem}
              </p>
            ) : null}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button
              size="lg"
              variant={destructive ? 'destructive' : 'default'}
              disabled={busy || !valid}
              onClick={() => onConfirm(r)}
            >
              {busy ? <Spinner aria-hidden /> : null}
              {confirm}
            </Button>
            <Button size="lg" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              Not now
            </Button>
          </ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
