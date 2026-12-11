/**
 * Contract (src/contracts/script.ts, round two): a HUD item whose value is a placeholder
 * text ("not measured", "unavailable") never carries kind 'measured'. A missing measured
 * quantity is emitted as 'derived' with the text "not measured"; a placeholder standing in
 * for a modeled or assumed quantity is 'modeled'. Checked over every compiled demo script,
 * the hand-written fixtures and both fuzz generators.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession } from '../contracts/derived.ts'
import type { CompileContext, FlushScript, HudItem } from '../contracts/script.ts'
import { makeRng } from '../contracts/emission.ts'
import { compile } from './compile.ts'
import { FIXTURE_SCRIPTS } from './fixtures.ts'
import { NOT_MEASURED } from './hud.ts'
import { hostileSession, makeContext, makeSession, makeVoid, randomSession } from './testing.ts'

/** A value that stands for a missing number or class rather than being one. */
const PLACEHOLDER = /\b(not measured|not available|unavailable|unknown|n\/a)\b/i

function placeholderMeasured(scripts: FlushScript[]): { sessionId: string; item: HudItem }[] {
  const out: { sessionId: string; item: HudItem }[] = []
  for (const script of scripts) {
    for (const item of script.hud) {
      if (item.kind === 'measured' && (item.value.trim() === '' || PLACEHOLDER.test(item.value))) {
        out.push({ sessionId: script.sessionId, item })
      }
    }
  }
  return out
}

function compileAll(sessions: DerivedSession[], ctx: CompileContext): FlushScript[] {
  return sessions.map((s) => compile(s, ctx))
}

describe('HUD placeholders never carry a measured badge', () => {
  it('the whole demo dataset', () => {
    const dataset = JSON.parse(
      readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'),
    ) as DerivedDataset
    const ctx: CompileContext = { settings: dataset.settings, registry: dataset.registry, demo: dataset.demo }
    const scripts = compileAll(dataset.sessions, ctx)
    // the demo does contain placeholders, so the check is not vacuous
    expect(scripts.some((s) => s.hud.some((h) => h.value.startsWith(NOT_MEASURED)))).toBe(true)
    expect(placeholderMeasured(scripts)).toEqual([])
  })

  it('the hand-written fixtures', () => {
    expect(placeholderMeasured(FIXTURE_SCRIPTS)).toEqual([])
  })

  it('300 random and 300 hostile sessions', () => {
    const ctx = makeContext()
    const rng = makeRng(0x40d_0e57)
    const sessions: DerivedSession[] = []
    for (let i = 0; i < 300; i++) sessions.push(randomSession(rng, i))
    for (let i = 0; i < 300; i++) sessions.push(hostileSession(rng, 300 + i))
    const scripts = compileAll(sessions, ctx)
    expect(scripts.some((s) => s.hud.some((h) => h.value.startsWith(NOT_MEASURED)))).toBe(true)
    expect(placeholderMeasured(scripts)).toEqual([])
  })

  it('missing flow and missing volume are "not measured" with kind derived', () => {
    const ctx = makeContext()
    const noFlow = compile(
      makeSession({ voids: [makeVoid({ flowAvailable: false, qAvgMlS: null, qMaxMlS: null })] }),
      ctx,
    )
    // a combined visit: no volume and no flow from the device
    const noVolume = compile(
      makeSession({ voids: [makeVoid({ volumeMl: null, flowAvailable: false, qAvgMlS: null, qMaxMlS: null })] }),
      ctx,
    )
    const byLabel = (s: FlushScript, label: string): HudItem | undefined => s.hud.find((h) => h.label === label)
    // a void without a volume is drawn as a modeled stream: its volume and flow are still
    // not measured, and the volume readout says the stream is modeled (never its number)
    for (const [script, label, value] of [
      [noFlow, 'Average flow', NOT_MEASURED],
      [noFlow, 'Peak flow', NOT_MEASURED],
      [noVolume, 'Void volume', 'not measured (stream modeled)'],
      [noVolume, 'Average flow', NOT_MEASURED],
      [noVolume, 'Peak flow', NOT_MEASURED],
    ] as const) {
      const item = byLabel(script, label)
      expect(item, label).toBeDefined()
      expect(item!.value).toBe(value)
      expect(item!.kind).toBe('derived')
      expect(item!.unit).toBe('')
    }
    // a rejected volume beside a measured flow: the stream is modeled, but the measured
    // flow is never called not measured
    const rejected = compile(makeSession({ voids: [makeVoid({ volumeMl: null })] }), ctx)
    expect(byLabel(rejected, 'Void volume')).toMatchObject({ value: 'not measured (stream modeled)', kind: 'derived' })
    for (const label of ['Average flow', 'Peak flow']) {
      const item = byLabel(rejected, label)
      expect(item, label).toBeDefined()
      expect(item!.value, label).toMatch(/^\d/)
      expect(item!.kind, label).toBe('measured')
    }
  })
})
