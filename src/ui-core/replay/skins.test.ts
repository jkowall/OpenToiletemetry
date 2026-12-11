import { describe, expect, it } from 'vitest'
import { DEFAULT_SKIN_ID, resolveSkin, SKINS } from './skins.ts'

describe('skins', () => {
  it('offers cutaway, blueprint and clay with cutaway first', () => {
    expect(SKINS.map((s) => s.id)).toEqual(['cutaway', 'blueprint', 'clay'])
    expect(DEFAULT_SKIN_ID).toBe('cutaway')
  })

  it('resolves known ids and falls back to cutaway for anything else', () => {
    expect(resolveSkin('clay').id).toBe('clay')
    expect(resolveSkin('blueprint').id).toBe('blueprint')
    expect(resolveSkin('neon').id).toBe('cutaway')
    expect(resolveSkin(undefined).id).toBe('cutaway')
    expect(resolveSkin(42).id).toBe('cutaway')
  })
})
