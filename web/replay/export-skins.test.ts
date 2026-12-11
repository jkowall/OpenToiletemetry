import { expect, it, vi } from 'vitest'
import { M } from '../../src/contracts/metric-ids.ts'
import { LOOSE_STOOL_REASON } from '../../src/script/index.ts'
import type { Skin } from '../../src/contracts/sim.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver } from '../../src/sim/index.ts'
import { skin as cutaway } from '../../src/skins/cutaway/index.ts'
import { createRecordingContext } from '../../src/skins/clay/recording-context.ts'
import { createLabels } from '../stage/labels.ts'
import { fallbackExportSkin, shareCardSkin } from './export-skins.ts'

const view = { width: 1200, height: 630, dpr: 1 }
const script = { ...FIXTURE_SCRIPTS[0]!, demo: true, inputSource: 'made-up' as const, hud: [
  { id: 'session.duration', label: 'Session duration', value: '336', unit: 's', kind: 'derived' as const },
  { id: 'urine.volume', label: 'Volume', value: '200', unit: 'mL', kind: 'measured' as const },
  { id: 'urine.peak', label: 'Peak flow', value: 'not measured', unit: '', kind: 'measured' as const },
] }
const solver = createKinematicSolver()
solver.reset(script)

it('fits a sparse PNG readout rail to the content within 22% of the frame', () => {
  const rec = createRecordingContext(), labels = createLabels()
  const panel = (hud: typeof script.hud) => {
    labels.prepare(rec.ctx, 1600, 1000, { ...script, hud }, 0, true)
    return 1600 - labels.width
  }
  expect(panel([])).toBe(0)
  const short = panel([script.hud[1]!])
  const long = panel([{ ...script.hud[1]!, label: 'A longer session readout with several words' }])
  expect(short).toBeGreaterThan(0)
  expect(short).toBeLessThan(long)
  expect(long).toBeLessThanOrEqual(352)
})

it('renders a full-width card scene once, with its own honest headline rail and complete footer', () => {
  const draw = vi.fn<Skin['draw']>()
  const card = shareCardSkin({ id: 'stage', name: 'Fixture', draw })
  const rec = createRecordingContext()
  card.draw(rec.ctx, view, solver.snapshot(), solver.geometry, script, { hud: true, burnLabels: true })
  expect(draw).toHaveBeenCalledTimes(1)
  const call = draw.mock.calls[0]!
  expect(call[1].width).toBe(1200)
  expect(call[1].height).toBeGreaterThan(400)
  expect(call[5]).toEqual({ hud: false, burnLabels: false })
  const words = rec.texts()
  expect(words.join(' ')).toContain('Session duration 336 s derived')
  expect(words.join(' ')).toContain('Volume 200 mL Made-up input')
  expect(words.join(' ')).toContain(script.disclaimer)
  expect(words.filter(text => text === 'DEMO')).toHaveLength(1)
  expect(words.join(' ')).not.toContain(script.sessionId)
  expect(words).not.toContain('Peak flow')
  expect(rec.depth()).toBe(0)
})

it('uses the web readouts and a single DEMO plate on the 2D fallback export', () => {
  const draw = vi.fn<Skin['draw']>()
  const rec = createRecordingContext()
  fallbackExportSkin({ id: '2d', name: 'Cutaway', draw }).draw(rec.ctx, view, solver.snapshot(), solver.geometry,
    script, { hud: true, burnLabels: true })
  expect(draw.mock.calls[0]![5]).toMatchObject({ hud: false, burnLabels: false })
  const words = rec.texts()
  expect(words).toContain('not measured')
  expect(words.filter(text => text === 'D  derived')).toHaveLength(1)
  expect(words).not.toContain('M  measured')
  expect(words).toContain('I  Made-up input')
  expect(words.join(' ')).toContain(script.disclaimer)
})

