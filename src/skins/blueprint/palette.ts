/**
 * Blueprint art direction: deep navy paper, fine white and cyan linework, warm amber
 * for anything modeled, and a red rubber stamp for demo data.
 */

export const MONO_STACK = '"JetBrains Mono", "IBM Plex Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace'

export const PALETTE = {
  /** sheet background, centre and edge of the radial wash */
  paperCentre: '#12386a',
  paperEdge: '#071a36',
  /** world-aligned grid */
  gridMinor: 'rgba(150, 200, 255, 0.07)',
  gridMajor: 'rgba(150, 200, 255, 0.16)',
  /** primary linework (section outlines, text) */
  ink: '#eaf3ff',
  /** secondary linework (dimensions, leaders, centre lines) */
  cyan: '#62d6ff',
  /** tertiary labels */
  dim: '#8fb4dd',
  /** fills behind labels so text stays legible over linework */
  labelFill: 'rgba(8, 28, 58, 0.88)',
  /** section hatching */
  hatch: 'rgba(170, 215, 255, 0.35)',
  /** modeled values and stool linework */
  amber: '#ffc66d',
  stoolInk: '#ffd9a6',
  stoolFill: '#0d2a52',
  /** bowl water and splash particles */
  waterParticle: 'rgba(165, 220, 255, 0.6)',
  /** Bristol 7 liquid particles when the source event carries no colour */
  liquidStool: '#c9a46a',
  /** DEMO DATA stamp */
  stamp: '#ff6b5a',
} as const

/** Colour of each provenance tag. */
export const PROVENANCE_COLOUR = {
  measured: PALETTE.ink,
  derived: PALETTE.cyan,
  modeled: PALETTE.amber,
  /** made-up playground inputs */
  input: PALETTE.dim,
  unknown: PALETTE.dim,
} as const
