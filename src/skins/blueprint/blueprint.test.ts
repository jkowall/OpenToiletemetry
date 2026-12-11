import { describe, expect, it } from 'vitest'
import type { FlushScript } from '../../contracts/script.ts'
import type { RenderOptions, SceneGeometry, SimSnapshot } from '../../contracts/sim.ts'
import { EV, GEOMETRY, MOMENTS, MID_STREAM, LOG_EXTRUDING, DURING_FLUSH, IDLE, SCRIPT, SCRIPT_PERSONAL } from './fixtures.ts'
import { skin } from './index.ts'
import { DEMO_STAMP_TEXT } from './layers/panel.ts'
import { RecordingContext } from './recording-context.ts'

const SIZES: [number, number][] = [
  [1920, 1080],
  [1280, 720],
  [640, 360],
  [1080, 1920],
  [390, 844],
  [600, 600],
  [200, 120],
  [1, 1],
]
const DPRS = [1, 1.5, 2, 3]
const OPTION_SETS: RenderOptions[] = [
  { hud: true, burnLabels: true },
  { hud: true, burnLabels: false },
  { hud: false, burnLabels: true },
  { hud: false, burnLabels: false },
]

interface DrawArgs {
  snapshot?: SimSnapshot
  geometry?: SceneGeometry
  script?: FlushScript
  opts?: RenderOptions
  width?: number
  height?: number
  dpr?: number
}

function draw(args: DrawArgs = {}): RecordingContext {
  const rc = new RecordingContext()
  skin.draw(
    rc.asContext(),
    { width: args.width ?? 1280, height: args.height ?? 720, dpr: args.dpr ?? 1 },
    args.snapshot ?? MID_STREAM,
    args.geometry ?? GEOMETRY,
    args.script ?? SCRIPT,
    args.opts ?? { hud: true, burnLabels: true },
  )
  return rc
}

function allText(rc: RecordingContext): string {
  return rc.texts.map((t) => t.text).join('\n')
}

describe('blueprint skin identity', () => {
  it('exposes id and name', () => {
    expect(skin.id).toBe('blueprint')
    expect(skin.name).toBe('Blueprint')
  })
})

describe('draws every fixture at every size and dpr', () => {
  for (const [name, snapshot] of Object.entries(MOMENTS)) {
    it(`${name}: no throw, finite coordinates, balanced state`, () => {
      for (const [width, height] of SIZES) {
        for (const dpr of DPRS) {
          for (const opts of OPTION_SETS) {
            const rc = draw({ snapshot, width, height, dpr, opts })
            const where = `${name} ${width}x${height}@${dpr} ${JSON.stringify(opts)}`
            expect(rc.violations, where).toEqual([])
            expect(rc.depth, where).toBe(0)
            if (width >= 100) expect(rc.calls.length, where).toBeGreaterThan(100)
          }
        }
      }
    })
  }

  it('applies the device pixel ratio as the base transform', () => {
    const rc = draw({ dpr: 2 })
    const first = rc.calls.find((c) => c.op === 'setTransform')
    expect(first?.args).toEqual([2, 0, 0, 2, 0, 0])
  })

  it('draws nothing for an empty view', () => {
    expect(draw({ width: 0, height: 0 }).calls).toEqual([])
    expect(draw({ width: Number.NaN, height: 100 }).calls).toEqual([])
  })

  it('falls back to dpr 1 when dpr is invalid', () => {
    const rc = draw({ dpr: 0 })
    expect(rc.calls.find((c) => c.op === 'setTransform')?.args).toEqual([1, 0, 0, 1, 0, 0])
    expect(rc.violations).toEqual([])
  })
})

describe('burned-in labels', () => {
  it('draws the disclaimer only when burnLabels is on', () => {
    const on = allText(draw({ opts: { hud: true, burnLabels: true } }))
    const off = allText(draw({ opts: { hud: true, burnLabels: false } }))
    expect(on).toContain('Wellness visualization of synthetic data.')
    expect(off).not.toContain('Wellness visualization')
  })

  it('wraps a long disclaimer and keeps every word up to the line limit', () => {
    const rc = draw({ width: 1920, height: 1080 })
    const lines = rc.texts.filter((t) => SCRIPT.disclaimer.includes(t.text.replace(/…$/, '')) && t.text.length > 10)
    expect(lines.map((l) => l.text).join(' ')).toBe(SCRIPT.disclaimer)
  })

  it('stamps DEMO DATA only for demo scripts with burnLabels', () => {
    const count = (rc: RecordingContext): number => rc.texts.filter((t) => t.text === DEMO_STAMP_TEXT).length
    expect(count(draw({ script: SCRIPT, opts: { hud: true, burnLabels: true } }))).toBe(1)
    expect(count(draw({ script: SCRIPT, opts: { hud: true, burnLabels: false } }))).toBe(0)
    expect(count(draw({ script: SCRIPT_PERSONAL, opts: { hud: true, burnLabels: true } }))).toBe(0)
    expect(count(draw({ script: SCRIPT_PERSONAL, opts: { hud: false, burnLabels: false } }))).toBe(0)
  })
})

