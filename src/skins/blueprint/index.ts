/**
 * Blueprint skin: the replay as a technical drawing. Navy sheet, fine white and cyan
 * linework, a world-aligned centimetre grid, the bowl as a hatched cross-section with
 * dimension lines and callouts, a dashed ballistic urine trajectory, stool bodies as
 * outlined capsules with Bristol tags, and a title block.
 */
import type { Skin } from '../../contracts/sim.ts'
import { drawBlueprint } from './render.ts'

export const skin: Skin = {
  id: 'blueprint',
  name: 'Blueprint',
  draw(ctx, view, snapshot, geometry, script, opts) {
    drawBlueprint(ctx, view, snapshot, geometry, script, opts)
  },
}
