// The Kanjō mark, the picture on the tile and the app icon: a lowercase k in Fraunces (144pt optical size, bold, fully
// soft) under a leaf-green bar, the macron of the ō in the wordmark. Outlined so it draws the same everywhere (screens,
// icons, PDFs) without loading a font. 100 units to the em: the bar's top is at y 0 and the k sits on y 94. The k was
// generated from the font with fontkit; Fraunces is under the SIL Open Font Licence.
export const MARK = {
  k: 'M4.2 94Q2.5 94 1.55 93.1Q0.6 92.2 0.6 90.6Q0.6 89.35 1.1 88.53Q1.6 87.7 2.6 87L3.5 86.6Q4.25 86.15 4.58 85.33Q4.9 84.5 4.9 82.3L4.9 34.75Q4.9 32.95 4.53 32.23Q4.15 31.5 3.25 31.05L2.05 30.8Q0.9 30.15 0.45 29.45Q0 28.75 0 27.7Q0 26.45 0.73 25.55Q1.45 24.65 3.35 23.9L11.45 20.7Q13.7 19.8 14.97 19.48Q16.25 19.15 17.3 19.15Q18.95 19.15 19.78 20.15Q20.6 21.15 20.6 22.8L20.6 82.3Q20.6 84.65 20.88 85.58Q21.15 86.5 21.95 87L22.95 87.5Q24.5 88.7 24.5 90.6Q24.5 94 21.25 94ZM15.7 72.5L31.95 59Q32.65 58.4 32.63 57.83Q32.6 57.25 31.85 56.75L30.65 56.15Q29.85 55.6 29.53 54.88Q29.2 54.15 29.2 53.2Q29.2 51.55 30.23 50.6Q31.25 49.65 33.1 49.65L47.95 49.65Q49.6 49.65 50.58 50.55Q51.55 51.45 51.55 53.1Q51.55 54.6 50.53 55.88Q49.5 57.15 46.55 57.55Q44.85 57.75 43.58 58.33Q42.3 58.9 40.25 60.6L18 78.85ZM33.4 61.4L47.45 83.35Q48.3 84.6 48.98 85.28Q49.65 85.95 50.55 86.6Q52.15 87.8 52.7 88.73Q53.25 89.65 53.25 90.8Q53.25 92.25 52.3 93.13Q51.35 94 49.65 94L31.25 94Q29.85 94 28.93 93.08Q28 92.15 28 90.6Q28 89.65 28.33 89Q28.65 88.35 29.35 87.8L30.35 87.2Q31.3 86.6 31.17 85.7Q31.05 84.8 29.8 82.85L21.8 70.3Z',
  // 35 wide and 11 thick with round ends, centred over the k's ink, 8 above it.
  macron: 'M14.63 0H38.63C41.66 0 44.13 2.46 44.13 5.5C44.13 8.54 41.66 11 38.63 11H14.63C11.59 11 9.13 8.54 9.13 5.5C9.13 2.46 11.59 0 14.63 0Z',
  width: 53.25,
  height: 94,
} as const;
