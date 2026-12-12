'use client';
import { useSyncExternalStore } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Choice, ChoiceItem } from './choice';

export const THEMES = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'Automatic', icon: Monitor },
] as const;

/** True once on the client: the chosen theme lives in this browser, so the server can't know it. */
export const useMounted = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

/** Light, dark, or whatever the phone is set to. Kept on this device only. */
export function ThemeChoice() {
  const { theme, setTheme } = useTheme();
  const mounted = useMounted();
  return (
    <Choice aria-label="Appearance" value={mounted ? (theme ?? 'system') : ''} onValueChange={setTheme}>
      {THEMES.map((t) => (
        <ChoiceItem key={t.value} value={t.value} className="h-11 gap-1.5 text-sm">
          <t.icon aria-hidden className="size-4" />
          {t.label}
        </ChoiceItem>
      ))}
    </Choice>
  );
}
