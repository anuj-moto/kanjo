'use client';
import type { ComponentProps } from 'react';
import { ThemeProvider as NextThemes } from 'next-themes';

/** Light or dark follows the phone unless the person picks one in My account (kept in this browser only). */
export function ThemeProvider(props: ComponentProps<typeof NextThemes>) {
  return (
    <NextThemes
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      enableColorScheme={false}
      storageKey="kanjo-theme"
      {...props}
    />
  );
}
