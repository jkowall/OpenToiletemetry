/**
 * The replay on real-shaped sessions (src/derive/real-shape.ts), derived end to end.
 * Synthetic data only.
 *
 * H1: the API sends active-time.pee, active-time.poo and active-time.total on nearly
 * every device visit, '0' when the activity did not happen (F5, F11). Derive no longer
 * treats a zero row as evidence; the compiler gates the stool lane on isStoolSession and
 * draws only voids with urination evidence, so a pee-only visit is not drawn with a
 * stool, and a stool-only or empty visit is not captioned "Urination detected".
 *
 * H6: photo entries (APP_IMAGE) and records of an unrecognised type keep the event
 * structure and say where they came from (hud.session.source and a caption).
 *
 * O1: a combined visit (no volume or flow, F1) holds its caption slot for the measured
 * active time and shows that active time as measured.
 */
import { describe, expect, it } from 'vitest'
import { isStoolSession } from '../contracts/derived.ts'
import type { DerivedSession } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import type { CaptionEvent, FlushScript } from '../contracts/script.ts'
import { derive } from '../derive/index.ts'
import {
  realAppImage,
  realCombined,
  realNeither,
  realPeeOnly,
  realStoolNullHabits,
  realStoolOnly,
  realUnknownType,
} from '../derive/real-shape.ts'
import { UTC_SETTINGS } from '../derive/testing.ts'
import { compile, resolvePosture } from './compile.ts'
import { CAPTION_VOLUME_NOT_MEASURED, SOURCE_CAPTION } from './constants.ts'
import { FIXTURE_SCRIPTS } from './fixtures.ts'
import { HUD_LOCAL, SESSION_SOURCE_TEXT, sessionSource } from './hud.ts'
import { makeContext, makeSession, makeStool, makeVoid } from './testing.ts'
import { validateScript } from './validate.ts'

const OPTS = { generatedAt: '2026-12-09T12:00:00Z', demo: true }
const at = (h: number) => Date.parse(`2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`)

const ds = derive(
  [
    realPeeOnly({ id: 'pee', startMs: at(7) }),
    // a positive active-time.poo on a visit flagged without stool: timing only (set below)
    realPeeOnly({ id: 'pee-poo-active', startMs: at(8) }),
    realNeither({ id: 'neither', startMs: at(9) }),
    realStoolOnly({ id: 'stool', startMs: at(10) }),
    realCombined({ id: 'combined', startMs: at(11), activePeeS: 15 }),
    realStoolNullHabits({ id: 'nullhabits', startMs: at(13) }),
    realAppImage({ id: 'photo', startMs: at(15) }),
    realUnknownType({ id: 'unknown', startMs: at(17), type: 'SOMETHING_NEW' }),
  ].map((s) =>
    s.id === 'pee-poo-active'
      ? { ...s, metrics: (s.metrics ?? []).map((m) => (m.series === 'active-time.poo' ? { ...m, value: '4000000' } : m)) }
      : s,
  ),
  UTC_SETTINGS,
  OPTS,
)
const ctx = { settings: { ...ds.settings, posture: 'auto' as const }, registry: ds.registry, demo: true }
const byId = (id: string): DerivedSession => ds.sessions.find((s) => s.id === id)!
const scriptOf = (id: string): FlushScript => compile(byId(id), ctx)
const kinds = (script: FlushScript) => script.events.map((e) => e.kind)
const captions = (script: FlushScript): CaptionEvent[] => script.events.filter((e): e is CaptionEvent => e.kind === 'caption')
const hud = (script: FlushScript, id: string) => script.hud.filter((h) => h.id === id)

