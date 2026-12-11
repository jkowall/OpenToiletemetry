import { describe, expect, it } from 'vitest'
import type { FlushScript, HudItem } from '../../contracts/script.ts'
import type { RenderOptions, SceneGeometry, SimSnapshot } from '../../contracts/sim.ts'
import {
  CLAY_DEMO_SCRIPT,
  CLAY_DISCLAIMER,
  CLAY_GEOMETRY,
  CLAY_MOMENTS,
  CLAY_SCRIPT,
  SNAP_AFTER_PLOP,
  SNAP_FLUSH,
  SNAP_LOG_EXTRUSION,
  SNAP_MID_STREAM,
  SNAP_PREROLL,
} from './fixtures.ts'
import { skin } from './index.ts'
import { DEMO_TEXT, FALLBACK_DISCLAIMER } from './overlay.ts'
import { createRecordingContext } from './recording-context.ts'

const SIZES = [
  { width: 1280, height: 720, dpr: 1 },
  { width: 1280, height: 720, dpr: 2 },
  { width: 390, height: 844, dpr: 3 },
  { width: 640, height: 640, dpr: 1.5 },
  { width: 3000, height: 400, dpr: 1.25 },
  { width: 200, height: 120, dpr: 1 },
  { width: 1, height: 1, dpr: 1 },
] as const

const ALL_OPTS: RenderOptions[] = [
  { hud: true, burnLabels: true },
  { hud: true, burnLabels: false },
  { hud: false, burnLabels: true },
  { hud: false, burnLabels: false },
]

const WIDE = { width: 1600, height: 900, dpr: 1 }

function render(
  snapshot: SimSnapshot,
  opts: RenderOptions,
  script: FlushScript = CLAY_SCRIPT,
  view: { width: number; height: number; dpr: number } = WIDE,
  geometry: SceneGeometry = CLAY_GEOMETRY,
) {
  const rec = createRecordingContext()
  skin.draw(rec.ctx, view, snapshot, geometry, script, opts)
  return rec
}

function expectAllFinite(rec: ReturnType<typeof createRecordingContext>) {
  const bad = rec.numbers().filter((n) => !Number.isFinite(n.value))
  expect(bad, `non-finite values: ${JSON.stringify(bad.slice(0, 5))}`).toEqual([])
}

describe('clay skin identity', () => {
  it('has the agreed id and name', () => {
    expect(skin.id).toBe('clay')
    expect(skin.name).toBe('Claymation')
  })
})

