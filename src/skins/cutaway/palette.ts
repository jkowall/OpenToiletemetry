/** Flat, light, high-contrast palette for the cutaway skin. */
import type { MetricKind } from '../../contracts/derived.ts'

export const PALETTE = {
  background: '#f4f6f9',
  stageBackdrop: '#ffffff',
  floor: '#c7cfda',
  porcelain: '#ffffff',
  porcelainEdge: '#b9c3cf',
  section: '#dde3eb',
  sectionEdge: '#6f7d8f',
  seat: '#eef1f5',
  trapAir: '#eef2f6',
  waterClear: '#cfe6f2',
  waterSurface: '#5b93b5',
  splash: '#8cc3de',
  rinse: '#a8d4ec',
  swirl: '#ffffff',
  marker: '#6b7785',
  text: '#1d2733',
  textMuted: '#55616f',
  card: '#ffffff',
  cardEdge: '#d3dae3',
  caption: '#1d2733',
  captionText: '#ffffff',
  footer: '#e9edf2',
  watermark: '#c0392b',
  paper: '#ffffff',
  paperSoaked: '#c4cad1',
  paperEdge: '#8e99a6',
  liquidStool: '#8b5e34',
} as const

/** Provenance badge: colour plus a three-letter abbreviation, so colour is never the only cue. */
export const PROVENANCE: Record<MetricKind | 'input', { fill: string; text: string; abbr: string; label: string }> = {
  measured: { fill: '#1f7a4d', text: '#ffffff', abbr: 'MEA', label: 'measured' },
  /** made-up playground inputs: never shown as measured */
  input: { fill: '#5d6470', text: '#ffffff', abbr: 'INP', label: 'made-up input' },
  derived: { fill: '#2459a8', text: '#ffffff', abbr: 'DER', label: 'derived' },
  modeled: { fill: '#9a4f12', text: '#ffffff', abbr: 'MOD', label: 'modeled' },
}

/** Body colour by Bristol type (index 1..7), darker and firmer at low types. */
export const BRISTOL_FILL = ['#7a4e2d', '#4f3220', '#5e3b23', '#6f4628', '#7a4e2d', '#8a5c35', '#99693e', '#a2733f']

export function bristolFill(bristol: number): string {
  const i = Math.round(bristol)
  return BRISTOL_FILL[i >= 1 && i <= 7 ? i : 0]!
}

export function provenanceFor(kind: string): (typeof PROVENANCE)[MetricKind] {
  return (PROVENANCE as Record<string, (typeof PROVENANCE)[MetricKind]>)[kind] ?? PROVENANCE.modeled
}
