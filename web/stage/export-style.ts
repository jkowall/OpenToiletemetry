import type { DisplayKind } from '../../src/skins/shared/scene-info.ts'
import { MONO } from '../design/typography.ts'

// Export surfaces always use the dark studio palette, independent of the host theme.
export const paper = '#171e20'
export const text = '#eef4f2'
export const muted = '#a7b7b5'
export const line = '#364245'
export const provenanceInk: Record<DisplayKind, string> = {
  measured: '#ded9f2', derived: '#95bfff', modeled: '#f3c18d', input: '#bed4ca',
}
export const monoFont = (px: number, weight = 400) => `${weight} ${px}px ${MONO}`

export function demoPlate(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.font = monoFont(size, 600)
  const pad = size * .65
  const width = ctx.measureText('DEMO').width + 2 * pad
  ctx.fillStyle = '#1f3733'
  ctx.fillRect(x, y, width, size * 1.8)
  ctx.fillStyle = '#77e5c3'
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.fillText('DEMO', x + pad, y + size * .35)
}