describe('drawing every fixture', () => {
  for (const { name, snapshot } of CLAY_MOMENTS) {
    it(`draws "${name}" at every size, dpr and option set with finite coordinates`, () => {
      for (const view of SIZES) {
        for (const opts of ALL_OPTS) {
          for (const script of [CLAY_SCRIPT, CLAY_DEMO_SCRIPT]) {
            const rec = render(snapshot, opts, script, view)
            expect(rec.calls.length).toBeGreaterThan(20)
            expectAllFinite(rec)
            expect(rec.depth()).toBe(0)
          }
        }
      }
    })
  }

  it('scales by dpr once and clears the whole backing store', () => {
    const rec = render(SNAP_MID_STREAM, { hud: true, burnLabels: true }, CLAY_SCRIPT, { width: 400, height: 300, dpr: 2 })
    const transforms = rec.calls.filter((c) => c.op === 'setTransform').map((c) => c.args)
    expect(transforms).toContainEqual([2, 0, 0, 2, 0, 0])
    expect(rec.calls.find((c) => c.op === 'clearRect')?.args).toEqual([0, 0, 800, 600])
  })

  it('draws nothing for an empty view and never throws on a bad dpr', () => {
    expect(render(SNAP_PREROLL, { hud: true, burnLabels: true }, CLAY_SCRIPT, { width: 0, height: 300, dpr: 1 }).calls).toEqual([])
    const rec = render(SNAP_PREROLL, { hud: true, burnLabels: true }, CLAY_SCRIPT, { width: 300, height: 300, dpr: Number.NaN })
    expectAllFinite(rec)
    expect(rec.calls.filter((c) => c.op === 'setTransform').map((c) => c.args)).toContainEqual([1, 0, 0, 1, 0, 0])
  })

  it('survives broken geometry (no outline, inverted bounds, NaN fields)', () => {
    const broken: SceneGeometry = {
      bowlOutline: [],
      rimY: Number.NaN,
      waterHalfWidth: Number.NaN,
      urineOrigin: { x: Number.NaN, y: 0 },
      stoolOrigin: { x: 0, y: 0 },
      bounds: { minX: 10, minY: 0, maxX: -10, maxY: Number.NaN },
    }
    for (const view of SIZES) {
      const rec = render(SNAP_FLUSH, { hud: true, burnLabels: true }, CLAY_SCRIPT, view, broken)
      expectAllFinite(rec)
      expect(rec.depth()).toBe(0)
    }
  })

  it('ignores particle and segment data past count / segments', () => {
    // fixtures pad typed arrays with NaN past count; finite output proves they are skipped
    const rec = render(SNAP_AFTER_PLOP, { hud: false, burnLabels: false })
    expectAllFinite(rec)
  })

  it('is deterministic: the same inputs give the same call sequence', () => {
    const a = render(SNAP_FLUSH, { hud: true, burnLabels: true })
    const b = render(SNAP_FLUSH, { hud: true, burnLabels: true })
    expect(JSON.stringify(a.calls)).toBe(JSON.stringify(b.calls))
  })

  it('wobbles with snapshot.t (same positions, different time, different frame)', () => {
    const a = render(SNAP_MID_STREAM, { hud: false, burnLabels: false })
    const b = render({ ...SNAP_MID_STREAM, t: SNAP_MID_STREAM.t + 0.37 }, { hud: false, burnLabels: false })
    expect(JSON.stringify(a.calls)).not.toBe(JSON.stringify(b.calls))
  })

  it('colours urine particles with their source event colour', () => {
    const rec = render(SNAP_MID_STREAM, { hud: false, burnLabels: false })
    const fills = rec.calls.filter((c) => c.op === 'set:fillStyle').map((c) => String(c.args[0]))
    // #e9c64a = rgb(233, 198, 74)
    expect(fills).toContain('rgba(233, 198, 74, 0.950)')
  })
})

describe('burned labels', () => {
  it('draws the disclaimer only when burnLabels is on', () => {
    const on = render(SNAP_MID_STREAM, { hud: true, burnLabels: true }).texts()
    expect(on).toContain(CLAY_DISCLAIMER)
    const off = render(SNAP_MID_STREAM, { hud: true, burnLabels: false }).texts()
    expect(off.some((s) => s.includes('Unofficial replay'))).toBe(false)
  })

  it('wraps a long disclaimer on a narrow canvas without losing its start', () => {
    const texts = render(SNAP_MID_STREAM, { hud: false, burnLabels: true }, CLAY_SCRIPT, { width: 320, height: 480, dpr: 2 }).texts()
    expect(texts.some((s) => s.startsWith('Unofficial replay'))).toBe(true)
  })

  it('falls back to a generic disclaimer when the script has none', () => {
    const texts = render(SNAP_MID_STREAM, { hud: false, burnLabels: true }, { ...CLAY_SCRIPT, disclaimer: '  ' }).texts()
    expect(texts.join(' ')).toContain(FALLBACK_DISCLAIMER.slice(0, 20))
  })

  it('shows the DEMO DATA sticker only when script.demo and burnLabels', () => {
    expect(render(SNAP_PREROLL, { hud: true, burnLabels: true }, CLAY_DEMO_SCRIPT).texts()).toContain(DEMO_TEXT)
    expect(render(SNAP_PREROLL, { hud: true, burnLabels: true }, CLAY_SCRIPT).texts()).not.toContain(DEMO_TEXT)
    expect(render(SNAP_PREROLL, { hud: true, burnLabels: false }, CLAY_DEMO_SCRIPT).texts()).not.toContain(DEMO_TEXT)
  })
})

