/** Art direction for the clay skin: warm pastels, chunky warm-brown outlines. */
import type { Rgb } from './color.ts'

export const FONT_FAMILY =
  '"Nunito", "Varela Round", "Quicksand", "Arial Rounded MT Bold", ui-rounded, system-ui, sans-serif'

export function font(px: number, weight = 800): string {
  const size = Number.isFinite(px) && px > 0 ? px : 12
  return `${weight} ${size.toFixed(1)}px ${FONT_FAMILY}`
}

export const PALETTE = {
  backdropTop: '#fde8cf',
  backdropBottom: '#f6c9a4',
  floor: '#e7a97f',
  outline: '#5b3a29',
  ink: '#4a2f22',
  ceramic: '#fffaf1',
  ceramicShade: '#eadfcd',
  ceramicInside: '#e9dcc6',
  seat: '#9fdcc8',
  seatShade: '#6fb9a2',
  lid: '#b8e6d6',
  waterBase: { r: 168, g: 222, b: 236 } as Rgb,
  neutralFluid: { r: 205, g: 236, b: 246 } as Rgb,
  urineFallback: { r: 240, g: 206, b: 90 } as Rgb,
  paper: '#fffdf5',
  paperEdge: '#c9b89c',
  swirl: { r: 235, g: 250, b: 255 } as Rgb,
  sticker: '#fffaf0',
  bubble: '#fffdf8',
  demo: '#ff8f6b',
  demoInk: '#ffffff',
} as const

/** Clay browns per Bristol type 1..7, darkest (firmest) to lightest. */
const STOOL_BROWNS: readonly string[] = [
  '#5e3b24',
  '#6c432a',
  '#7b4d2e',
  '#8b5a34',
  '#9a6a3e',
  '#a8794a',
  '#b48a58',
]

/** Normalise any Bristol value to an integer 1..7; unknown values draw as type 4. */
export function bristolType(bristol: number): number {
  if (!Number.isFinite(bristol)) return 4
  const n = Math.round(bristol)
  return n < 1 || n > 7 ? 4 : n
}

export function stoolColor(bristol: number): string {
  return STOOL_BROWNS[bristolType(bristol) - 1] ?? '#8b5a34'
}

/** Provenance chip styling. Each kind differs in text, shape and fill, not just hue. */
export const PROVENANCE = {
  measured: { tag: 'MEASURED', color: '#3e9c6f', shape: 'dot' },
  derived: { tag: 'DERIVED', color: '#4f7fd0', shape: 'diamond' },
  modeled: { tag: 'MODELED', color: '#c0752f', shape: 'ring' },
  /** made-up playground inputs: never shown as measured */
  input: { tag: 'MADE-UP', color: '#7a6a8c', shape: 'dot' },
} as const

export type ProvenanceStyle = (typeof PROVENANCE)[keyof typeof PROVENANCE]

/** Unknown kinds are shown as modeled: never present an unverified value as measured. */
export function provenanceStyle(kind: unknown): ProvenanceStyle {
  if (kind === 'measured') return PROVENANCE.measured
  if (kind === 'derived') return PROVENANCE.derived
  if (kind === 'input') return PROVENANCE.input
  return PROVENANCE.modeled
}
