import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isStoolSession, type DerivedDataset } from '../../src/contracts/derived.ts'
import { PRE_F1_COMBINED_IDS, STAGE_EXAMPLES } from './stage-examples.ts'

const demo = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset

it('every stage example is a stool visit, with synthetic SE- ids', () => {
  expect(STAGE_EXAMPLES.sessions).toHaveLength(13)
  for (const s of STAGE_EXAMPLES.sessions) {
    expect(s.id).toMatch(/^SE-/)
    expect(isStoolSession(s)).toBe(true)
  }
})

it('only the listed geometry examples carry a urine volume beside a stool (pre-F1 shape)', () => {
  const withVolume = STAGE_EXAMPLES.sessions
    .filter(s => s.voids.some(v => v.volumeMl != null))
    .map(s => s.id)
  expect(withVolume.sort()).toEqual([...PRE_F1_COMBINED_IDS].sort())
})

it('the demo, which the urine and volume tests pick from, has no combined visit with a volume (F1)', () => {
  const ids = new Set(STAGE_EXAMPLES.sessions.map(s => s.id))
  expect(demo.sessions.some(s => ids.has(s.id))).toBe(false)
  const combinedWithVolume = demo.sessions.filter(s => isStoolSession(s) && s.voids.some(v => v.volumeMl != null))
  expect(combinedWithVolume).toEqual([])
})
