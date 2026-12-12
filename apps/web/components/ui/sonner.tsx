'use client';

import type { CSSProperties } from 'react';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

// Top of the screen, so a message never sits under a thumb or the tab bar. Follows the light or dark choice.
function Toaster(props: ToasterProps) {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      position="top-center"
      offset={{ top: 'calc(env(safe-area-inset-top) + 12px)' }}
      mobileOffset={{ top: 'calc(env(safe-area-inset-top) + 8px)' }}
      // A dark ink pill with a green tick, the same in light and dark: news, not decoration.
      style={
        {
          '--normal-bg': '#1b1d20',
          '--normal-text': '#f2f3f5',
          '--normal-border': 'transparent',
          '--success-bg': '#1b1d20',
          '--success-text': '#f2f3f5',
          '--success-border': 'transparent',
          '--error-bg': '#3b0f0b',
          '--error-text': '#ffe9e6',
          '--error-border': 'transparent',
          '--border-radius': '1.25rem',
        } as CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: '!gap-3 !px-4 !py-3.5 !text-[0.9375rem] !font-medium !shadow-lg',
          icon: '!text-[#3cc48d] [&_svg]:!size-5',
        },
      }}
      richColors={false}
      {...props}
    />
  );
}

export { Toaster };