describe('H1: zero activity rows draw no phantom stool and no phantom void', () => {
  it('a pee-only visit draws no stool, no wrap-up, no stool readouts, and stands', () => {
    const script = scriptOf('pee')
    expect(kinds(script)).not.toContain('stool')
    expect(kinds(script)).toContain('urine')
    // no stool wrap-up caption (stoolWrapUpCaption); the generic idle-tail compression
    // caption "Wrap-up N s (time compressed)" is about the clock, not a stool
    expect(captions(script).map((c) => c.text).join(' ')).not.toMatch(/Wrap-up[^)]*\((measured|duration not measured)/)
    expect(script.hud.filter((h) => h.id.startsWith('stool.') || h.id.startsWith('hud.stool.'))).toEqual([])
    expect(script.posture).toBe('standing')
    expect(validateScript(script)).toEqual([])
  })

  it('a positive active-time.poo on a visit without stool is timing only: no stool is drawn', () => {
    const s = byId('pee-poo-active')
    expect(s.stool).not.toBeNull()
    expect(isStoolSession(s)).toBe(false)
    const script = compile(s, ctx)
    expect(kinds(script)).not.toContain('stool')
    expect(script.posture).toBe('standing')
  })

  it('a visit with neither activity draws only captions and the flush, seated by the fallback', () => {
    const s = byId('neither')
    expect(s.voids).toEqual([])
    const script = compile(s, ctx)
    expect(kinds(script).filter((k) => k !== 'caption' && k !== 'flush')).toEqual([])
    expect(kinds(script).filter((k) => k === 'flush')).toHaveLength(1)
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(script.posture).toBe('seated')
    expect(validateScript(script)).toEqual([])
  })

  it('a stool-only visit is not captioned "Urination detected" and is drawn seated with its stool', () => {
    const script = scriptOf('stool')
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(hud(script, M.urineVolume)).toEqual([])
    expect(kinds(script)).toContain('stool')
    expect(script.posture).toBe('seated')
    // the stool wrap-up caption the pee-only case must not have
    expect(captions(script).map((c) => c.text).join(' ')).toMatch(/Wrap-up[^)]*\((measured|duration not measured)/)
  })

  it('a stool visit with all-null bathroomHabits (F7) still compiles to a seated stool replay', () => {
    const script = scriptOf('nullhabits')
    expect(kinds(script)).toContain('stool')
    expect(script.posture).toBe('seated')
    expect(validateScript(script)).toEqual([])
  })

  it('resolvePosture: a timing-only stool record with a flowing void stands', () => {
    const timingOnly = makeStool({ bristol: null, volume: null, diameter: null, buoyancy: null, activeS: 0 })
    expect(resolvePosture({ hasStool: false, stool: timingOnly, voids: [makeVoid()] }, 'auto')).toBe('standing')
    expect(resolvePosture({ hasStool: true, stool: timingOnly, voids: [makeVoid()] }, 'auto')).toBe('seated')
  })

  it('an older dataset void with no urination evidence is neither drawn nor counted', () => {
    const phantom = makeVoid({
      t: null,
      volumeMl: null,
      qAvgMlS: null,
      qMaxMlS: null,
      activeS: 0,
      osmolality: null,
      colorHex: null,
      flowAvailable: false,
    })
    const real = makeVoid({ index: 1, key: 'test#v1' })
    const script = compile(makeSession({ hasUrination: false, voids: [phantom, real] }), makeContext())
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(script.events.filter((e) => e.kind === 'urine').map((e) => (e.kind === 'urine' ? e.voidIndex : -1))).toEqual([1])
    expect(hud(script, HUD_LOCAL.urineVoidsDrawn)).toEqual([])
    // hasUrination keeps it: the flag alone is evidence of the one void
    const flagged = compile(makeSession({ hasUrination: true, voids: [phantom] }), makeContext())
    expect(captions(flagged).map((c) => c.text)).toContain(CAPTION_VOLUME_NOT_MEASURED)
  })
})

describe('O1: a combined visit keeps its measured active time', () => {
  it('the caption slot spans the measured 15 s, the HUD shows it as measured, and no stream is drawn', () => {
    const s = byId('combined')
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.volumeMl).toBeNull()
    expect(s.voids[0]!.activeS).toBeCloseTo(15, 9)
    const script = compile(s, ctx)
    const slot = captions(script).find((c) => c.text === CAPTION_VOLUME_NOT_MEASURED)!
    expect(slot.t1 - slot.t0).toBeCloseTo(15, 6)
    expect(kinds(script)).not.toContain('urine')
    const active = hud(script, M.urineActiveTime)
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({ value: '15', kind: 'measured' })
    expect(hud(script, M.urineVolume)[0]).toMatchObject({ value: 'not measured' })
    expect(validateScript(script)).toEqual([])
  })

  it('without an active time the slot stays the fixed 3 s; a corrupt one is bounded to 120 s', () => {
    const none = compile(makeSession({ voids: [makeVoid({ volumeMl: null, activeS: null })] }), makeContext())
    const a = captions(none).find((c) => c.text === CAPTION_VOLUME_NOT_MEASURED)!
    expect(a.t1 - a.t0).toBeCloseTo(3, 9)
    expect(hud(none, M.urineActiveTime)).toEqual([])
    const huge = compile(makeSession({ durationS: 4000, voids: [makeVoid({ volumeMl: null, activeS: 3600 })] }), makeContext())
    const b = captions(huge).find((c) => c.text === CAPTION_VOLUME_NOT_MEASURED)!
    expect(b.t1 - b.t0).toBeCloseTo(120, 9)
  })
})

