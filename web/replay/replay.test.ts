import { describe, expect, it, vi } from 'vitest'
import { FIXTURE_SCRIPTS } from '../../src/sim/index.ts'
import { describeEvents, type ReplayItem } from '#source/ui-core/replay/describe.ts'
import type { CameraPose, Stage3D } from '../../src/contracts/stage3d.ts'
import { playbackClock } from '../lib/replay-player.ts'
import { bindCamera, blendPose } from './camera-controls.ts'
import { intervalNote, safeKind } from '../lib/hud.ts'
import { currentEvent, eventTitle, heldClock, hudWindows, spokenTitle, traceRows, traceTargets } from './readouts.ts'

describe('replay host', () => {
  it('keeps the engine clock continuous through speed changes', () => {
    let wall = 9000
    const clock = playbackClock(() => wall)
    wall += 100
    clock.setRate(2)
    expect(clock.read()).toBe(100)
    wall += 100
    expect(clock.read()).toBe(300)
    clock.setRate(0.5)
    wall += 100
    expect(clock.read()).toBe(350)
    clock.setRate(NaN)
    wall += 100
    expect(clock.read()).toBe(400)
  })

  it('takes the short orbit between equivalent sides of the azimuth seam', () => {
    const a: CameraPose = { target: { x: 0, y: 0, z: 0 }, elevation: 0.1, azimuth: 3.1, distance: 60, fovDeg: 35 }
    const b = { ...a, azimuth: -3.1, distance: 80 }
    const mid = blendPose(a, b, 0.5)
    expect(mid.azimuth).toBeCloseTo(Math.PI)
    expect(mid.distance).toBe(70)
    expect(a.distance).toBe(60)
  })

  it('keeps Top in plan view during keyboard zoom and pans along the screen axes', () => {
    const canvas = Object.assign(new EventTarget(), { clientHeight: 400 })
    const pose = { target: { x: 0, y: 3, z: 0 }, elevation: Math.PI / 2, azimuth: 0, distance: 60, fovDeg: 34 }
    const stage: Pick<Stage3D, 'getCamera' | 'setCamera'> = {
      getCamera: () => structuredClone(pose),
      setCamera: p => { if (typeof p !== 'string') Object.assign(pose, p) },
    }
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const controls = bindCamera(canvas as HTMLCanvasElement, stage, () => {}, () => {})
    try {
      canvas.dispatchEvent(Object.assign(new Event('keydown'), { key: '+' }))
      expect(pose.elevation).toBe(Math.PI / 2)
      expect(pose.distance).toBe(54)
      canvas.dispatchEvent(Object.assign(new Event('keydown'), { key: 's', shiftKey: true }))
      expect(pose.target.z).toBeGreaterThan(0)
      expect(pose.target.y).toBeCloseTo(3)
    } finally { controls.destroy(); vi.unstubAllGlobals() }
  })

  it('orbits the bowl, zooms relative to the fitted view, and restores the last preset', () => {
    const canvas = new EventTarget() as HTMLCanvasElement
    const fitted = { target: { x: 7, y: -12, z: 0 }, elevation: -.018, azimuth: -.1, distance: 116, fovDeg: 31 }
    const pivot = { x: 1, y: 3, z: -4 }
    let pose = structuredClone(fitted)
    const stage = {
      getCamera: () => structuredClone(pose),
      getOrbitTarget: () => pivot,
      setCamera: (view: CameraPose | string) => { pose = structuredClone(typeof view === 'string' ? fitted : view) },
    }
    const reset = vi.fn()
    canvas.addEventListener('camerapresetreset', event => reset((event as CustomEvent).detail))
    vi.stubGlobal('document', { activeElement: canvas })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const controls = bindCamera(canvas, stage, vi.fn(), vi.fn())
    const key = (key: string) => canvas.dispatchEvent(Object.assign(new Event('keydown'), { key }))
    const wheel = (deltaY: number) => canvas.dispatchEvent(Object.assign(new Event('wheel'), { deltaY }))
    try {
      controls.preset('trap', true)
      key('a')
      expect(pose.target).toEqual(pivot)
      for (let i = 0; i < 10; i++) wheel(-200)
      expect(pose.distance).toBeCloseTo(fitted.distance * .5)
      for (let i = 0; i < 10; i++) wheel(200)
      expect(pose.distance).toBeCloseTo(fitted.distance * 1.8)
      key('r')
      expect(pose).toEqual(fitted)
      expect(controls.current).toBe('trap')
      key('-')
      canvas.dispatchEvent(new Event('dblclick'))
      expect(pose).toEqual(fitted)
      expect(reset.mock.calls).toEqual([['trap'], ['trap']])
    } finally { controls.destroy(); vi.unstubAllGlobals() }
  })

  it('dollies inward along the fitted Hero ray even when the stage supplies an orbit refit', () => {
    const canvas = new EventTarget() as HTMLCanvasElement
    let pose = { target: { x: 2, y: 4, z: -3 }, elevation: .88, azimuth: -.39, distance: 108, fovDeg: 22 }
    const initial = structuredClone(pose)
    const stage = {
      getCamera: () => structuredClone(pose),
      getOrbitTarget: () => ({ x: 12, y: 22, z: 0 }),
      setOrbitCamera: vi.fn((view: CameraPose) => { pose = structuredClone(view) }),
      setCamera: (view: CameraPose | string) => { if (typeof view !== 'string') pose = structuredClone(view) },
    }
    vi.stubGlobal('document', { activeElement: canvas })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const controls = bindCamera(canvas, stage, vi.fn(), vi.fn())
    try {
      for (let i = 0; i < 15; i++) canvas.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -200 }))
      expect(pose.distance).toBeCloseTo(initial.distance / 2, 10)
      expect({ ...pose, distance: initial.distance }).toEqual(initial)
      expect(stage.setOrbitCamera).toHaveBeenLastCalledWith(pose, undefined)
    } finally { controls.destroy(); vi.unstubAllGlobals() }
  })

  it('finishes the selected preset when a camera tween is interrupted by reduced motion', () => {
    const canvas = new EventTarget() as HTMLCanvasElement
    const pose = { target: { x: 0, y: 0, z: 0 }, elevation: .5, azimuth: 0, distance: 60, fovDeg: 34 }
    const stage = { getCamera: () => pose, setCamera: vi.fn() }, redraw = vi.fn()
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const controls = bindCamera(canvas, stage, redraw, () => {})
    try {
      controls.preset('top', false)
      controls.stop()
      expect(stage.setCamera).toHaveBeenLastCalledWith('top')
      expect(controls.current).toBe('top')
      expect(redraw).toHaveBeenCalledTimes(2)
    } finally { controls.destroy(); vi.unstubAllGlobals() }
  })

  it('keeps unknown provenance cautious and missing observations unmeasured', () => {
    expect(safeKind('future', '4')).toBe('modeled')
    for (const kind of ['measured', 'derived', 'modeled']) {
      expect(safeKind(kind, 'not measured (unknown)')).toBe('unavailable')
      expect(safeKind(kind, 'not applicable to loose stool')).toBe('unavailable')
    }
    expect(safeKind('modeled', '12 mL/s (not measured)')).toBe('modeled')
    expect(intervalNote({ kind:'modeled', value:'12 cm/s' })).toContain('without a range')
    expect(intervalNote({ kind:'modeled', value:'1.2 to 3.9 cm/s' })).toBe('')
    expect(intervalNote({ kind:'modeled', value:'#aa22cc' })).toBe('')
  })

  it('retains every event including instantaneous paper markers', () => {
    for (const script of Object.values(FIXTURE_SCRIPTS)) {
      const items = describeEvents(script)
      const rows = traceRows(items, script)
      const segments = rows.flatMap(row => row.segments)
      expect(segments).toHaveLength(items.length)
      expect(segments.every(s => s.left >= 0 && s.width >= 0 && s.left + s.width <= 100 + 1e-7)).toBe(true)
      expect(segments.filter(s => s.item.kind === 'paper').every(s => s.width === 0)).toBe(true)
    }
  })

  it('gives nearby markers a shared target without changing event times or losing a jump', () => {
    const positions = [0, 4, 28, 65, 99]
    const segments = positions.map((left,index) => ({
      left, width: index === 0 ? 65 : 0,
      item: {index, kind:'paper', t0:left/10, t1:left/10, realT0:0, title:'Paper', facts:[]} satisfies ReplayItem,
    }))
    for (const width of [24,71,100,257,1100]) {
      const targets = traceTargets(segments,width)
      expect(targets.flatMap(target => target.items.map(item => item.t0))).toEqual(positions.map(p => p/10))
      targets.forEach((target,i) => {
        expect(target.start).toBeGreaterThanOrEqual(i ? targets[i - 1]!.end : 0)
        expect(target.end - target.start).toBeGreaterThanOrEqual(24 - 1e-9)
        expect(target.end).toBeLessThanOrEqual(width)
      })
    }
    expect(traceTargets(segments,100)[0]!.items).toHaveLength(3)
  })

  it('names caption rows and announces the physical event within an overlapping phase', () => {
    const phase: ReplayItem = {index:0, t0:0, t1:9, realT0:0, kind:'caption', title:'Caption', facts:[],
      note:'Passing stool 20.5 s, time compressed [M] (measured)'}
    const release: ReplayItem = {...phase,index:1,kind:'stool',title:'Stool 1',t0:3,t1:5}
    const flush: ReplayItem = {...phase,index:2,kind:'flush',title:'Flush',t0:9,t1:9}
    const events = [phase,release,flush]
    expect(eventTitle(phase)).toBe('Passing stool 20.5 s')
    expect(spokenTitle(phase)).toBe('Passing stool 20.5 s (measured)')
    expect(currentEvent(events,1,3)).toBe(phase)
    expect(currentEvent(events,3,3)).toBe(release)
    expect(currentEvent(events,5,3)).toBe(phase)
    expect(currentEvent(events,11,3)).toBe(flush)
    expect(currentEvent(events,12,3)).toBeUndefined()
  })
})