describe('HUD', () => {
  const opts: RenderOptions = { hud: true, burnLabels: false }

  it('shows only items whose window includes snapshot.t (mid-stream)', () => {
    const texts = render(SNAP_MID_STREAM, opts).texts()
    expect(texts).toContain('Session length: 6:40')
    expect(texts).toContain('Void volume: 150 mL')
    expect(texts).toContain('Flow curve: reconstructed')
    expect(texts.some((s) => s.startsWith('Bristol type'))).toBe(false)
    expect(texts.some((s) => s.startsWith('Log length'))).toBe(false)
    expect(texts.some((s) => s.startsWith('Voids today'))).toBe(false)
  })

  it('shows only items whose window includes snapshot.t (log extrusion)', () => {
    const texts = render(SNAP_LOG_EXTRUSION, opts).texts()
    expect(texts).toContain('Bristol type: 4')
    expect(texts).toContain('Log length: 12 to 16 cm')
    expect(texts.some((s) => s.startsWith('Void volume'))).toBe(false)
  })

  it('treats a missing t1 as open-ended', () => {
    const texts = render(SNAP_FLUSH, opts).texts()
    expect(texts).toContain('Voids today: 5')
    expect(texts).toContain('Session length: 6:40')
  })

  it('tags each chip with a provenance word', () => {
    const mid = render(SNAP_MID_STREAM, opts).texts()
    expect(mid).toContain('MEASURED')
    expect(mid).toContain('MODELED')
    expect(render(SNAP_FLUSH, opts).texts()).toContain('DERIVED')
  })

  it('shows an unknown kind as MODELED, never as MEASURED', () => {
    const odd = { id: 'hud.x', label: 'Odd', value: '1', unit: '', kind: 'mystery' } as unknown as HudItem
    const texts = render(SNAP_PREROLL, opts, { ...CLAY_SCRIPT, hud: [odd] }).texts()
    expect(texts).toContain('Odd: 1')
    expect(texts).toContain('MODELED')
    expect(texts).not.toContain('MEASURED')
  })

  it('draws no HUD when opts.hud is false', () => {
    const texts = render(SNAP_MID_STREAM, { hud: false, burnLabels: false }).texts()
    expect(texts.some((s) => s.includes('Void volume'))).toBe(false)
    expect(texts).not.toContain('MEASURED')
  })

  it('collapses overflow into a "+N more" chip on a short canvas', () => {
    const many: HudItem[] = Array.from({ length: 30 }, (_, i) => ({
      id: `hud.m${i}`,
      label: `Item ${i}`,
      value: String(i),
      unit: '',
      kind: 'derived',
    }))
    const rec = render(SNAP_PREROLL, opts, { ...CLAY_SCRIPT, hud: many }, { width: 800, height: 300, dpr: 1 })
    expect(rec.texts().some((s) => /^\+\d+ more in the list below$/.test(s))).toBe(true)
    expectAllFinite(rec)
  })
})

describe('captions and clock', () => {
  const opts: RenderOptions = { hud: false, burnLabels: false }

  it('shows a caption only while it is active', () => {
    expect(render(SNAP_PREROLL, opts).texts()).toContain('Waiting quietly, time compressed')
    expect(render(SNAP_MID_STREAM, opts).texts()).not.toContain('Waiting quietly, time compressed')
  })

  it('draws sim and real time with a squished note when they diverge', () => {
    const texts = render(SNAP_PREROLL, opts).texts()
    expect(texts).toContain('sim 0:01.0')
    expect(texts).toContain('real 1:00')
    expect(texts.some((s) => s.startsWith('time squished'))).toBe(true)
  })

  it('omits the note when the clocks agree', () => {
    const script: FlushScript = {
      ...CLAY_SCRIPT,
      timeline: [
        { simT: 0, realT: 0 },
        { simT: 40, realT: 40 },
      ],
    }
    const texts = render(SNAP_MID_STREAM, opts, script).texts()
    expect(texts).toContain('sim 0:08.0')
    expect(texts).toContain('real 0:08')
    expect(texts.some((s) => s.includes('squished'))).toBe(false)
  })
})

describe('purity', () => {
  it('never mutates the snapshot, geometry, script or options', () => {
    for (const { snapshot } of CLAY_MOMENTS) {
      for (const script of [CLAY_SCRIPT, CLAY_DEMO_SCRIPT]) {
        const opts: RenderOptions = { hud: true, burnLabels: true }
        const view = { width: 900, height: 600, dpr: 2 }
        const before = structuredClone({ snapshot, geometry: CLAY_GEOMETRY, script, opts, view })
        render(snapshot, opts, script, view)
        expect({ snapshot, geometry: CLAY_GEOMETRY, script, opts, view }).toEqual(before)
      }
    }
  })
})