describe('H6: records the device did not produce say so', () => {
  it('sessionSource compares in upper case and never echoes an unknown type', () => {
    expect(sessionSource('THRONE_DEVICE')).toBe('device')
    expect(sessionSource('throne_device')).toBe('device')
    expect(sessionSource('APP_IMAGE')).toBe('photo')
    expect(sessionSource('app_image')).toBe('photo')
    expect(sessionSource('MANUAL')).toBe('manual')
    expect(sessionSource('SOMETHING_NEW')).toBe('unrecognised')
    expect(sessionSource(undefined)).toBe('unrecognised')
  })

  it('a photo entry keeps its stool event and is labelled as a photo, seated with the posture assumed', () => {
    const s = byId('photo')
    const script = compile(s, ctx)
    expect(kinds(script)).toContain('stool')
    const source = hud(script, HUD_LOCAL.sessionSource)
    expect(source).toHaveLength(1)
    expect(source[0]).toMatchObject({ label: 'Record source', kind: 'modeled', value: SESSION_SOURCE_TEXT.photo })
    expect(source[0]!.value).toMatch(/posture assumed/)
    const caption = captions(script).find((c) => c.text === SOURCE_CAPTION.photo)!
    expect(caption.text).toMatch(/photo/)
    const firstStool = script.events.find((e) => e.kind === 'stool')!
    expect(caption.t0).toBe(firstStool.kind === 'stool' ? firstStool.t0 : -1)
    expect(script.posture).toBe('seated')
    expect(validateScript(script)).toEqual([])
  })

  it('a hand-built APP_IMAGE session of length 0 gets the same label', () => {
    const script = compile(
      makeSession({ type: 'APP_IMAGE', durationS: 0, stool: makeStool({ bristol: 5, timeToFirstS: null, activeEvacuationS: null }) }),
      makeContext(),
    )
    expect(hud(script, HUD_LOCAL.sessionSource)).toHaveLength(1)
    expect(captions(script).some((c) => /photo/.test(c.text))).toBe(true)
  })

  it('a manual entry is labelled as one', () => {
    const script = compile(makeSession({ type: 'MANUAL', durationS: 0, voids: [makeVoid({ qAvgMlS: null, qMaxMlS: null, flowAvailable: false })] }), makeContext())
    expect(hud(script, HUD_LOCAL.sessionSource)[0]!.value).toBe(SESSION_SOURCE_TEXT.manual)
    expect(captions(script).map((c) => c.text)).toContain(SOURCE_CAPTION.manual)
  })

  it('an unrecognised type says "unrecognised" and the raw string appears nowhere in the script', () => {
    const script = scriptOf('unknown')
    expect(hud(script, HUD_LOCAL.sessionSource)[0]!.value).toBe(SESSION_SOURCE_TEXT.unrecognised)
    expect(captions(script).map((c) => c.text)).toContain(SOURCE_CAPTION.unrecognised)
    expect(JSON.stringify(script)).not.toContain('SOMETHING_NEW')
    expect(validateScript(script)).toEqual([])
    // a free-text type is never echoed either
    const free = compile(makeSession({ type: 'free text with a name in it', voids: [makeVoid()] }), makeContext())
    expect(JSON.stringify(free)).not.toContain('free text')
    // an unrecognised record with a flowing void is still drawn seated: its posture is assumed
    expect(free.posture).toBe('seated')
  })

  it('device sessions carry no source item and no source caption', () => {
    for (const script of FIXTURE_SCRIPTS) {
      expect(hud(script, HUD_LOCAL.sessionSource), script.sessionId).toEqual([])
      expect(captions(script).map((c) => c.text).filter((t) => Object.values(SOURCE_CAPTION).includes(t)), script.sessionId).toEqual([])
    }
    expect(hud(scriptOf('pee'), HUD_LOCAL.sessionSource)).toEqual([])
  })
})