describe('descriptions of capped events', () => {
  it('preserves the measured flow when a long void uses a faster drawing', async () => {
    const { FIXTURE_SESSIONS, FIXTURE_CONTEXT, compile } = await import('../../src/script/index.ts')
    const { eventDescriptions } = await import('../lib/replay-description.ts')
    const session = structuredClone(FIXTURE_SESSIONS[0]!)
    const v = session.voids[0]!
    v.volumeMl = 2000
    v.qAvgMlS = 4
    v.qMaxMlS = 8
    v.metrics = {}
    const script = compile(session, FIXTURE_CONTEXT)
    const facts = eventDescriptions(script, session).find(item => item.kind === 'urine')!.facts
    expect(script.hud.some(h => h.id === 'hud.urine.replay_length')).toBe(true)
    expect(facts.find(f => f.label === 'Average flow')).toMatchObject({ value:'4 mL/s', kind:'measured' })
    expect(facts.find(f => f.label.startsWith('Average flow drawn (capped'))?.kind).toBe('modeled')
    expect(facts.find(f => f.label === 'Exit area')?.value).toContain(' to ')
  })

  it('takes actual paper count from the recorded readout when fewer wads are drawn', async () => {
    const { FIXTURE_SESSIONS, FIXTURE_CONTEXT, compile } = await import('../../src/script/index.ts')
    const { eventDescriptions } = await import('../lib/replay-description.ts')
    const session = structuredClone(FIXTURE_SESSIONS.find(s => s.stool)!)
    session.stool!.tpWads = 300
    session.metrics = {}
    const script = compile(session, FIXTURE_CONTEXT)
    const list = eventDescriptions(script, session)
    expect(list.filter(i => i.kind === 'paper').length).toBeLessThan(300)
    expect(list.find(i => i.kind === 'paper')!.facts.find(f => f.label === 'Paper uses')).toMatchObject({ value:'300', kind:'measured' })
  })
})

