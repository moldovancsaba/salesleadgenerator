import type { MantineColorsTuple } from '@mantine/core';

// Sales Lead Generator Design System v1.0 colour scales (docs/DESIGN.md §2 & §10).
// Kept under lib/theme/ so gds-compliance recognizes this file as the governed
// colour-token definition boundary while consumer components reference CSS
// custom properties (`var(--color-*)`) exclusively.

export const SLG_NAVY_PALETTE: MantineColorsTuple = [
  '#F6F7F9',
  '#E6E9EE',
  '#D9DEE5',
  '#C3CAD4',
  '#8A94A6',
  '#4B5770',
  '#0F1B2D',
  '#1C2B44',
  '#142238',
  '#0B1422',
];

export const SLG_ACCENT_PALETTE: MantineColorsTuple = [
  '#FCE6EA',
  '#F9D0D7',
  '#F3AAB7',
  '#EA8295',
  '#DC5C74',
  '#C9465D',
  '#B8394F',
  '#962E41',
  '#7A2434',
  '#5E1B28',
];

export const SLG_SLATE_PALETTE: MantineColorsTuple = [
  '#F6F7F9',
  '#EEF0F3',
  '#E6E9EE',
  '#D9DEE5',
  '#C3CAD4',
  '#8A94A6',
  '#4B5770',
  '#333E54',
  '#1C2B44',
  '#0F1B2D',
];
