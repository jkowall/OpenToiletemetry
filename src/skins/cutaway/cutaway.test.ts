import { describe, expect, it } from 'vitest'
import { totalTicks } from '../../contracts/emission.ts'
import type { FlushScript } from '../../contracts/script.ts'
import type { RenderOptions, SimSnapshot } from '../../contracts/sim.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver } from '../../sim/index.ts'
import { skin } from './index.ts'
import { computeLayout, worldView } from './layout.ts'
import { compressionAt, formatClock, wrapText } from './overlay.ts'
import { bowlFeatures, sceneBounds, seatPieces, waterPolygon } from './scene.ts'

interface Call {
  name: string
  args: unknown[]
}

/**
 * A recording stand-in for CanvasRenderingContext2D: every method call is logged, every
 * property write is kept, measureText approximates glyph widths from the font size.
 */
function recordingContext() {
  const calls: Call[] = []
  const props: Record<string, unknown> = { font: '10px sans-serif', globalAlpha: 1 }
  const methods: Record<string, (...a: unknown[]) => unknown> = {
    measureText: (text: unknown) => {
      const size = parseFloat(/([\d.]+)px/.exec(String(props.font))?.[1] ?? '10')
      return { width: String(text).length * size * 0.55 }
    },
    createLinearGradient: () => ({ addColorStop: () => {} }),
  }
  const ctx = new Proxy(
    {},
    {
      get(_t, key: string) {
        if (key in props) return props[key]
        return (...args: unknown[]) => {
          calls.push({ name: key, args })
          return methods[key]?.(...args)
        }
      },
      set(_t, key: string, value) {
        props[key] = value
        calls.push({ name: `set:${key}`, args: [value] })
        return true
      },
    },
  ) as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}

function snapshotsAt(script: FlushScript, times: number[]): { snap: SimSnapshot; geometry: ReturnType<typeof createKinematicSolver>['geometry'] }[] {
  const s = createKinematicSolver()
  s.reset(script)
  const out = []
  let tick = 0
  for (const t of times) {
    const target = Math.min(totalTicks(script.durationS), Math.round(t * 120))
    while (tick < target) {
      s.step()
      tick++
    }
    // deep-ish copy: the snapshot is borrowed
    const snap = s.snapshot()
    const f = snap.fluid
    out.push({
      snap: {
        ...snap,
        fluid: {
          count: f.count,
          x: f.x.slice(0, f.count),
          y: f.y.slice(0, f.count),
          vx: f.vx.slice(0, f.count),
          vy: f.vy.slice(0, f.count),
          r: f.r.slice(0, f.count),
          kind: f.kind.slice(0, f.count),
          src: f.src.slice(0, f.count),
        },
      },
      geometry: s.geometry,
    })
  }
  return out
}

function texts(calls: Call[]): string[] {
  return calls.filter((c) => c.name === 'fillText').map((c) => String(c.args[0]))
}

function assertNumericArgsFinite(calls: Call[]): void {
  for (const c of calls) {
    for (const a of c.args) {
      if (typeof a === 'number' && !Number.isFinite(a)) throw new Error(`${c.name} called with ${a}`)
    }
  }
}

const VIEWS = [
  { width: 960, height: 540, dpr: 1 },
  { width: 1280, height: 720, dpr: 2 },
  { width: 390, height: 844, dpr: 3 },
  { width: 120, height: 90, dpr: 1.5 },
]

