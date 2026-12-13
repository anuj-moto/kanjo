'use client';
import { useState } from 'react';
import { Combobox, type ComboOption } from '@/components/kanjo/combobox';

/** One of the entries filters: the app's own picker, posting its value with the form like a native field would. */
export function FilterPick({
  id,
  name,
  initial,
  options,
  placeholder,
  searchPlaceholder,
  title,
}: {
  id: string;
  name: string;
  initial: string;
  options: ComboOption[];
  placeholder: string;
  searchPlaceholder: string;
  title: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Combobox
      id={id}
      name={name}
      value={value}
      onValueChange={setValue}
      options={options}
      placeholder={placeholder}
      searchPlaceholder={searchPlaceholder}
      title={title}
      className="mt-2"
    />
  );
}