it('separates each burned HUD value from the provenance of the next row', () => {
  const rec = createRecordingContext()
  const labels = createLabels()
  labels.prepare(rec.ctx, view.width, view.height, script, 0, true)
  labels.paint(rec.ctx, view.width, view.height, true)
  const yOf = (text: string) => Number(rec.calls.find(c => c.op === 'fillText' && c.args[0] === text)?.args[2])
  const separators = rec.calls.filter(c => c.op === 'fillRect' && Number(c.args[0]) > labels.width && c.args[3] === 1)
  expect(separators).toHaveLength(2)
  expect(separators[0]!.args[1]).toBeGreaterThan(yOf('200 mL'))
  expect(separators[0]!.args[1]).toBeLessThan(yOf('D  derived'))
})

it('burns one provenance badge for a legacy caption on a fallback frame and leaves captioning to the card compositor', () => {
  const legacy = { ...FIXTURE_SCRIPTS[0]!, events: [{ kind: 'caption' as const, t0: 0, t1: 4, text: 'Active time 4 s [M] (measured)' }] }
  const fallback = fallbackExportSkin(cutaway)
  const frame = createRecordingContext()
  fallback.draw(frame.ctx, view, solver.snapshot(), solver.geometry, legacy, { hud: false, burnLabels: true })
  expect(frame.texts().filter(s => s === 'Active time 4 s')).toHaveLength(1)
  expect(frame.texts().filter(s => s === 'M  measured')).toHaveLength(1)
  expect(frame.texts().join(' ')).not.toContain('[M]')
  const card = createRecordingContext()
  shareCardSkin(fallback).draw(card.ctx, view, solver.snapshot(), solver.geometry, legacy, { hud: true, burnLabels: true })
  expect(card.texts().join(' ')).not.toMatch(/Active time 4 s|\[M\]/)
  expect(card.texts().join(' ')).toContain(legacy.disclaimer)
})

it('aligns the boundary of every burned panel to an exact backing-store pixel', () => {
  const rec = createRecordingContext()
  const labels = createLabels()
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    labels.prepare(rec.ctx, 960, 540, script, 0, true, dpr)
    expect(Number.isInteger(labels.width * dpr)).toBe(true)
    expect(Number.isInteger(labels.height * dpr)).toBe(true)
  }
})

it('keeps identifying registry labels, values, units and captions off both export formats', () => {
  const fake = { ...script, sessionId: 'private-fixture-93', hud: [
    { ...script.hud[0]!, label: 'Duration private-fixture-93' },
    { ...script.hud[1]!, value: '2026-02-03T01:02:03Z' },
    { ...script.hud[0]!, unit: 'February 3, 2026' },
  ], events: [{ kind: 'caption' as const, t0: 0, t1: 5, text: 'Seen on 3/2/2026' }, ...script.events] }
  for (const wrap of [shareCardSkin, fallbackExportSkin]) {
    const draw = vi.fn<Skin['draw']>()
    const rec = createRecordingContext()
    wrap({ id: 'scene', name: 'Scene', draw }).draw(rec.ctx, view, solver.snapshot(), solver.geometry, fake,
      { hud: true, burnLabels: true })
    const exported = draw.mock.calls[0]![4]
    expect(exported.events).toHaveLength(fake.events.length)
    expect(exported.events[0]).toMatchObject({ kind: 'caption', text: '' })
    expect(exported.hud).toHaveLength(0)
    expect(rec.texts().join(' ')).toContain(script.disclaimer)
    expect(rec.texts().join(' ')).not.toMatch(/private-fixture|2026|February/)
  }
  const rec = createRecordingContext()
  const labels = createLabels()
  labels.prepare(rec.ctx, 960, 540, fake, 1, true)
  labels.paint(rec.ctx, 960, 540, true)
  expect(rec.texts().join(' ')).not.toMatch(/private-fixture|2026|February/)
  expect(fake.hud).toHaveLength(3)
})