describe('cutaway skin', () => {
  it('has the contract identity', () => {
    expect(skin.id).toBe('cutaway')
    expect(skin.name.length).toBeGreaterThan(0)
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s: draws at several times and sizes without throwing', (_id, script) => {
    const times = [0, 1.5, 3, 6, 12, 25, 33, 38, script.durationS - 7, script.durationS - 4, script.durationS]
    for (const { snap, geometry } of snapshotsAt(script, times)) {
      for (const view of VIEWS) {
        for (const opts of [
          { hud: true, burnLabels: true },
          { hud: false, burnLabels: false },
        ] satisfies RenderOptions[]) {
          const { ctx, calls } = recordingContext()
          expect(() => skin.draw(ctx, view, snap, geometry, script, opts)).not.toThrow()
          assertNumericArgsFinite(calls)
          // sharp at any DPR: the skin draws in CSS px through a dpr transform
          const st = calls.find((c) => c.name === 'setTransform')
          expect(st?.args).toEqual([view.dpr, 0, 0, view.dpr, 0, 0])
          // balanced save/restore so the context is left as found
          const saves = calls.filter((c) => c.name === 'save').length
          const restores = calls.filter((c) => c.name === 'restore').length
          expect(saves).toBe(restores)
        }
      }
    }
  })

  it('burns the disclaimer and the DEMO watermark only when asked', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const [{ snap, geometry }] = snapshotsAt(script, [30]) as [{ snap: SimSnapshot; geometry: never }]
    const burned = recordingContext()
    skin.draw(burned.ctx, { width: 1280, height: 720, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: true })
    const t = texts(burned.calls)
    const joined = t.join(' ')
    expect(joined).toContain(script.disclaimer)
    expect(t).toContain('DEMO')

    const live = recordingContext()
    skin.draw(live.ctx, { width: 1280, height: 720, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: false })
    const lt = texts(live.calls)
    expect(lt.join(' ')).not.toContain(script.disclaimer)
    expect(lt).not.toContain('DEMO')

    const notDemo = { ...script, demo: false }
    const real = recordingContext()
    skin.draw(real.ctx, { width: 1280, height: 720, dpr: 1 }, snap, geometry, notDemo, { hud: true, burnLabels: true })
    const rt = texts(real.calls)
    expect(rt.join(' ')).toContain(script.disclaimer)
    expect(rt).not.toContain('DEMO')
  })

  it('shows active HUD items with a provenance badge and a legend', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const [{ snap, geometry }] = snapshotsAt(script, [30]) as [{ snap: SimSnapshot; geometry: never }]
    const { ctx, calls } = recordingContext()
    skin.draw(ctx, { width: 1600, height: 900, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: false })
    const t = texts(calls)
    expect(t).toContain('Void volume')
    expect(t).toContain('250 mL')
    expect(t).toContain('Bristol type')
    // the extrusion-speed item has t1 = 35 and is still active at 30; the paper count starts at 41
    expect(t).toContain('Extrusion speed')
    expect(t).not.toContain('Paper wads')
    for (const abbr of ['MEA', 'DER', 'MOD']) expect(t).toContain(abbr)
    for (const word of ['measured', 'derived', 'modeled']) expect(t).toContain(word)

    const off = recordingContext()
    skin.draw(off.ctx, { width: 1600, height: 900, dpr: 1 }, snap, geometry, script, { hud: false, burnLabels: false })
    expect(texts(off.calls)).not.toContain('Void volume')
  })

  it('shows sim and real clocks with a time-compressed indicator when they diverge', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const [early, late] = snapshotsAt(script, [1, 30])
    const a = recordingContext()
    skin.draw(a.ctx, { width: 1280, height: 720, dpr: 1 }, early!.snap, early!.geometry, script, { hud: true, burnLabels: false })
    expect(texts(a.calls).some((s) => s.startsWith('time compressed x'))).toBe(true)
    const b = recordingContext()
    skin.draw(b.ctx, { width: 1280, height: 720, dpr: 1 }, late!.snap, late!.geometry, script, { hud: true, burnLabels: false })
    const tb = texts(b.calls)
    expect(tb).toContain('0:30.0')
    expect(tb).toContain('1:28')
    expect(tb).toContain('time compressed')

    const standing = FIXTURE_SCRIPTS[0]!
    const [s] = snapshotsAt(standing, [10])
    const c = recordingContext()
    skin.draw(c.ctx, { width: 1280, height: 720, dpr: 1 }, s!.snap, s!.geometry, standing, { hud: true, burnLabels: false })
    expect(texts(c.calls).some((x) => x.startsWith('time compressed'))).toBe(false)
  })

  it('draws active captions', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const [{ snap, geometry }] = snapshotsAt(script, [1]) as [{ snap: SimSnapshot; geometry: never }]
    const { ctx, calls } = recordingContext()
    skin.draw(ctx, { width: 1280, height: 720, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: false })
    expect(texts(calls)).toContain('Settling in (time compressed)')
  })

  it('colours the stream with each event colour', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const [{ snap, geometry }] = snapshotsAt(script, [8]) as [{ snap: SimSnapshot; geometry: never }]
    const { ctx, calls } = recordingContext()
    skin.draw(ctx, { width: 1280, height: 720, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: false })
    const fills = calls.filter((c) => c.name === 'set:fillStyle').map((c) => c.args[0])
    expect(fills).toContain('#efd56a')
  })

  it('does not mutate its inputs', () => {
    const script = FIXTURE_SCRIPTS[3]!
    const [{ snap, geometry }] = snapshotsAt(script, [2.3]) as [{ snap: SimSnapshot; geometry: never }]
    const before = JSON.stringify({ snap, geometry, script }, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v))
    const { ctx } = recordingContext()
    skin.draw(ctx, { width: 800, height: 600, dpr: 2 }, snap, geometry, script, { hud: true, burnLabels: true })
    const after = JSON.stringify({ snap, geometry, script }, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v))
    expect(after).toBe(before)
  })
})

