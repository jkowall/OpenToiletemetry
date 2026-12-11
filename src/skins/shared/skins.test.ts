/**
 * Honesty checks that hold for every skin: no label is cut with an ellipsis, a modeled
 * value keeps its word and both ends of its band, the readout panel collapses on narrow
 * canvases, and no session id or date reaches the pixels.
 */
import { describe, expect, it } from 'vitest'
import { totalTicks } from '../../contracts/emission.ts'
import type { FlushScript, HudItem } from '../../contracts/script.ts'
import { FluidKind, type SceneGeometry, type SimSnapshot, type Skin } from '../../contracts/sim.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver } from '../../sim/index.ts'
import { skin as blueprint } from '../blueprint/index.ts'
import { skin as clay } from '../clay/index.ts'
import { skin as cutaway } from '../cutaway/index.ts'
import { drawFluid, drawPoolBody, hasParticlePool } from '../cutaway/scene.ts'
import { FALLBACK_DISCLAIMER, PLAYGROUND_SESSION_ID, displayKind, isPlaceholderValue } from './scene-info.ts'
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../../contracts/legal.ts'
import { READOUT_PANEL_MIN_WIDTH } from './text-fit.ts'

const SKINS: Skin[] = [cutaway, blueprint, clay]

interface Rec {
  ctx: CanvasRenderingContext2D
  texts: string[]
  calls: { name: string; args: unknown[] }[]
}

function recorder(): Rec {
  const texts: string[] = []
  const calls: { name: string; args: unknown[] }[] = []
  const props: Record<string, unknown> = { font: '10px sans-serif', globalAlpha: 1 }
  const gradient = { addColorStop: () => {} }
  const methods: Record<string, (...a: unknown[]) => unknown> = {
    measureText: (text: unknown) => {
      const size = parseFloat(/([\d.]+)px/.exec(String(props.font))?.[1] ?? '10')
      return { width: String(text).length * size * 0.56 }
    },
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createPattern: () => null,
    fillText: (t: unknown) => {
      texts.push(String(t))
    },
    strokeText: (t: unknown) => {
      texts.push(String(t))
    },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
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
        return true
      },
    },
  ) as unknown as CanvasRenderingContext2D
  return { ctx, texts, calls }
}

/** Long, realistic readouts (the shape the compiler produces for a combined session). */
const LONG_HUD: HudItem[] = [
  { id: 'session.duration', label: 'Session duration', value: '336', unit: 's', kind: 'measured' },
  { id: 'session.dwell_ratio', label: 'Dwell ratio', value: '0.525', unit: '1', kind: 'derived' },
  { id: 'urine.volume', label: 'Void volume', value: '700', unit: 'mL', kind: 'measured' },
  // A placeholder never carries kind 'measured' (script.ts round-two clarification).
  { id: 'urine.flow.avg', label: 'Average flow', value: 'not measured', unit: '', kind: 'derived' },
  { id: 'hud.exit_speed', label: 'Exit speed at peak (modeled)', value: '0.887 to 1.2', unit: 'm/s', kind: 'modeled' },
  { id: 'hud.colour', label: 'Urine colour', value: 'not measured (default shown)', unit: '', kind: 'modeled' },
  { id: 'stool.bristol', label: 'Bristol type', value: '3', unit: '', kind: 'measured' },
  { id: 'stool.time_to_first', label: 'Time to first movement', value: '129', unit: 's', kind: 'measured' },
  { id: 'stool.active', label: 'Active evacuation time', value: '130', unit: 's', kind: 'measured' },
  { id: 'stool.mass.band', label: 'Stool mass band (modeled)', value: '80 to 180', unit: 'g', kind: 'modeled' },
  { id: 'stool.extrusion_speed', label: 'Extrusion speed (modeled)', value: '1 to 3', unit: 'cm/s', kind: 'modeled' },
  { id: 'stool.length', label: 'Stool length (modeled)', value: '12.6 to 28.3', unit: 'cm', kind: 'modeled' },
]

const SECRET_ID = 'SE-qz7w9x4v2k'

function scripts(): FlushScript[] {
  return FIXTURE_SCRIPTS.map((s) => ({ ...s, sessionId: SECRET_ID, hud: [...s.hud, ...LONG_HUD] }))
}

function snapshotsAt(script: FlushScript, fractions: number[]): { snap: SimSnapshot; geometry: SceneGeometry }[] {
  const s = createKinematicSolver()
  s.reset(script)
  let tick = 0
  const out: { snap: SimSnapshot; geometry: SceneGeometry }[] = []
  for (const f of fractions) {
    const target = Math.min(totalTicks(script.durationS), Math.round(script.durationS * f * 120))
    while (tick < target) {
      s.step()
      tick++
    }
    out.push({ snap: structuredClone(s.snapshot()), geometry: s.geometry })
  }
  return out
}