it('preserves stock legal wording and rejects a custom disclaimer that identifies the session', async () => {
  const { exportScript } = await import('../lib/export-script.ts')
  const { DISCLAIMER } = await import('../../src/script/index.ts')
  const ordinary = { ...script, sessionId: 'a', disclaimer: DISCLAIMER }
  expect(exportScript(ordinary).hud).toHaveLength(script.hud.length)
  expect(() => exportScript({ ...script, disclaimer: 'Reconstruction for ' + script.sessionId })).toThrow('disclaimer')
})

it('keeps the active Bristol type and duration first in a crowded GIF readout', () => {
  const hud = Array.from({ length: 20 }, (_, i) => ({
    id: 'fact' + i, label: 'Other fact ' + i, kind: 'derived' as const, value: '20', unit: 's', t0: 1, t1: 3,
  }))
  const rec = createRecordingContext(), labels = createLabels()
  labels.prepare(rec.ctx, 640, 400, { ...script, hud: [...hud, script.hud[0]!, {
    id: 'stool.bristol', label: 'Bristol type', kind: 'measured', value: '7', unit: '', t0: 1, t1: 3,
  }] }, 2, true)
  labels.paint(rec.ctx, 640, 400, true)
  const words = rec.texts()
  expect(words.join(' ')).toMatch(/Bristol type 7 I  Made-up input Session duration 336 s D  derived/)
  expect(words.join(' ')).toMatch(/\+\d+ additional readouts/)
})

it('lays out a published reason below its label with a nonbreaking Bristol interval', () => {
  const rec = createRecordingContext(), labels = createLabels()
  const hud = [{ id: 'stool.length', label: 'Length', kind: 'modeled' as const, value: LOOSE_STOOL_REASON, unit: '' }]
  labels.prepare(rec.ctx, 640, 400, { ...script, hud }, 0, true)
  labels.paint(rec.ctx, 640, 400, false)
  const rows = rec.calls.filter(c => c.op === 'fillText')
  const label = rows.findIndex(c => c.args[0] === 'Length')
  const lines = rows.slice(label + 1).filter(c => c.args[1] === rows[label]!.args[1])
  expect(lines.map(c => c.args[0]).join(' ').replaceAll('\u00a0', ' ')).toBe(LOOSE_STOOL_REASON)
  expect(lines.some(c => String(c.args[0]).includes('6\u00a0to\u00a07'))).toBe(true)
  expect(lines.every(c => Number(c.args[2]) > Number(rows[label]!.args[2]))).toBe(true)
})

it.each([[640, 400], [1280, 800], [1600, 1000]])('keeps the shared loose-stool reason on one line at %i by %i', (w, h) => {
  const rec = createRecordingContext(), labels = createLabels()
  const dimensions = [M.stoolLength, M.stoolExtrusionSpeed].map(id => ({
    id, label: id, value: LOOSE_STOOL_REASON, kind: 'modeled' as const, unit: '', t0: 1, t1: 3,
  }))
  const other = Array.from({ length: 60 }, (_, i) => ({ ...script.hud[0]!, label: 'Other readout ' + i }))
  labels.prepare(rec.ctx, w, h, { ...script, hud: [...other, ...dimensions, script.hud[1]!] }, 2, true)
  labels.paint(rec.ctx, w, h, true)
  const words = rec.texts()
  const reason = 'Length and extrusion speed: not modeled for Bristol 6 to 7'
  expect(words.filter(s => s === reason)).toHaveLength(1)
  expect(words.join(' ')).toMatch(/\+\d+ additional readouts/)
  const draws = rec.calls.filter(c => c.op === 'fillText')
  const value = draws.findIndex(c => c.args[0] === '200 mL')
  expect(value).toBeGreaterThan(0)
  const badge = draws[value + 1]!
  expect(badge.args[0]).toBe('I  Made-up input')
  expect(Number(badge.args[1])).toBeGreaterThan(Number(draws[value]!.args[1]))
  expect(Math.abs(Number(badge.args[2]) - Number(draws[value]!.args[2]))).toBeLessThan(2)
})
