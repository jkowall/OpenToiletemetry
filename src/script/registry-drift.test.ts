/**
 * FIXTURE_REGISTRY is a hand-kept stand-in for the registry built by src/derive (src/script
 * does not import src/derive at runtime). This test pins the copy to the real registry so a
 * label, unit, kind or citation that changes there cannot silently drift here.
 */
import { describe, expect, it } from 'vitest'
import { REGISTRY } from '../derive/index.ts'
import { BRISTOL_UNKNOWN_LENGTH_REASON as DERIVE_BRISTOL_UNKNOWN, LOOSE_STOOL_LENGTH_REASON } from '../derive/metrics/session.ts'
import { BRISTOL_UNKNOWN_LENGTH_REASON, LOOSE_STOOL_REASON } from './hud.ts'
import { FIXTURE_REGISTRY } from './fixtures.ts'

describe('FIXTURE_REGISTRY matches the real registry', () => {
  const real = new Map(REGISTRY.map((d) => [d.id, d]))

  it('every fixture id exists in the real registry', () => {
    expect(FIXTURE_REGISTRY.map((d) => d.id).filter((id) => !real.has(id))).toEqual([])
  })

  it.each(FIXTURE_REGISTRY.map((d) => [d.id, d] as const))('%s: same label, unit, kind, scope, value type, trendability and citation', (id, fixture) => {
    const def = real.get(id)!
    expect({
      label: fixture.label,
      unit: fixture.unit,
      kind: fixture.kind,
      scope: fixture.scope,
      valueType: fixture.valueType,
      trendable: fixture.trendable,
      citation: fixture.citation,
    }).toEqual({
      label: def.label,
      unit: def.unit,
      kind: def.kind,
      scope: def.scope,
      valueType: def.valueType,
      trendable: def.trendable,
      citation: def.citation,
    })
  })
})

describe('reason texts copied from the registry', () => {
  it('match src/derive/metrics/session.ts word for word', () => {
    expect(LOOSE_STOOL_REASON).toBe(LOOSE_STOOL_LENGTH_REASON)
    expect(BRISTOL_UNKNOWN_LENGTH_REASON).toBe(DERIVE_BRISTOL_UNKNOWN)
  })
})