const VIEWS = [
  { width: 320, height: 240 },
  { width: 390, height: 300 },
  { width: 405, height: 720 },
  { width: 768, height: 432 },
  { width: 768, height: 1024 },
  { width: 1260, height: 540 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]

const ELLIPSIS = /(…|\.\.\.)\s*$/

describe.each(SKINS.map((s) => [s.id, s] as const))('%s honesty', (_id, skin) => {
  it('never cuts a label, keeps "(modeled)" and both band ends, and counts what it leaves out', () => {
    for (const script of scripts()) {
      for (const { snap, geometry } of snapshotsAt(script, [0.25, 0.5, 0.75])) {
        for (const v of VIEWS) {
          const rec = recorder()
          skin.draw(rec.ctx, { ...v, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: true })
          const where = `${skin.id} ${v.width}x${v.height} t=${snap.t.toFixed(1)}`
          expect(rec.texts.filter((t) => ELLIPSIS.test(t)), where).toEqual([])
          // "(modeled" is never split from its closing bracket on a line
          for (const t of rec.texts) if (/\(modeled/i.test(t)) expect(t, where).toMatch(/\(modeled\)/i)
          const joined = rec.texts.join(' ').toLowerCase()
          const active = script.hud.filter((h) => (h.t0 === undefined || snap.t >= h.t0) && (h.t1 === undefined || snap.t <= h.t1))
          if (v.width >= READOUT_PANEL_MIN_WIDTH) {
            const more = /more in the list below/.test(joined)
            for (const h of active) {
              const shown = joined.includes(h.label.toLowerCase())
              if (!shown) expect(more, `${where}: ${h.label} is neither drawn nor counted`).toBe(true)
              // a drawn band keeps both ends
              if (shown && / to /.test(h.value)) {
                const [lo, hi] = h.value.split(' to ')
                expect(joined, `${where}: ${h.label}`).toContain(lo!.toLowerCase())
                expect(joined, `${where}: ${h.label}`).toContain(hi!.toLowerCase())
              }
            }
          } else {
            // collapsed: no readout rows, but the provenance legend is still explained
            expect(joined, where).not.toContain('stool length')
            expect(joined, where).toContain('measured')
            expect(joined, where).toContain('modeled')
          }
        }
      }
    }
  })

  it('draws no session id and no date or time of day', () => {
    for (const script of scripts()) {
      for (const { snap, geometry } of snapshotsAt(script, [0.1, 0.6])) {
        for (const v of [VIEWS[0]!, VIEWS[6]!]) {
          const rec = recorder()
          skin.draw(rec.ctx, { ...v, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: true })
          for (const t of rec.texts) {
            expect(t).not.toContain(SECRET_ID.slice(0, 6))
            expect(t.toLowerCase()).not.toContain(SECRET_ID.slice(3, 9).toLowerCase())
            expect(t).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/)
            expect(t).not.toMatch(/\b\d{1,2}:\d{2}\s?(am|pm)\b/i)
          }
        }
      }
    }
  })

  it('never calls made-up playground inputs measured', () => {
    const script = { ...scripts()[1]!, sessionId: PLAYGROUND_SESSION_ID }
    const [{ snap, geometry }] = snapshotsAt(script, [0.5]) as [{ snap: SimSnapshot; geometry: SceneGeometry }]
    for (const v of [VIEWS[0]!, VIEWS[6]!]) {
      const rec = recorder()
      skin.draw(rec.ctx, { ...v, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: true })
      const joined = rec.texts.join(' ').toLowerCase()
      // "not measured" is a value, not a provenance word
      expect(joined).not.toMatch(/(?<!not )\bmeasured\b/)
      expect(rec.texts).not.toContain('MEA')
      expect(rec.texts).not.toContain('[M]')
      expect(joined).toMatch(/made-up|\binp\b|\[i\]/)
    }
  })
})

describe('cutaway particle pool', () => {
  function poolSnapshot(n: number): SimSnapshot {
    const mk = () => new Float32Array(n)
    const fluid = { count: n, x: mk(), y: mk(), vx: mk(), vy: mk(), r: mk(), kind: new Uint8Array(n), src: new Int16Array(n) }
    for (let i = 0; i < n; i++) {
      fluid.x[i] = -8 + (i % 60) * 0.27
      fluid.y[i] = -Math.floor(i / 60) * 0.2
      fluid.r[i] = 0.18
      fluid.kind[i] = i % 7 === 0 ? FluidKind.urine : FluidKind.water
      fluid.src[i] = i % 7 === 0 ? 1 : -1
    }
    return {
      t: 5,
      tick: 600,
      fluid,
      bodies: [],
      paper: [],
      bowl: { waterLevel: 0.5, tintHex: '#d8e6a0', turbidity: 0.1, flush: 0 },
      urineRate: 0,
      fx: [],
    }
  }

  it('detects a particle-resolved pool from the snapshot alone', () => {
    expect(hasParticlePool(poolSnapshot(3000))).toBe(true)
    const s = createKinematicSolver()
    s.reset(FIXTURE_SCRIPTS[0]!)
    for (let i = 0; i < 1200; i++) s.step()
    expect(hasParticlePool(s.snapshot())).toBe(false)
  })

  it('draws 3000 pooled particles as a few blended fills, not one outlined blob each', () => {
    const snap = poolSnapshot(3000)
    const rec = recorder()
    const v = { scale: 10, sx: (x: number) => 400 + x * 10, sy: (y: number) => 300 - y * 10, len: (c: number) => c * 10 }
    drawPoolBody(rec.ctx, v, snap, FIXTURE_SCRIPTS[0]!)
    drawFluid(rec.ctx, v, snap, FIXTURE_SCRIPTS[0]!)
    const fills = rec.calls.filter((c) => c.name === 'fill').length
    const strokes = rec.calls.filter((c) => c.name === 'stroke').length
    expect(fills).toBeLessThanOrEqual(6)
    expect(strokes).toBe(0)
  })
})

describe('placeholder rows never get a measured badge (defence in depth)', () => {
  /** The token each skin draws as the measured provenance badge. */
  const MEASURED_BADGE: Record<string, string> = { cutaway: 'MEA', blueprint: '[M]', clay: 'MEASURED' }
  const row = (value: string, kind: HudItem['kind']): HudItem => ({ id: 'urine.flow.avg', label: 'Average flow', value, unit: '', kind })

  /** The token each skin draws as the derived provenance badge. */
  const DERIVED_BADGE: Record<string, string> = { cutaway: 'DER', blueprint: '[D]', clay: 'DERIVED' }

  function badges(skin: Skin, hud: HudItem[], tokens: Record<string, string> = MEASURED_BADGE): number {
    const base = { ...FIXTURE_SCRIPTS[0]!, sessionId: SECRET_ID }
    const script: FlushScript = { ...base, hud }
    const [{ snap, geometry }] = snapshotsAt(script, [0.5]) as [{ snap: SimSnapshot; geometry: SceneGeometry }]
    const rec = recorder()
    skin.draw(rec.ctx, { width: 1280, height: 720, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: true })
    expect(rec.texts.join(' ').toLowerCase()).toContain('average flow')
    return rec.texts.filter((t) => t.trim() === tokens[skin.id]).length
  }

  // honesty-F9: a missing value shows its reason and no provenance badge at all, so a
  // placeholder row adds neither a measured nor a derived badge (it used to be badged derived).
  for (const skin of SKINS) {
    it(`${skin.id}: a "not measured" row with kind measured or derived draws no badge`, () => {
      expect(MEASURED_BADGE[skin.id]).toBeDefined()
      const all = (hud: HudItem[]) => badges(skin, hud) + badges(skin, hud, DERIVED_BADGE)
      // baseline: the legend's badges only (a derived placeholder row draws none either)
      const baseline = all([row('not measured', 'derived')])
      // controls: a real measured or derived value does add a badge, so the count detects it
      expect(all([row('42', 'measured')])).toBeGreaterThan(baseline)
      expect(all([row('42', 'derived')])).toBeGreaterThan(baseline)
      for (const placeholder of ['not measured', 'Not measured (default shown)', 'unavailable']) {
        expect(all([row(placeholder, 'measured')])).toBe(baseline)
      }
    })
  }

  it('displayKind returns no badge only for placeholder values on measured or derived rows', () => {
    expect(displayKind('measured', false, 'not measured')).toBe('none')
    expect(displayKind('derived', false, 'unavailable')).toBe('none')
    expect(displayKind('measured', false, '250')).toBe('measured')
    expect(displayKind('measured', false)).toBe('measured')
    expect(displayKind('measured', true, 'unavailable')).toBe('none')
    expect(displayKind('modeled', false, 'not measured')).toBe('modeled')
    expect(isPlaceholderValue('not measured (modeled placement)')).toBe(true)
    expect(isPlaceholderValue('measured 3 times')).toBe(false)
  })

  it('a row whose value is only a dataset reason gets no badge, whatever its kind (honesty-F9)', () => {
    expect(displayKind('modeled', false, 'poo.volume not present')).toBe('none')
    expect(displayKind('modeled', false, 'not modeled for loose stool (Bristol 6 to 7)')).toBe('none')
    expect(displayKind('modeled', false, 'drawn in 2 pieces (not reported)')).toBe('modeled')
    expect(displayKind('modeled', false, 'not modeled for loose stool')).toBe('none')
  })
})

describe('burned disclaimer wording (HON-06, MARK-01)', () => {
  it('the fallback comes from legal.ts', () => {
    expect(FALLBACK_DISCLAIMER).toBe(`${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`)
  })
  for (const skin of SKINS) {
    it(`${skin.id}: a script without a disclaimer still burns the full fallback, every word, at 320 px`, () => {
      const script: FlushScript = { ...FIXTURE_SCRIPTS[0]!, disclaimer: '' }
      const [{ snap, geometry }] = snapshotsAt(script, [0.5]) as [{ snap: SimSnapshot; geometry: SceneGeometry }]
      const rec = recorder()
      skin.draw(rec.ctx, { width: 320, height: 240, dpr: 1 }, snap, geometry, script, { hud: true, burnLabels: true })
      const joined = rec.texts.join(' ').replace(/\s+/g, ' ')
      expect(joined).toContain(FALLBACK_DISCLAIMER)
    })
  }
})
