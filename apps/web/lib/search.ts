// How a typed search finds things, the same on the screen and on the server: case and accents don't matter, and every
// word typed must appear somewhere in what the thing can be found by.

/** Folds case and accents, so "cafe" finds "Tapri Corner Café". */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();

export const matches = (q: string, text: string) => {
  const t = fold(text);
  return fold(q)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => t.includes(w));
};