it('keeps a HUD window inclusive through its last tick without rebuilding rows between ticks', () => {
  const at = hudWindows([{id:'x',label:'Test',kind:'modeled',value:'1',unit:'s',t0:1,t1:2}])
  expect(at(0.5)).toHaveLength(0)
  expect(at(1)).toBe(at(2))
  expect(at(2)).toHaveLength(1)
  expect(at(2 + 1/120)).toHaveLength(0)
})

it('flags held session time and never assigns a value to a missing clock', () => {
  const script = { ...Object.values(FIXTURE_SCRIPTS)[0]!, realDurationS:2,
    timeline:[{simT:0,realT:0},{simT:1,realT:0},{simT:3,realT:2},{simT:4,realT:2}], hud:[] }
  expect(heldClock(script,.2)).toBe('held at start')
  expect(heldClock(script,2)).toBe('')
  expect(heldClock(script,3.5)).toBe('held at end')
  expect(heldClock({ ...script, hud:[{id:'hud.session.clock', label:'Clock',value:'not measured',unit:'',kind:'derived'}]},3.5)).toBe('')
})

it('keeps a missing measured average separate from the derived rate used to draw the stream', async () => {
  const { DRAWN_FLOW_ACTIVE_TIME_LABEL } = await import('#source/ui-core/replay/describe.ts')
  const { FIXTURE_SESSIONS, FIXTURE_CONTEXT, compile } = await import('../../src/script/index.ts')
  const { M } = await import('../../src/contracts/metric-ids.ts')
  const { eventDescriptions } = await import('../lib/replay-description.ts')
  const { replayHud } = await import('../lib/hud.ts')
  const session = structuredClone(FIXTURE_SESSIONS[0]!)
  const v = session.voids[0]!
  Object.assign(v, { volumeMl: 240, activeS: 20, flowAvailable: false, qAvgMlS: null, qMaxMlS: null, metrics: {} })
  const script = compile(session, FIXTURE_CONTEXT)
  const facts = eventDescriptions(script, session).find(item => item.kind === 'urine')!.facts
  const hud = replayHud(script)
  const avg = hud.filter(f => f.id === M.urineFlowAvg)
  expect(avg).toHaveLength(1)
  expect(avg[0]).toMatchObject({ value: 'not measured', kind: 'unavailable', unit: '' })
  expect(facts.filter(f => f.label === 'Average flow')).toMatchObject([{ value: 'not measured', unavailable: true }])
  const drawn = facts.find(f => f.label === DRAWN_FLOW_ACTIVE_TIME_LABEL)
  expect(drawn).toMatchObject({ value: '12 mL/s', kind: 'derived' })
  expect(drawn?.id).toBeUndefined()
  expect(hud.find(f => f.id === M.urineFlowMax)).toMatchObject({ value: 'not measured', kind: 'unavailable', unit: '' })
})

