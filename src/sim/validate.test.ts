/**
 * ssd-05: there is one validator. src/sim/validate.ts used to be a second, laxer copy
 * (it accepted a zero-length session's script that src/script rejected, and the other
 * way round for some NaN fields). It is now the same function, and this test keeps the
 * two entry points from drifting apart again.
 */
import { describe, expect, it } from 'vitest'
import { makeRng } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import { compile } from '../script/compile.ts'
import { validateScript as validateInScript } from '../script/index.ts'
import { hostileSession, makeContext, makeSession, makeStool, makeVoid, randomSession } from '../script/testing.ts'
import { validateScript as validateViaPath } from '../script/validate.ts'
import { FIXTURE_SCRIPTS, validateScript as validateInSimIndex } from './index.ts'
import { validateScript as validateInSim } from './validate.ts'

const ctx = makeContext()

function verdicts(script: FlushScript): string[][] {
  return [validateInSim(script), validateInSimIndex(script), validateInScript(script), validateViaPath(script)]
}

function expectSameVerdict(script: FlushScript, what: string): string[] {
  const [a, ...rest] = verdicts(script)
  for (const other of rest) expect(other, what).toEqual(a)
  return a!
}

describe('one validator (ssd-05)', () => {
  it('src/sim and src/script export the same function', () => {
    expect(validateInSim).toBe(validateViaPath)
    expect(validateInSimIndex).toBe(validateViaPath)
    expect(validateInScript).toBe(validateViaPath)
  })

  it('identical verdicts over the hand-written fixtures, and they are valid', () => {
    for (const script of FIXTURE_SCRIPTS) expect(expectSameVerdict(script, script.sessionId)).toEqual([])
  })

  it('identical verdicts over 400 generated and 400 hostile sessions', () => {
    const rng = makeRng(0x55d05)
    for (let i = 0; i < 400; i++) {
      const plausible = randomSession(rng, i)
      expect(expectSameVerdict(compile(plausible, ctx), plausible.id)).toEqual([])
      const hostile = hostileSession(rng, i)
      expect(expectSameVerdict(compile(hostile, ctx), hostile.id)).toEqual([])
    }
  })

  it('identical verdicts on the cases where the two copies used to disagree', () => {
    // a session of length zero: accepted by the script side only, before
    const zero = compile(makeSession({ durationS: 0, voids: [makeVoid()], stool: makeStool() }), ctx)
    expect(expectSameVerdict(zero, 'zero-length session')).toEqual([])

    const base = compile(makeSession({ durationS: 200, voids: [makeVoid()], stool: makeStool() }), ctx)
    const broken: [string, (s: FlushScript) => void][] = [
      ['durationS NaN', (s) => (s.durationS = Number.NaN)],
      ['blank disclaimer', (s) => (s.disclaimer = '  ')],
      ['curve q NaN', (s) => (s.events.find((e) => e.kind === 'urine')!.curve[3]!.q = Number.NaN)],
      ['exit area NaN', (s) => (s.events.find((e) => e.kind === 'urine')!.exitAreaMm2 = Number.NaN)],
      ['negative length', (s) => (s.events.find((e) => e.kind === 'stool')!.lengthCm = -1)],
      ['stool longer than the cap', (s) => (s.events.find((e) => e.kind === 'stool')!.t1 += 60)],
      ['no flush', (s) => (s.events = s.events.filter((e) => e.kind !== 'flush'))],
      ['events out of order', (s) => s.events.reverse()],
      ['timeline going backwards', (s) => (s.timeline[1]!.realT = 1e6)],
      ['seed', (s) => (s.seed += 1)],
    ]
    for (const [what, mutate] of broken) {
      const script = structuredClone(base)
      mutate(script)
      expect(expectSameVerdict(script, what).length, what).toBeGreaterThan(0)
    }
  })
})