describe('cutaway helpers', () => {
  it('fits the drawn scene (not the solver bounds) into the stage, centred, origins in view', () => {
    // changed in the review round: the skin used to letterbox geometry.bounds, which left
    // a lot of dead space; it now frames what it draws, with a margin
    for (const script of FIXTURE_SCRIPTS) {
      const solver = createKinematicSolver()
      solver.reset(script)
      const g = solver.geometry
      const b = sceneBounds(g, bowlFeatures(g), script)
      expect(b.maxY - b.minY).toBeLessThanOrEqual(g.bounds.maxY - g.bounds.minY)
      for (const view of [...VIEWS, { width: 405, height: 720, dpr: 1 }, { width: 1260, height: 540, dpr: 1 }]) {
        const layout = computeLayout({ width: view.width, height: view.height, hud: true, footerLines: 2 })
        const m = layout.fs * 0.6
        const v = worldView(g, layout.stage, b, m)
        const x0 = v.sx(b.minX)
        const x1 = v.sx(b.maxX)
        const y0 = v.sy(b.maxY)
        const y1 = v.sy(b.minY)
        const st = layout.stage
        expect(x0).toBeGreaterThanOrEqual(st.x - 1e-6)
        expect(x1).toBeLessThanOrEqual(st.x + st.w + 1e-6)
        expect(y0).toBeGreaterThanOrEqual(st.y - 1e-6)
        expect(y1).toBeLessThanOrEqual(st.y + st.h + 1e-6)
        // one axis fills the stage up to the margin, the other is centred
        const mm = Math.min(m, st.w * 0.2, st.h * 0.2)
        const fillsX = Math.abs(x1 - x0 - (st.w - 2 * mm)) < 1e-6
        const fillsY = Math.abs(y1 - y0 - (st.h - 2 * mm)) < 1e-6
        expect(fillsX || fillsY).toBe(true)
        expect((x0 + x1) / 2).toBeCloseTo(st.x + st.w / 2, 6)
        expect((y0 + y1) / 2).toBeCloseTo(st.y + st.h / 2, 6)
        // both origins stay in view (a standing origin sits far above the rim)
        for (const o of [g.urineOrigin, g.stoolOrigin]) {
          expect(v.sy(o.y)).toBeGreaterThanOrEqual(st.y)
          expect(v.sx(o.x)).toBeGreaterThanOrEqual(st.x)
        }
        // panels do not overlap the stage
        if (layout.collapsed) expect(layout.hud.w).toBe(0)
        else if (layout.landscape) expect(layout.hud.x).toBeGreaterThanOrEqual(st.x + st.w)
        else expect(layout.hud.y).toBeGreaterThanOrEqual(st.y + st.h)
      }
    }
  })

  it('collapses the readout panel below 520 px of canvas width', () => {
    const narrow = computeLayout({ width: 390, height: 300, hud: true, footerLines: 2 })
    expect(narrow.collapsed).toBe(true)
    expect(narrow.hud.w).toBe(0)
    expect(narrow.legend.h).toBeGreaterThan(0)
    expect(narrow.stage.w).toBeGreaterThan(390 * 0.9)
    const wide = computeLayout({ width: 768, height: 432, hud: true, footerLines: 2 })
    expect(wide.collapsed).toBe(false)
    expect(wide.hud.w).toBeGreaterThan(0)
  })

  it('cuts the lowered seat at both rims instead of spanning the opening', () => {
    const solver = createKinematicSolver()
    solver.reset(FIXTURE_SCRIPTS[1]!)
    const f = bowlFeatures(solver.geometry)
    const pieces = seatPieces(f)
    expect(pieces).toHaveLength(2)
    // a falling paper wad in the middle of the opening is never "on" the seat
    for (const [x0, x1] of pieces) expect(x0 > 0 || x1 < 0).toBe(true)
    expect(pieces[0]![1]).toBeLessThan(f.rimLeft.x + 2)
    expect(pieces[1]![0]).toBeGreaterThan(f.rimRight.x - 2)
  })

  it('clips the bowl outline at the water level', () => {
    const outline = [
      { x: -10, y: 10 },
      { x: -5, y: -5 },
      { x: 5, y: -5 },
      { x: 10, y: 10 },
    ]
    const poly = waterPolygon(outline, 0)
    expect(poly[0]!.y).toBe(0)
    expect(poly[poly.length - 1]!.y).toBe(0)
    expect(poly[0]!.x).toBeCloseTo(-20 / 3, 6)
    expect(poly).toHaveLength(4)
  })

  it('formats clocks and compression', () => {
    expect(formatClock(0)).toBe('0:00.0')
    expect(formatClock(75.25)).toBe('1:15.3')
    expect(formatClock(75.25, false)).toBe('1:15')
    expect(formatClock(3725, false)).toBe('1:02:05')
    expect(formatClock(Number.NaN)).toBe('0:00.0')
    const script = FIXTURE_SCRIPTS[1]!
    expect(compressionAt(script, 1)).toBeCloseTo(30, 6)
    expect(compressionAt(script, 10)).toBe(1)
    expect(compressionAt(script, 50)).toBe(0)
  })

  it('wraps text to a width', () => {
    const { ctx } = recordingContext()
    ctx.font = '10px sans-serif'
    const lines = wrapText(ctx, 'one two three four five six seven', 60)
    expect(lines.join(' ')).toBe('one two three four five six seven')
    expect(lines.length).toBeGreaterThan(1)
    for (const l of lines) expect(l.length * 5.5).toBeLessThanOrEqual(60 + 5.5 * 6)
  })
})
