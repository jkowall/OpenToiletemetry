import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../contracts/derived.ts'
import { validateScript } from '../../script/index.ts'
import { formatDuration } from '../../script/format.ts'
import { compileForDataset, compilePlayground } from './compile.ts'
import { describeEvents, isReplayable, looseStoolLengthReason } from './describe.ts'
import { isStoolSession } from '../lib/shape.ts'

const ds = JSON.parse(
  readFileSync(new URL('../../../fixtures/demo/derived.json', import.meta.url), 'utf8'),
) as DerivedDataset

describe('compileForDataset on the demo dataset', () => {
  it('compiles every demo session to a valid demo script', () => {
    let replayable = 0
    for (const session of ds.sessions) {
      const out = compileForDataset(session, ds)
      expect(out.ok, session.id).toBe(true)
      if (!out.ok) continue
      expect(out.script.demo).toBe(true)
      expect(validateScript(out.script)).toEqual([])
      expect(describeEvents(out.script)).toHaveLength(out.script.events.length)
      if (isReplayable(out.script)) replayable++
    }
    // a session has something to draw when it has stool or a void (a void without a usable
    // volume is drawn as a modeled stream); a device visit with neither activity (F5, about
    // 13% of the demo) and an entry without either do not
    const drawable = ds.sessions.filter((s) => isStoolSession(s) || s.voids.length > 0).length
    expect(replayable).toBe(drawable)
    expect(replayable).toBeGreaterThan(ds.sessions.length * 0.8)
    expect(replayable).toBeLessThan(ds.sessions.length)
  })

  it('reports a compile failure instead of throwing', () => {
    const out = compileForDataset(null as never, ds)
    expect(out.ok).toBe(false)
  })
})

describe('loose stool has no modeled length (Bristol 6 to 7)', () => {
  const REASON = 'not modeled for loose stool (Bristol 6 to 7)'
  const loose = ds.sessions.filter((s) => s.metrics['stool.length']?.reason === REASON)

  it('the demo dataset carries the reason instead of a number', () => {
    expect(loose.length).toBeGreaterThan(0)
    for (const s of loose) expect(s.metrics['stool.length']?.v).toBeNull()
  })

  it('the replay HUD and the event list show the reason, never a computed length', () => {
    for (const session of loose) {
      const out = compileForDataset(session, ds)
      if (!out.ok) throw new Error(out.error)
      const hud = out.script.hud.filter((h) => h.id === 'stool.length')
      for (const h of hud) expect(h).toMatchObject({ value: REASON, unit: '' })
      const facts = describeEvents(out.script, session).flatMap((item) => item.facts).filter((f) => f.label.startsWith('Length'))
      for (const f of facts) expect(f.value).toBe(REASON)
    }
  })

  it('publishes no extrusion speed for loose stool, in the dataset or the replay HUD', () => {
    for (const session of loose) {
      expect(session.metrics['stool.extrusion_speed']).toMatchObject({ v: null, reason: REASON })
      const out = compileForDataset(session, ds)
      if (!out.ok) throw new Error(out.error)
      const hud = out.script.hud.filter((h) => h.id === 'stool.extrusion_speed')
      expect(hud.length).toBeGreaterThan(0)
      for (const h of hud) expect(h).toMatchObject({ value: REASON, unit: '' })
      expect(out.script.hud.some((h) => h.id === 'hud.stool.replay_speed')).toBe(false)
    }
  })

  it('a what-if loose stool (no dataset metrics) shows the reason for length and speed', () => {
    const out = compilePlayground({ bristol: 7 }, ds.registry)
    if (!out.ok) throw new Error(out.error)
    for (const id of ['stool.length', 'stool.extrusion_speed']) {
      const hud = out.script.hud.filter((h) => h.id === id)
      expect(hud.length).toBeGreaterThan(0)
      for (const h of hud) expect(h).toMatchObject({ value: REASON, unit: '' })
    }
  })

  it('keeps a published length and leaves Bristol 1 to 5 alone', () => {
    expect(looseStoolLengthReason({ metrics: { 'stool.length': { v: 18.9, lo: 12.6, hi: 28.3 }, 'stool.bristol': { v: 7 } } })).toBeNull()
    expect(looseStoolLengthReason({ metrics: { 'stool.length': { v: null, reason: 'poo.volume not present' }, 'stool.bristol': { v: 4 } } })).toBeNull()
    expect(looseStoolLengthReason({ metrics: {}, stool: { bristol: 6 } })).toBe(REASON)
  })
})

