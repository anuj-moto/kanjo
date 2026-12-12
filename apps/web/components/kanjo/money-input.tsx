import type { ComponentProps } from 'react';
import { cn } from 'cn';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';

/** An amount in rupees: the ₹ sits inside the field, the phone opens its number pad. The value is the typed text, unchanged. */
export function MoneyInput({
  className,
  size = 'default',
  ...props
}: Omit<ComponentProps<'input'>, 'size'> & { size?: 'default' | 'lg' }) {
  const lg = size === 'lg';
  return (
    <InputGroup className={cn(lg && 'h-16 rounded-xl', className)}>
      <InputGroupAddon className={cn(lg ? 'pl-4 text-2xl' : 'text-base')}>₹</InputGroupAddon>
      <InputGroupInput
        inputMode="decimal"
        autoComplete="off"
        className={cn('figures', lg && 'h-16 text-[1.75rem] font-semibold tracking-[-0.02em]')}
        {...props}
      />
    </InputGroup>
  );
}