it('withholds a duplicate placeholder only inside its own HUD window', async () => {
  const { replayHud } = await import('../lib/hud.ts')
  const base = { id: 'a', label: 'Reading', unit: '', kind: 'derived' as const, value: 'not measured' }
  const script = { ...Object.values(FIXTURE_SCRIPTS)[0]!, hud: [
    { ...base, t0: 0, t1: 1 }, { ...base, t0: 0, t1: 1, value: '12' }, { ...base, t0: 4, t1: 5 },
  ] }
  expect(replayHud(script).filter(h => h.id === 'a').map(h => [h.t0, h.kind])).toEqual([[0, 'derived'], [4, 'unavailable']])
})

it('centres both short clip lengths and shifts the whole window inside the replay at either end', async () => {
  const { clipRange } = await import('./clip.ts')
  for (const length of [3, 10] as const) {
    expect(clipRange(length, 12, 30)).toEqual({ t0: 12 - length / 2, t1: 12 + length / 2 })
    expect(clipRange(length, 0, 30)).toEqual({ t0: 0, t1: length })
    expect(clipRange(length, 30, 30)).toEqual({ t0: 30 - length, t1: 30 })
    expect(clipRange(length, 1, 2)).toEqual({ t0: 0, t1: 2 })
  }
  const event = FIXTURE_SCRIPTS[0]!.events.find(e => e.kind === 'urine')!
  const release = { ...event, t0: 12, t1: 18, curve: [{ t: 12, q: 2 }, { t: 14, q: 0 }, { t: 18, q: 0 }] }
  expect(clipRange(3, 22, 30, [release])).toEqual({ t0: 11.5, t1: 14.5 })
  expect(clipRange(3, 12, 30, [release])).toEqual({ t0: 10.5, t1: 13.5 })
  expect(clipRange(3, 12, 30, [])).toEqual({ t0: 10.5, t1: 13.5, note: 'This clip has no modeled motion.' })
  expect(clipRange('whole', 12, 30)).toEqual({ t0: 0, t1: 30 })
})

it('attaches duration and shorter placement captions to their release and preserves standalone spans', async () => {
  const { transcriptRows } = await import('./readouts.ts')
  const row: ReplayItem = { index:0, kind:'caption', t0:0, t1:2, realT0:0,
    title:'Caption', note:'Interval before next event', facts:[] }
  const duration = { ...row, index:1, t0:2, t1:8, note:'Urination 29.6 s (measured)' }
  const timing = { ...row, index:2, t0:2, t1:3, note:'Timing modeled' }
  const urine: ReplayItem = { ...duration, index:3, kind:'urine', title:'Urination 1' }
  expect(transcriptRows([row, duration, timing, urine])).toEqual([
    {item:row, captions:[]}, {item:urine, captions:[duration, timing]},
  ])
})

it('encodes a native-size studio GIF from the selected ticks', async () => {
  const { createGifCanvas, exportStudioGif } = await import('./gif.ts')
  const { decodeGif, fakePlayer, fakeRequest, fakeScript } = await import('../../src/export/testing.ts')
  const { exportSize } = await import('#source/ui-core/replay/exporting.ts')
  const { width, height } = exportSize('gif')
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const getContext = vi.fn(() => ({ getImageData: () => ({ data: data.slice() }) }))
  vi.stubGlobal('document', { createElement: () => ({ getContext }) })
  let canvas: HTMLCanvasElement
  try { canvas = createGifCanvas(width, height) } finally { vi.unstubAllGlobals() }
  expect(getContext).toHaveBeenNthCalledWith(1, '2d', { willReadFrequently: true })
  const script = fakeScript()
  const player = fakePlayer(script, n => { data[0] = n === 30 ? 0 : 255 })
  const request = fakeRequest({ format: 'gif', fps: 15, range: { t0: 2, t1: 2 + 1 / 15 }, canvas, player, script })
  const result = await exportStudioGif(request)
  const decoded = decodeGif(new Uint8Array(await result.blob.arrayBuffer()))
  expect([decoded.width, decoded.height]).toEqual([640, 400])
  expect(result.frames).toBe(2)
  expect(decoded.frames.map(f => f.rgba[0])).toEqual([0, 255])
  expect([...new Set(player.calls.map(({ n }) => n))]).toEqual([30, 31])
})
