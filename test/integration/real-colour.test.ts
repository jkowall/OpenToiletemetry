/**
 * H2 end to end: a real-shaped urine.color.avg series (hundreds of samples inside the
 * visit, F3) reaches the replay and the hydration ribbon as a MEASURED colour. Before the
 * fix the series was rank-matched against the single void, so the colour was null, the
 * replay drew the default colour and the HUD said "not measured". Synthetic data only.
 */
import { describe, expect, it } from 'vitest'
import { derive } from '../../src/derive/index.ts'
import { realCombined, realPeeOnly, REAL_MAX_COLOUR_ROWS } from '../../src/derive/real-shape.ts'
import { UTC_SETTINGS } from '../../src/derive/testing.ts'
import { compile } from '../../src/script/index.ts'
import { colorRibbon } from '../../src/ui-core/lib/shape.ts'

const OPTS = { generatedAt: '2026-12-09T12:00:00Z', demo: true }

describe('real-shape colour series: derive to replay and ribbon (H2)', () => {
  const ds = derive(
    [
      realPeeOnly({ id: 'p1', startMs: Date.parse('2026-12-01T08:00:00Z'), colourRows: 300 }),
      realPeeOnly({ id: 'p2', startMs: Date.parse('2026-12-01T12:00:00Z'), colourRows: REAL_MAX_COLOUR_ROWS, durationS: 60 }),
      realCombined({ id: 'c1', startMs: Date.parse('2026-12-01T16:00:00Z'), colourRows: 200 }),
    ],
    UTC_SETTINGS,
    OPTS,
  )
  const ctx = { settings: ds.settings, registry: ds.registry, demo: true }

  it('the compiled urine event carries the measured colour and the HUD does not say "not measured"', () => {
    for (const id of ['p1', 'p2']) {
      const session = ds.sessions.find((s) => s.id === id)!
      const script = compile(session, ctx)
      const urine = script.events.filter((e) => e.kind === 'urine')
      expect(urine.length, id).toBeGreaterThan(0)
      for (const u of urine) {
        expect(u, id).toMatchObject({ colorHex: session.voids[0]!.colorHex, colorMeasured: true })
      }
      expect(script.hud.find((h) => h.id === 'hud.urine.color'), id).toBeUndefined()
    }
  })

  it('the hydration colour ribbon has one swatch per void', () => {
    const ribbon = colorRibbon(ds)
    expect(ribbon.length).toBeGreaterThanOrEqual(1)
    expect(ribbon.map((r) => r.sessionId).sort()).toEqual(['c1', 'p1', 'p2'])
  })
})
