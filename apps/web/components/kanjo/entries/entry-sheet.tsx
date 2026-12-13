'use client';
import type { ReactNode } from 'react';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from '../responsive-dialog';

/** A list row that opens its details in a panel. Row and details are rendered on the server. */
export function EntrySheet({
  row,
  title,
  description,
  children,
  defaultOpen,
}: {
  row: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <ResponsiveDialog defaultOpen={defaultOpen}>
      <ResponsiveDialogTrigger asChild>
        <button
          type="button"
          className="block w-full text-left transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none"
        >
          {row}
        </button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent>
        <div className="mx-auto w-full max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          {children}
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