describe('release gate fixes on the demo dataset', () => {
  const byId = (prefix: string) => ds.sessions.find((s) => s.id.startsWith(prefix))!

  it('the wrap-up caption states the measured wrap-up, never the drawn remainder (honesty F3)', () => {
    const session = byId('SE-8c82f499')
    expect(session.stool?.wrapUpS).toBe(77)
    const out = compileForDataset(session, ds)
    if (!out.ok) throw new Error(out.error)
    const captions = out.script.events.flatMap((e) => (e.kind === 'caption' && e.text.startsWith('Wrap-up') ? [e.text] : []))
    expect(captions).toHaveLength(1)
    expect(captions[0]).toContain(formatDuration(77))
    for (const s of ds.sessions) {
      if (!s.stool) continue
      const o = compileForDataset(s, ds)
      if (!o.ok) continue
      for (const e of o.script.events) {
        if (e.kind !== 'caption' || !e.text.startsWith('Wrap-up')) continue
        const w = s.stool.wrapUpS
        if (typeof w === 'number' && w > 0) expect(e.text, s.id).toContain(formatDuration(w))
        else expect(e.text, s.id).not.toMatch(/\d/)
      }
    }
  })

  it('a session whose dataset gives a reason instead of a size shows the reason, not an assumed length or volume (honesty F3)', () => {
    const session = byId('SE-fed15f26')
    expect(session.metrics['stool.length']).toMatchObject({ v: null, reason: 'poo.volume not present' })
    const out = compileForDataset(session, ds)
    if (!out.ok) throw new Error(out.error)
    const facts = describeEvents(out.script, session).filter((i) => i.kind === 'stool').flatMap((i) => i.facts)
    expect(facts.length).toBeGreaterThan(0)
    expect(facts.find((f) => f.label.startsWith('Length'))).toMatchObject({ value: 'poo.volume not present', unavailable: true })
    expect(facts.find((f) => f.label.startsWith('Stool volume'))).toMatchObject({ value: 'poo.volume not present', unavailable: true })
    const diameter = facts.find((f) => f.label.startsWith('Diameter'))
    if (diameter) expect(diameter.value).not.toMatch(/\d/)
  })

  it('no modeled number in the replay event list is shown bare, and no flow id carries a number the dataset lacks (release C7, honesty F1)', () => {
    // a band or the explicit 'no band available: reason'; a note in parentheses is not a band
    const bandOrReason = /\d\s+to\s+-?\d|no band available/
    let checked = 0
    for (const session of ds.sessions) {
      const out = compileForDataset(session, ds)
      if (!out.ok) continue
      for (const item of describeEvents(out.script, session)) {
        for (const f of item.facts) {
          // 'Average flow' names only the device's value: a drawing rate has its own label (honesty F1)
          // (the one exception names itself drawn: the measured flow redrawn faster in a capped void)
          if (f.label.startsWith('Average flow') && !f.label.startsWith('Average flow drawn (capped') && /\d/.test(f.value)) expect(f.kind, `${session.id} ${f.label}`).toBe('measured')
          // a dataset reason in place of a number is a missing value, never badged (honesty F9)
          if (/\bnot (present|reported)\b/i.test(f.value) && !/\d|drawn|assumed/i.test(f.value)) expect(f.unavailable, `${session.id} ${f.label}`).toBe(true)
          if (f.kind !== 'modeled' || f.unavailable || /^#[\da-f]{6}$/i.test(f.value) || !/\d/.test(f.value)) continue
          checked++
          expect(f.value, `${session.id} ${f.label}`).toMatch(bandOrReason)
        }
        if (item.kind !== 'urine') continue
        const ev = out.script.events[item.index]
        if (ev?.kind !== 'urine') continue
        const v = session.voids.find((x) => x.index === ev.voidIndex)
        for (const id of ['urine.flow.avg', 'urine.flow.time']) {
          if (typeof v?.metrics[id]?.v === 'number') continue
          for (const f of item.facts.filter((x) => x.id === id)) expect(f.unavailable, `${session.id} ${id}`).toBe(true)
          if (id === 'urine.flow.time') {
            expect(item.facts.some((f) => /^Flow time/.test(f.label) && !f.unavailable && f.kind !== 'modeled' && !/volume \/ average flow/.test(f.label)), session.id).toBe(false)
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100)
  })

  it('missing values carry no badge kind of their own: they are flagged unavailable (honesty F9)', () => {
    for (const session of ds.sessions.slice(0, 200)) {
      const out = compileForDataset(session, ds)
      if (!out.ok) continue
      for (const f of describeEvents(out.script, session).flatMap((i) => i.facts)) {
        if (/^\s*(not measured|unavailable|not available)\b/i.test(f.value)) expect(f.unavailable, `${session.id} ${f.label}`).toBe(true)
      }
    }
  })
})

describe('real clock placements in the replay event list (honesty F3)', () => {
  it('paper and flush are modeled placements; the first evacuation sits at the measured time to first', () => {
    const session = ds.sessions.find((s) => s.id.startsWith('SE-8c82f499'))!
    const out = compileForDataset(session, ds)
    if (!out.ok) throw new Error(out.error)
    const items = describeEvents(out.script, session)
    for (const i of items.filter((x) => x.kind === 'paper' || x.kind === 'flush')) expect(i.realModeled, i.title).toBe(true)
    const stool = items.find((x) => x.kind === 'stool')!
    expect(stool.realT0).toBeCloseTo(114, 0)
    expect(stool.realModeled).toBeUndefined()
  })
})
