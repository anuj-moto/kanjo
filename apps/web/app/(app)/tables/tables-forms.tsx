'use client';
import { useState } from 'react';
import { Pencil, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { ConfirmButton } from '@/components/kanjo/confirm-button';
import { Notice } from '@/components/kanjo/notice';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { useAct } from '@/components/kanjo/menu/use-act';
import type { TableRow } from '@/server/tables';
import { tableName } from '@/components/kanjo/floor/lines';
import { replaceCodeAction, saveTableAction } from './actions';

/** Add a table, or change one: its name as guests and waiters say it, its seats, and whether it's in use. */
export function TableButton({ table }: { table?: TableRow }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState(table?.label ?? '');
  const [seats, setSeats] = useState(table?.seats?.toString() ?? '');
  const [active, setActive] = useState(table?.active ?? true);
  const { busy, problem, setProblem, run } = useAct();
  const reset = () => {
    setLabel(table?.label ?? '');
    setSeats(table?.seats?.toString() ?? '');
    setActive(table?.active ?? true);
    setProblem(null);
    setOpen(true);
  };
  return (
    <>
      {table ? (
        <Button size="icon-sm" variant="ghost" aria-label={`Edit ${tableName(table.label)}`} onClick={reset}>
          <Pencil aria-hidden />
        </Button>
      ) : (
        <Button size="sm" onClick={reset}>
          <Plus aria-hidden />
          Add
        </Button>
      )}
      <ResponsiveDialog open={open} onOpenChange={setOpen} repositionInputs={false}>
        <ResponsiveDialogContent>
          <div className="mx-auto w-full max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{table ? tableName(table.label) : 'Add a table'}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                {table
                  ? 'Its QR code stays the same.'
                  : 'It gets its own QR code at once. Print it from the sheet and stick it on the table.'}
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <div className="space-y-4 px-5">
              <div>
                <Label htmlFor="t-label" className="font-semibold">
                  Table name
                </Label>
                <Input
                  id="t-label"
                  className="mt-2"
                  maxLength={20}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="9, or Terrace 2"
                />
              </div>
              <div>
                <Label htmlFor="t-seats" className="font-semibold">
                  Seats (optional)
                </Label>
                <Input
                  id="t-seats"
                  inputMode="numeric"
                  maxLength={2}
                  className="mt-2 w-28 figures"
                  value={seats}
                  onChange={(e) => setSeats(e.target.value.replace(/\D/g, ''))}
                  placeholder="4"
                />
              </div>
              {table ? (
                <label
                  htmlFor="t-active"
                  className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3"
                >
                  <span className="min-w-0">
                    <span className="block font-medium">In use</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">
                      Switched off, its code opens nothing and it leaves the floor. A table with an open bill can&apos;t
                      be switched off.
                    </span>
                  </span>
                  <Switch id="t-active" checked={active} onCheckedChange={setActive} />
                </label>
              ) : null}
              {problem ? <Notice tone="stop">{problem}</Notice> : null}
            </div>
            <ResponsiveDialogFooter>
              <Button
                size="lg"
                disabled={busy || !label.trim()}
                onClick={() =>
                  run(
                    () => saveTableAction({ id: table?.id ?? null, label, seats, active }),
                    table ? 'Table saved' : `${tableName(label.trim())} added`,
                    () => setOpen(false),
                  )
                }
              >
                {busy ? <Spinner aria-hidden /> : null}
                {table ? 'Save' : 'Add table'}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}

/** A new code for a lost, damaged or copied one: the printed code stops working at once, so it asks first. */
export function ReplaceCode({ id, label }: { id: string; label: string }) {
  const { busy, problem, run } = useAct();
  return (
    <div>
      <ConfirmButton
        size="sm"
        variant="outline"
        disabled={busy}
        destructive
        title={`Replace ${tableName(label)}'s code?`}
        description="The printed code stops working at once: a guest who scans it sees nothing. Print the new code and stick it on the table."
        confirm="Replace code"
        onConfirm={() =>
          run(() => replaceCodeAction(id), `${tableName(label)} has a new code. Print it from the sheet.`)
        }
      >
        {busy ? <Spinner aria-hidden /> : <RefreshCw aria-hidden />}Replace code
      </ConfirmButton>
      {problem ? (
        <p role="alert" className="mt-1.5 text-sm font-medium text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