describe('HUD', () => {
  const labelsOf = (rc: RecordingContext): string[] => rc.texts.map((t) => t.text)
  const ALL_LABELS = SCRIPT.hud.map((h) => h.label.toUpperCase())

  it('shows exactly the items active at snapshot.t, with provenance tags', () => {
    // t = 10.5: second void items and the always-on session length.
    const drawn = labelsOf(draw({ snapshot: MID_STREAM, width: 1920, height: 1080 }))
    const expected = ['SECOND VOID', 'FLOW CURVE', 'SESSION LENGTH']
    for (const label of ALL_LABELS) {
      expect(drawn.includes(label), label).toBe(expected.includes(label))
    }
    expect(drawn).toContain('[M]')
    expect(drawn).toContain('[~]')
  })

  it('switches items with time', () => {
    const drawn = labelsOf(draw({ snapshot: LOG_EXTRUDING, width: 1920, height: 1080 }))
    expect(drawn).toContain('BRISTOL TYPE')
    expect(drawn).toContain('STOOL LENGTH')
    expect(drawn).not.toContain('SECOND VOID')
    expect(drawn).not.toContain('VOID VOLUME')
  })

  it('includes items at the exact window edges', () => {
    const atEdge: SimSnapshot = { ...IDLE, t: 9 }
    const drawn = labelsOf(draw({ snapshot: atEdge, width: 1920, height: 1080 }))
    expect(drawn).toContain('VOID VOLUME')
    expect(drawn).toContain('AVERAGE FLOW')
  })

  it('tags each item by kind and shows value with unit, dropping UCUM annotations', () => {
    const rc = draw({ snapshot: LOG_EXTRUDING, width: 1920, height: 1080 })
    const texts = labelsOf(rc)
    expect(texts).toContain('4')
    expect(texts).toContain('14 to 18 cm')
    expect(texts.some((t) => t.includes('{type}'))).toBe(false)
    expect(texts).toContain('[M]')
  })

  it('draws no HUD items when hud is off', () => {
    const drawn = labelsOf(draw({ snapshot: MID_STREAM, opts: { hud: false, burnLabels: true } }))
    for (const label of ALL_LABELS) expect(drawn).not.toContain(label)
    expect(drawn).not.toContain('READOUTS')
  })

  it('tags an unknown kind as modeled [~] (the most cautious label) instead of throwing', () => {
    const script: FlushScript = {
      ...SCRIPT,
      hud: [{ id: 'hud.x', label: 'Mystery', value: '1', unit: '', kind: 'speculative' as never }],
    }
    const rc = draw({ script, width: 1920, height: 1080 })
    expect(rc.violations).toEqual([])
    expect(labelsOf(rc)).toContain('[~]')
    expect(labelsOf(rc)).not.toContain('[?]')
  })
})

describe('title block and callouts', () => {
  it('shows the content, posture and both clocks, and no part of the session id', () => {
    const text = allText(draw({ snapshot: MID_STREAM, width: 1920, height: 1080 }))
    expect(text).toContain('URINE + STOOL')
    const leaky = allText(draw({ script: { ...SCRIPT, sessionId: 'SE-zq9x7w4v3u' }, snapshot: MID_STREAM, width: 1920, height: 1080 }))
    expect(leaky).not.toContain('zq9x')
    expect(text).toContain('SEATED')
    expect(text).toContain('00:10.5')
    expect(text).toContain('01:04.5')
    expect(text.split('\n')).toContain('TIME COMPRESSED')
  })

  it('reports REAL TIME when sim and real clocks agree', () => {
    const text = allText(draw({ snapshot: { ...IDLE, t: 0 }, width: 1920, height: 1080 }))
    expect(text).toContain('REAL TIME')
    expect(text.split('\n')).not.toContain('TIME COMPRESSED')
  })

  it('labels the stream with flow rate and modeled exit speed', () => {
    const text = allText(draw({ snapshot: MID_STREAM, width: 1920, height: 1080 }))
    expect(text).toContain('Q  10.0 mL/s')
    // 100 * 10 mL/s / 12 mm^2 = 83 cm/s
    expect(text).toContain('V0 83 cm/s')
  })

  it('draws a dashed trajectory only while urine flows', () => {
    const dashedDuring = draw({ snapshot: MID_STREAM }).calls.some((c) => c.op === 'setLineDash')
    expect(dashedDuring).toBe(true)
    expect(allText(draw({ snapshot: LOG_EXTRUDING }))).not.toContain('mL/s')
  })

  it('tags stool with its Bristol type and extruded length while attached', () => {
    const text = allText(draw({ snapshot: LOG_EXTRUDING, width: 1920, height: 1080 }))
    expect(text).toContain('B4')
    expect(text).toMatch(/L \d+\.\d cm/)
  })

  it('shows drop height and water level callouts', () => {
    const text = allText(draw({ snapshot: MID_STREAM, width: 1920, height: 1080 }))
    expect(text).toContain('DROP 18.0 cm [~]')
    expect(text).toContain('WL +0.6 cm')
  })

  it('shows flush progress during the flush', () => {
    expect(allText(draw({ snapshot: DURING_FLUSH, width: 1920, height: 1080 }))).toContain('FLUSH 60%')
    expect(allText(draw({ snapshot: MID_STREAM, width: 1920, height: 1080 }))).not.toContain('FLUSH')
  })

  it('shows captions active at t', () => {
    expect(allText(draw({ snapshot: IDLE }))).toContain('WAITING, TIME COMPRESSED')
    expect(allText(draw({ snapshot: MID_STREAM }))).not.toContain('WAITING')
  })
})

