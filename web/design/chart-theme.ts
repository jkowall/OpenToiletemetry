import { paletteFor, type Palette } from '#source/ui-core/lib/theme.ts'

/** Resolve tokens once per plot build. The Plot helpers accept a palette of SVG paints. */
export function chartPalette(light: boolean): Palette {
  const colors = getComputedStyle(document.documentElement)
  const token = (name: string) => colors.getPropertyValue('--' + name).trim()
  return {
    ...paletteFor(!light),
    surface: token('surface'), ink: token('text'), inkSoft: token('muted'), grid: token('line'),
    urine: token('accent'), stool: token('modeled'), both: token('derived'),
    measured: token('measured'), derived: token('derived'), modeled: token('modeled'),
    ref: token('muted'), warn: token('modeled'), hatch: token('muted'), gap: token('raised'),
    seq: [token('accent-soft'), token('accent')],
  }
}
