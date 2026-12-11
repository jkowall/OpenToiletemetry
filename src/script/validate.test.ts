import { describe, expect, it } from 'vitest'
import type { FlushScript, ScriptEvent, StoolEvent, UrineEvent } from '../contracts/script.ts'
import { FIXTURE_SCRIPTS } from './fixtures.ts'
import { validateScript } from './validate.ts'

/** A deep copy of a fixture script that a test may break. 0 = void, 1 = combined, 2 = pellets. */
function copy(index: number): FlushScript {
  return structuredClone(FIXTURE_SCRIPTS[index]!)
}

function first<K extends ScriptEvent['kind']>(script: FlushScript, kind: K): Extract<ScriptEvent, { kind: K }> {
  return script.events.find((e): e is Extract<ScriptEvent, { kind: K }> => e.kind === kind)!
}

/** Break a copy of a fixture and expect exactly the named complaint. */
function expectViolation(index: number, mutate: (script: FlushScript) => void, pattern: RegExp): void {
  const script = copy(index)
  mutate(script)
  const violations = validateScript(script)
  expect(violations.join('\n')).toMatch(pattern)
}

describe('validateScript', () => {
  it('accepts every fixture, also after a JSON round trip', () => {
    for (const script of FIXTURE_SCRIPTS) {
      expect(validateScript(script)).toEqual([])
      expect(validateScript(JSON.parse(JSON.stringify(script)) as FlushScript)).toEqual([])
    }
  })

  it('returns readable sentences', () => {
    const script = copy(0)
    script.seed += 1
    const [violation] = validateScript(script)
    expect(violation).toMatch(/^seed \d+ is not fnv1a32\(sessionId\) = \d+$/)
  })

  describe('header', () => {
    it('seed must be fnv1a32(sessionId)', () => {
      expectViolation(0, (s) => (s.sessionId = 'someone-else'), /seed .* is not fnv1a32/)
    })
    it('version, posture, drop height and disclaimer', () => {
      expectViolation(0, (s) => ((s as { version: number }).version = 2), /version is 2/)
      expectViolation(0, (s) => ((s as { posture: string }).posture = 'prone'), /posture 'prone'/)
      expectViolation(0, (s) => (s.dropHeightCm = 0), /dropHeightCm/)
      expectViolation(0, (s) => (s.disclaimer = ' '), /disclaimer is empty/)
    })
  })

  describe('timeline', () => {
    it('must start at (0, 0)', () => {
      expectViolation(0, (s) => (s.timeline[0]!.realT = 1e-3), /timeline starts at/)
    })
    it('must end at (durationS, realDurationS)', () => {
      expectViolation(0, (s) => (s.durationS += 1), /timeline ends at/)
      expectViolation(0, (s) => (s.realDurationS += 1), /timeline ends at/)
    })
    it('sim time must be strictly increasing', () => {
      expectViolation(1, (s) => (s.timeline[3]!.simT = s.timeline[2]!.simT), /simT is not strictly increasing/)
    })
    it('real time must not decrease', () => {
      expectViolation(1, (s) => (s.timeline[3]!.realT = s.timeline[2]!.realT - 1), /realT decreases/)
    })
    it('needs at least two points', () => {
      expectViolation(0, (s) => (s.timeline = [{ simT: 0, realT: 0 }]), /fewer than 2 points/)
    })
    it('real time must have reached the session end by the flush', () => {
      expectViolation(
        2,
        (s) => {
          const flush = first(s, 'flush')
          s.timeline.find((p) => p.simT === flush.t)!.realT -= 10
        },
        /real time at the flush/,
      )
    })
  })

  describe('slope 1 across physical events', () => {
    it('a urine event must run at real speed', () => {
      expectViolation(
        0,
        (s) => {
          const urine = first(s, 'urine')
          s.timeline.find((p) => p.simT === urine.t1)!.realT += 5
        },
        /event \d+ \(urine\): timeline slope is not 1/,
      )
    })
    it('a stool event must run at real speed', () => {
      expectViolation(
        2,
        (s) => {
          const stool = first(s, 'stool')
          s.timeline.find((p) => p.simT === stool.t1)!.realT += 5
        },
        /event \d+ \(stool\): timeline slope is not 1/,
      )
    })
    it('the clock may be held only at the very end of the session', () => {
      // Stopping the clock early inside an event is a bend like any other.
      expectViolation(
        0,
        (s) => {
          const urine = first(s, 'urine')
          const i = s.timeline.findIndex((p) => p.simT === urine.t1)
          const stopped = s.timeline[i - 1]!.realT + 10
          s.timeline.splice(i, 0, { simT: urine.t0 + 10, realT: stopped })
          s.timeline[i + 1]!.realT = stopped
        },
        /timeline slope is not 1/,
      )
    })
    it('a bend inside an event is caught even when both ends still line up', () => {
      expectViolation(
        0,
        (s) => {
          const urine = first(s, 'urine')
          const mid = (urine.t0 + urine.t1) / 2
          const i = s.timeline.findIndex((p) => p.simT === urine.t1)
          const before = s.timeline[i - 1]!
          // Half the real time in the first third of the event, the rest later.
          s.timeline.splice(i, 0, { simT: urine.t0 + (mid - urine.t0) / 2, realT: before.realT + (mid - urine.t0) })
        },
        /timeline slope is not 1/,
      )
    })
  })

  describe('event order', () => {
    it('events must be sorted by start time', () => {
      expectViolation(1, (s) => s.events.reverse(), /out of order/)
    })
    it('ties are broken caption, urine, stool, paper, flush', () => {
      expectViolation(
        1,
        (s) => {
          const flush = first(s, 'flush')
          const i = s.events.indexOf(flush)
          s.events.splice(i, 0, { kind: 'paper', t: flush.t })
          ;[s.events[i], s.events[i + 1]] = [s.events[i + 1]!, s.events[i]!]
        },
        /out of order/,
      )
    })
    it('evacuations are numbered from 0 in order', () => {
      expectViolation(1, (s) => (first(s, 'stool').evacuationIndex = 1), /evacuationIndex is 1, expected 0/)
    })
    it('there is exactly one flush and nothing starts after it', () => {
      expectViolation(0, (s) => (s.events = s.events.filter((e) => e.kind !== 'flush')), /exactly 1 flush event, found 0/)
      expectViolation(0, (s) => s.events.push({ kind: 'flush', t: s.durationS }), /exactly 1 flush event, found 2/)
      expectViolation(1, (s) => s.events.push({ kind: 'paper', t: first(s, 'flush').t + 1 }), /starts after the flush/)
    })
    it('events stay inside the replay', () => {
      expectViolation(0, (s) => s.events.push({ kind: 'caption', t0: s.durationS, t1: s.durationS + 5, text: 'late' }), /outside \[0, durationS\]/)
    })
    it('captions need text and a positive length', () => {
      expectViolation(2, (s) => (first(s, 'caption').text = ''), /text is empty/)
      expectViolation(2, (s) => (first(s, 'caption').t1 = first(s, 'caption').t0), /t1 is not after t0/)
    })
  })

  describe('urine curve', () => {
    const urine = (s: FlushScript): UrineEvent => first(s, 'urine')

    it('must start and end at zero flow', () => {
      expectViolation(0, (s) => (urine(s).curve[0]!.q = 0.5), /does not start and end at q = 0/)
      expectViolation(0, (s) => (urine(s).curve[urine(s).curve.length - 1]!.q = 0.5), /does not start and end at q = 0/)
    })
    it('must run from t0 to t1', () => {
      expectViolation(0, (s) => (urine(s).curve[0]!.t -= 0.5), /does not run from t0 to t1/)
      expectViolation(0, (s) => urine(s).curve.pop(), /does not run from t0 to t1/)
    })
    it('must integrate to the volume within 1%', () => {
      expectViolation(0, (s) => (urine(s).volumeMl *= 1.02), /integrates to .* mL, not volumeMl/)
      expectViolation(0, (s) => urine(s).curve.forEach((p) => (p.q *= 0.98)), /integrates to/)
      // Half a percent off is inside the contract tolerance.
      const ok = copy(0)
      urine(ok).volumeMl *= 1.005
      expect(validateScript(ok)).toEqual([])
    })
    it('t must be strictly increasing and q non-negative', () => {
      expectViolation(0, (s) => (urine(s).curve[5]!.t = urine(s).curve[4]!.t), /curve t is not strictly increasing/)
      expectViolation(0, (s) => (urine(s).curve[5]!.q = -1), /not a finite, non-negative sample/)
    })
    it('the envelope must share the curve samples and bracket it', () => {
      expectViolation(0, (s) => urine(s).envelope!.lo.pop(), /not sampled at the same points/)
      expectViolation(0, (s) => (urine(s).envelope!.hi[10]!.t += 1e-3), /not sampled at the same t/)
      expectViolation(0, (s) => (urine(s).envelope!.hi[20]!.q = urine(s).curve[20]!.q * 0.5), /does not bracket the curve/)
      expectViolation(0, (s) => (urine(s).envelope!.lo[20]!.q = urine(s).curve[20]!.q * 1.5), /does not bracket the curve/)
    })
    it('a null envelope is allowed', () => {
      const script = copy(0)
      urine(script).envelope = null
      expect(validateScript(script)).toEqual([])
    })
    it('colour and exit area must be usable', () => {
      expectViolation(0, (s) => (urine(s).colorHex = 'yellow'), /colorHex is not '#rrggbb'/)
      expectViolation(0, (s) => (urine(s).exitAreaMm2 = 0), /exitAreaMm2 is not positive/)
    })
    it('volumeMeasured: absent or a boolean; false only on a stream drawn from the default flow', () => {
      // fixture 1 (combined) draws its urination as a modeled stream
      const modeled = urine(copy(1))
      expect(modeled.volumeMeasured).toBe(false)
      expect(urine(copy(0))).not.toHaveProperty('volumeMeasured')
      const measured = copy(0)
      urine(measured).volumeMeasured = true
      expect(validateScript(measured)).toEqual([])
      expectViolation(0, (s) => ((urine(s) as { volumeMeasured?: unknown }).volumeMeasured = 'no'), /volumeMeasured is not a boolean/)
      // a measured-flow event cannot claim a modeled volume
      expectViolation(0, (s) => (urine(s).volumeMeasured = false), /volumeMeasured is false but avgFlowSource is 'measured', not 'default'/)
      expectViolation(0, (s) => (urine(s).volumeMeasured = false), /volumeMeasured is false but flowMeasured is not false/)
      expectViolation(1, (s) => (urine(s).avgFlowSource = 'active-time'), /volumeMeasured is false but avgFlowSource is 'active-time'/)
      expectViolation(1, (s) => delete urine(s).avgFlowSource, /volumeMeasured is false but avgFlowSource is 'undefined'/)
    })
    it('a modeled volume is never shown as a measured readout over its stream', () => {
      expectViolation(
        1,
        (s) => {
          const ev = urine(s)
          s.hud.push({ id: 'urine.volume', label: 'Void volume', value: '205', unit: 'mL', kind: 'measured', t0: ev.t0, t1: ev.t1 })
        },
        /urine\.volume\): shown as measured over event \d+, whose volume is modeled/,
      )
      // a point window at the stream's start belongs to the stream (review of PR #2)
      expectViolation(
        1,
        (s) => {
          const ev = urine(s)
          s.hud.push({ id: 'urine.volume', label: 'Void volume', value: '205', unit: 'mL', kind: 'measured', t0: ev.t0, t1: ev.t0 })
        },
        /urine\.volume\): shown as measured over event \d+, whose volume is modeled/,
      )
      // a point window at the stream's end does not (the next void may start there)
      const atEnd = copy(1)
      const ev = urine(atEnd)
      atEnd.hud.push({ id: 'urine.volume', label: 'Void volume', value: '205', unit: 'mL', kind: 'measured', t0: ev.t1, t1: ev.t1 })
      expect(validateScript(atEnd).filter((m) => /whose volume is modeled/.test(m))).toEqual([])
      // the compiled readout is text only, with no measured badge
      expect(copy(1).hud.find((h) => h.id === 'urine.volume')).toMatchObject({ value: 'not measured (stream modeled)', kind: 'derived' })
    })
  })

  describe('stool events', () => {
    const stool = (s: FlushScript): StoolEvent => first(s, 'stool')

    it('t1 must equal t0 + lengthCm / extrusionSpeedCmS', () => {
      expectViolation(2, (s) => (stool(s).extrusionSpeedCmS *= 2), /is not t0 \+ lengthCm \/ extrusionSpeedCmS/)
      expectViolation(2, (s) => (stool(s).lengthCm += 1), /is not t0 \+ lengthCm \/ extrusionSpeedCmS/)
    })
    it('pieceDensity must have one entry per piece', () => {
      expectViolation(2, (s) => stool(s).pieceDensity.pop(), /pieceDensity has 19 entries for 20 pieces/)
      expectViolation(2, (s) => (stool(s).pieces += 1), /pieceDensity has 20 entries for 21 pieces/)
    })
    it('the preset must match the Bristol type', () => {
      expectViolation(1, (s) => (stool(s).preset = 'liquid'), /preset 'liquid' does not match Bristol type 4/)
      expectViolation(1, (s) => (stool(s).bristol = 8), /bristol 8 is not an integer from 1 to 7/)
    })
    it('only pellets come in pieces', () => {
      expectViolation(
        1,
        (s) => {
          stool(s).pieces = 2
          stool(s).pieceDensity = [1.07, 1.07]
        },
        /only pellets may have more than one piece/,
      )
    })
    it('geometry must be positive', () => {
      expectViolation(1, (s) => (stool(s).diameterCm = 0), /diameterCm is not positive/)
      expectViolation(1, (s) => (stool(s).volumeMl = Number.NaN), /volumeMl is not positive/)
    })
  })

  describe('hud', () => {
    it('every item needs a valid kind', () => {
      expectViolation(0, (s) => ((s.hud[0] as { kind: string }).kind = 'guessed'), /kind 'guessed' is not measured, derived or modeled/)
      expectViolation(0, (s) => delete (s.hud[0] as { kind?: string }).kind, /is not measured, derived or modeled/)
    })
    it('every item needs an id, a label and a value', () => {
      expectViolation(0, (s) => (s.hud[0]!.label = ''), /label is empty/)
      expectViolation(0, (s) => (s.hud[0]!.value = ''), /value is empty/)
      expectViolation(0, (s) => (s.hud[0]!.id = ''), /id is empty/)
    })
    it('windows must be ordered and inside the replay', () => {
      expectViolation(0, (s) => Object.assign(s.hud[0]!, { t0: 5, t1: 4 }), /window ends before it starts/)
      expectViolation(0, (s) => Object.assign(s.hud[0]!, { t0: 1, t1: s.durationS + 10 }), /t1 is not a valid sim time/)
    })
  })

  it('reports several violations at once', () => {
    // fixture 1 draws stool but no stream (its urination has no volume, F1)
    const script = copy(1)
    script.seed = 0
    script.hud[0]!.label = ''
    first(script, 'stool').pieceDensity = []
    expect(validateScript(script).length).toBeGreaterThanOrEqual(3)
  })
})