describe('particle colours', () => {
  it('colours urine particles by their source event and water neutrally', () => {
    const rc = draw({ snapshot: MID_STREAM })
    const colours = new Set(rc.fillColours)
    // '#e8d87a' (event 1) and '#c98a2e' (event 2), as rgba.
    expect(colours.has('rgba(232, 216, 122, 0.95)')).toBe(true)
    expect(colours.has('rgba(201, 138, 46, 0.95)')).toBe(true)
    expect(colours.has('rgba(165, 220, 255, 0.6)')).toBe(true)
    expect(SCRIPT.events[EV.urine2]?.kind).toBe('urine')
  })
})

describe('purity', () => {
  it('does not mutate any input', () => {
    for (const snapshot of Object.values(MOMENTS)) {
      const before = {
        snapshot: structuredClone(snapshot),
        geometry: structuredClone(GEOMETRY),
        script: structuredClone(SCRIPT),
      }
      const view = { width: 900, height: 500, dpr: 2 }
      const opts = { hud: true, burnLabels: true }
      skin.draw(new RecordingContext().asContext(), view, snapshot, GEOMETRY, SCRIPT, opts)
      expect(snapshot).toEqual(before.snapshot)
      expect(GEOMETRY).toEqual(before.geometry)
      expect(SCRIPT).toEqual(before.script)
      expect(view).toEqual({ width: 900, height: 500, dpr: 2 })
      expect(opts).toEqual({ hud: true, burnLabels: true })
    }
  })

  it('is deterministic: the same inputs produce the same call log', () => {
    for (const snapshot of Object.values(MOMENTS)) {
      const a = draw({ snapshot, dpr: 2 })
      const b = draw({ snapshot, dpr: 2 })
      expect(a.calls).toEqual(b.calls)
    }
  })
})

describe('robustness', () => {
  it('survives degenerate geometry and junk values', () => {
    const geometry: SceneGeometry = {
      bowlOutline: [{ x: Number.NaN, y: 1 }],
      rimY: Number.NaN,
      waterHalfWidth: 0,
      urineOrigin: { x: Number.POSITIVE_INFINITY, y: 0 },
      stoolOrigin: { x: 0, y: 0 },
      bounds: { minX: 5, minY: 5, maxX: 5, maxY: 5 },
    }
    const snapshot: SimSnapshot = {
      ...MID_STREAM,
      t: Number.NaN,
      urineRate: Number.NaN,
      bowl: { waterLevel: Number.NaN, tintHex: 'not-a-colour', turbidity: 7, flush: -1 },
    }
    const script: FlushScript = { ...SCRIPT, timeline: [], events: [], hud: [], disclaimer: '' }
    for (const [width, height] of SIZES) {
      const rc = draw({ snapshot, geometry, script, width, height, dpr: 2 })
      expect(rc.violations, `${width}x${height}`).toEqual([])
      expect(rc.depth).toBe(0)
    }
  })

  it('skips non-finite particles and body segments', () => {
    const fluid = structuredClone(MID_STREAM.fluid)
    fluid.x[0] = Number.NaN
    fluid.y[1] = Number.POSITIVE_INFINITY
    const body = structuredClone(LOG_EXTRUDING.bodies[0]!)
    body.r[2] = Number.NaN
    const snapshot: SimSnapshot = { ...MID_STREAM, fluid, bodies: [body] }
    expect(draw({ snapshot }).violations).toEqual([])
  })

  it('works with a bowl outline traced right to left', () => {
    const geometry: SceneGeometry = { ...GEOMETRY, bowlOutline: [...GEOMETRY.bowlOutline].reverse() }
    expect(draw({ geometry }).violations).toEqual([])
  })
})
