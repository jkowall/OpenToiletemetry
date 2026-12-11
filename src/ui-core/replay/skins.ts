/** The skins the replay offers, in picker order. Each module exports `skin`. */
import type { Skin } from '../../contracts/sim.ts'
import { skin as blueprint } from '../../skins/blueprint/index.ts'
import { skin as clay } from '../../skins/clay/index.ts'
import { skin as cutaway } from '../../skins/cutaway/index.ts'

export const SKINS: readonly Skin[] = [cutaway, blueprint, clay]

export const DEFAULT_SKIN_ID = 'cutaway'

/** The skin with this id, or the default when the id is unknown or missing. */
export function resolveSkin(id: unknown, skins: readonly Skin[] = SKINS): Skin {
  return skins.find((s) => s.id === id) ?? skins.find((s) => s.id === DEFAULT_SKIN_ID) ?? skins[0]!
}
