/**
 * Chart palettes as plain hex. SVG presentation attributes do not resolve CSS variables, so
 * chart colours are passed to Observable Plot from here; page chrome uses CSS variables in web/design/base.css.
 * Categorical slots 1 to 3 of the reference palette validate for all-pairs use (scatter, dots)
 * in both modes; kind identity also rides on marker shape and legends, never colour alone.
 */
export interface Palette {
  dark: boolean
  surface: string
  ink: string
  inkSoft: string
  grid: string
  urine: string
  stool: string
  both: string
  /** sequential ramp, light to dark (or dark to light on the dark surface) */
  seq: [string, string]
  measured: string
  derived: string
  modeled: string
  hatch: string
  gap: string
  /** neutral reference line colour */
  ref: string
  warn: string
}

export const LIGHT: Palette = {
  dark: false,
  surface: '#ffffff',
  ink: '#191919',
  inkSoft: '#666666',
  grid: '#e7e7e7',
  urine: '#257de0',
  stool: '#f47230',
  both: '#00b894',
  seq: ['#cce3fd', '#0e3d7e'],
  measured: '#006c10',
  derived: '#1757ac',
  modeled: '#b34a0f',
  hatch: '#9c9c9c',
  gap: '#efefef',
  ref: '#666666',
  warn: '#b34a0f',
}

export const DARK: Palette = {
  dark: true,
  surface: '#191919',
  ink: '#efefef',
  inkSoft: '#9c9c9c',
  grid: '#303030',
  urine: '#338ced',
  stool: '#e76624',
  both: '#00a888',
  seq: ['#1757ac', '#cce3fd'],
  measured: '#53c556',
  derived: '#6aabf1',
  modeled: '#f18a59',
  hatch: '#6a6a6a',
  gap: '#262626',
  ref: '#9c9c9c',
  warn: '#f18a59',
}

export function paletteFor(dark: boolean): Palette {
  return dark ? DARK : LIGHT
}
