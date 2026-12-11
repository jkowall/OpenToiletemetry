// Test entry, bundled in memory by Playwright. Never included in the application.
import { createKinematicSolver, createPlayer, FIXTURE_SCRIPTS } from '../src/sim/index.ts'
import { createStage3D } from '../web/stage/index.ts'
import type { CameraPreset } from '../src/contracts/stage3d.ts'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { FluidKind } from '../src/contracts/sim.ts'
import { integrateCurveRange, SIM_DT, tickForTime, urineRateAt } from '../src/contracts/emission.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { realTimeAt } from '#source/ui-core/replay/describe.ts'
import { DoubleSide, MeshBasicMaterial, PerspectiveCamera, Plane, Raycaster, Scene, Vector3, WebGLRenderer } from 'three'
import { activeCaptions, GAP_CAPTION_TEXT, narrativeScript } from '../web/lib/narrative.ts'
import { cameraForScene, placeCamera } from '../web/stage/camera.ts'
import { presetCutaway } from '../web/replay/cutaway.ts'
import { maxFlightTime, urinePath } from '../web/stage/jet.ts'
import { seatPort } from '../web/stage/origin.ts'
import { createMatter } from '../web/stage/matter.ts'
import { STAGE_EXAMPLES } from '../web/stage/stage-examples.ts'
import { createCeramics } from '../web/stage/porcelain.ts'
import { bowlProfile } from '../web/stage/profile.ts'
import { createLabels } from '../web/stage/labels.ts'

export type StageSubject = 'urine' | 'bristol2-extrusion' | 'bristol4' | 'bristol6' | 'bristol7' | `SE-${string}`

const sinkingBristol2 = 'SE-08ebde3a-d63d-a23e-eb1d-cb4bdadf8e2d'

/** Stage subjects are frozen stool examples, so a regenerated demo does not move them. */
function extrusionFrame(fraction = .35, dataset: DerivedDataset = STAGE_EXAMPLES) {
  const session = dataset.sessions.find(s => s.id === sinkingBristol2)!
  const compiled = compileForDataset(session, dataset)
  if (!compiled.ok) throw new Error(compiled.error)
  const { script } = compiled
  const event = script.events.find(e => e.kind === 'stool')!
  return { script, time: event.t0 + fraction * (event.t1 - event.t0) }
}

/** The two rows request each cut limit. Columns use the five presets in UI order. */
export function inspectStageMatrix(subject: StageSubject, dataset: DerivedDataset = STAGE_EXAMPLES) {
  const frames = {
    urine: { script: FIXTURE_SCRIPTS[0]!, time: 10 },
    bristol4: { script: FIXTURE_SCRIPTS[1]!, time: 35.5 },
    bristol7: { script: FIXTURE_SCRIPTS[3]!, time: 2.2 },
  }
  function demoFrame(id: string) {
    const session = id === 'bristol6'
      ? dataset.sessions.find(s => s.stool?.bristol === 6 && s.stool.buoyancy === 'floating')
      : dataset.sessions.find(s => s.id === id)
    if (!session) throw new Error('Missing demo session ' + id)
    const compiled = compileForDataset(session, dataset)
    if (!compiled.ok) throw new Error(compiled.error)
    const chart = narrativeScript(compiled.script, session)
    const script = chart.playback?.source ?? chart
    const event = script.events.findLast(e => e.kind === 'stool')
    if (!event) throw new Error('Missing stool release ' + id)
    // Match the physical script supplied to the stage by narrativeSkin.
    return { script, time: event.t1 + .8 }
  }
  const { script, time } = subject === 'urine' || subject === 'bristol4' || subject === 'bristol7'
    ? frames[subject] : subject === 'bristol2-extrusion' ? extrusionFrame(.35, dataset) : demoFrame(subject)
  const solver = createKinematicSolver()
  solver.reset(script)
  for (let i = 0; i < tickForTime(time, script.durationS); i++) solver.step()
  const snap = solver.snapshot()
  const presets: readonly CameraPreset[] = ['hero', 'section', 'top', 'low', 'trap']
  const width = 480, height = 300
  const cell = document.createElement('canvas')
  cell.width = width
  cell.height = height
  const ctx = cell.getContext('2d', { willReadFrequently: true })!
  const sheet = document.createElement('canvas')
  sheet.width = width * presets.length
  sheet.height = height * 2
  const grid = sheet.getContext('2d')!
  const stage = createStage3D({ quality: 'high', maxDpr: 1 })
  if (!stage) throw new Error('The stage matrix requires WebGL2')
  function render() {
    stage!.draw(ctx, { width, height, dpr: 1 }, snap, solver.geometry, script, { hud: false, burnLabels: false })
  }
  try {
    const firstRow: Uint8ClampedArray[] = []
    for (const cut of [0, 1]) {
      for (const [column, preset] of presets.entries()) {
        stage.setCamera(preset)
        stage.setCutaway(cut)
        render()
        const pixels = ctx.getImageData(0, 0, width, height).data
        if (cut === 0) firstRow.push(pixels)
        else {
          const identical = pixels.every((v, i) => v === firstRow[column]![i])
          if (preset === 'top' && !identical) throw new Error(subject + ' lost its complete plan view')
          if (preset !== 'top' && identical) throw new Error(subject + ' did not redraw its cut in ' + preset)
        }
        grid.drawImage(cell, column * width, cut * height)
      }
    }
    // Return through a different camera and geometry selection, at the same tick.
    stage.setCamera('hero')
    stage.setCutaway(0)
    render()
    const replay = ctx.getImageData(0, 0, width, height).data
    if (replay.some((v, i) => v !== firstRow[0]![i])) throw new Error(subject + ' camera round trip changed pixels')
    return sheet.toDataURL('image/png').split(',')[1]!
  } finally { stage.dispose() }
}

/** Identify opaque extrusion pixels by differencing the same Hero frame
 * against an empty bowl. Erode that mask to remove porcelain at AA edges.
 * Neither hue nor brightness participates in the pixel selection. */
export function inspectEarthPigment() {
  const { script, time } = extrusionFrame(.47)
  const solver = createKinematicSolver()
  solver.reset(script)
  for (let tick = 0; tick < tickForTime(time, script.durationS); tick++) solver.step()
  const snap = solver.snapshot(), geometry = solver.geometry
  const stage = createStage3D({ quality: 'high', maxDpr: 1 })
  if (!stage) throw new Error('The pigment test requires WebGL2')
  const canvas = document.createElement('canvas')
  const width = canvas.width = 1280, height = canvas.height = 800
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const view = { width, height, dpr: 1 }
  const opts = { hud: false, burnLabels: false }
  try {
    stage.setCamera('hero')
    stage.setCutaway(1)
    stage.draw(ctx, view, { ...snap, bodies: [] }, geometry, script, opts)
    const empty = ctx.getImageData(0, 0, width, height).data
    stage.draw(ctx, view, snap, geometry, script, opts)
    const pixels = ctx.getImageData(0, 0, width, height).data
    const camera = new PerspectiveCamera()
    placeCamera(camera, stage.getCamera(), width / height)
    const port = seatPort(bowlProfile(geometry).at(-1)!, geometry.stoolOrigin.x)
    // The first piece is still hanging. Limit the mask to air below the
    // opening, clear of the water, seat shadow and submerged reflections.
    const bounds = [new Vector3(port.x, port.y - 1.4, port.z),
      new Vector3(port.x, snap.bowl.waterLevel + 2, -2)].map(p => p.project(camera))
    const top = Math.ceil((1 - bounds[0]!.y) * height / 2)
    const bottom = Math.floor((1 - bounds[1]!.y) * height / 2)
    const mask = new Uint8Array(width * height)
    for (let p = top * width; p < bottom * width; p++) {
      const i = 4 * p
      mask[p] = Number(Math.max(...[0,1,2].map(k => Math.abs(empty[i+k]! - pixels[i+k]!))) > 16)
    }
    let count = 0, maxLightness = 0, minHue = 360, maxHue = 0
    for (let p = top * width; p < bottom * width; p++) {
      if (!mask[p] || ![-2, 0, 2].every(dy => [-2, 0, 2].every(dx => mask[p+dy*width+dx]))) continue
      const i = 4*p, r = pixels[i]!, g = pixels[i+1]!, b = pixels[i+2]!
      const hi = Math.max(r,g,b), lo = Math.min(r,g,b), chroma = hi-lo
      const hue = !chroma ? 0 : (360 + 60 * (hi === r ? (g-b)/chroma : hi === g ? 2+(b-r)/chroma : 4+(r-g)/chroma)) % 360
      count++
      maxLightness = Math.max(maxLightness, (hi+lo)/510)
      minHue = Math.min(minHue, hue)
      maxHue = Math.max(maxHue, hue)
    }
    const rows: { y: number; left: number; right: number }[] = []
    for (let y=top;y<bottom;y++) {
      let left=width, right=-1
      for (let x=0;x<width;x++) if (mask[y*width+x]) {
        left = Math.min(left,x)
        right = x
      }
      if (right-left >= 4) rows.push({y,left,right})
    }
    const widths = rows.map(row => row.right-row.left).sort((a,b) => a-b)
    const diameter = widths[Math.floor(widths.length/2)] ?? 0
    const halfSpan = Math.max(3,Math.round(.47*diameter))
    let flankDisplacement = 0
    // Sample a flank across one diameter. A straight or uniformly tapered
    // side has zero displacement from the chord up to pixel quantization.
    for (let i=halfSpan+2;i+halfSpan+2<rows.length;i++) {
      const a=rows[i-halfSpan]!, b=rows[i]!, c=rows[i+halfSpan]!
      if (c.y-a.y !== 2*halfSpan || [a,b,c].some(row => row.right-row.left < .85*diameter)) continue
      for (const side of ['left','right'] as const) flankDisplacement = Math.max(flankDisplacement,
        Math.abs(b[side]-(a[side]+c[side])/2))
    }
    return { count, maxLightness, minHue, maxHue, flankDisplacement, diameter }
  } finally { stage.dispose() }
}

/** Compare pixels at the mouth and just below it with and without the attached
 * body. The mouth must cover the cut face, while the strand stays visible below. */
export function inspectExportOrigin() {
  const stage = createStage3D({ quality: 'high', maxDpr: 1 })
  if (!stage) throw new Error('The origin frame test requires WebGL2')
  const script = FIXTURE_SCRIPTS[1]!
  const solver = createKinematicSolver()
  solver.reset(script)
  for (let tick = 0; tick < tickForTime(30, script.durationS); tick++) solver.step()
  const snap = solver.snapshot()
  const body = snap.bodies.find(b => b.attached)
  if (!body) throw new Error('The origin fixture requires an attached extrusion')
  const view = { width: 960, height: 540, dpr: 1 }
  const canvas = document.createElement('canvas')
  canvas.width = view.width
  canvas.height = view.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const options = { hud: true, burnLabels: true }
  const labels = createLabels()
  labels.prepare(ctx, view.width, view.height, script, snap.t, true)
  try {
    stage.draw(ctx, view, snap, solver.geometry, script, options)
    const camera = new PerspectiveCamera()
    placeCamera(camera, stage.getCamera(), labels.width / labels.height)
    const port = seatPort(bowlProfile(solver.geometry).at(-1)!, solver.geometry.stoolOrigin.x)
    const mouthPoint = new Vector3(port.x, port.y + .28, port.z).project(camera)
    const px = Math.round((1 + mouthPoint.x) * labels.width / 2)
    const py = Math.round((1 - mouthPoint.y) * labels.height / 2)
    const event = script.events[body.eventIndex]!
    if (event.kind !== 'stool') throw Error('Missing source for attached body')
    const cm = labels.height / (2 * stage.getCamera().distance * Math.tan(camera.fov * Math.PI / 360))
    const width = Math.ceil(cm * event.diameterCm)
    const mouthSample = () => ctx.getImageData(px - 1, py - 1, 3, 3).data
    // A side-on release can lean either way. Count coverage just under the
    // aperture within two diameters of its centre, above any later deposit.
    const belowSample = () => ctx.getImageData(px - 2 * width, py + width, 4 * width, width).data
    const exported = stage.capture('hero')
    exported.draw(ctx, view, { ...snap, bodies: [] }, solver.geometry, script, options)
    const emptyMouth = mouthSample(), emptyBowl = belowSample()
    exported.draw(ctx, view, snap, solver.geometry, script, options)
    const mouth = mouthSample(), bodyPixels = belowSample()
    function matching(a: Uint8ClampedArray, b: Uint8ClampedArray) {
      let matches = 0
      for (let i = 0; i < a.length; i += 4) {
        const change = Math.max(...[0, 1, 2].map(c => Math.abs(a[i + c]! - b[i + c]!)))
        if (change <= 5) matches++
      }
      return matches
    }
    return {
      mouthMatches: matching(mouth, emptyMouth),
      strandPixels: bodyPixels.length / 4 - matching(bodyPixels, emptyBowl),
      diameterPixels: width,
      // centre pixel: how far its channels spread (stool is brown, porcelain and the soft aperture are neutral)
      mouthSpread: Math.max(mouth[16]!, mouth[17]!, mouth[18]!) - Math.min(mouth[16]!, mouth[17]!, mouth[18]!),
      image: canvas.toDataURL('image/png').split(',')[1]!,
    }
  } finally { stage.dispose() }
}

export function inspectFrames() {
  const stage = createStage3D({ quality: 'high', maxDpr: 1 })
  if (!stage) throw new Error('The frame test requires WebGL2.')
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 540
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const cases: [string, number, number, CameraPreset][] = [
    ['standing porcelain', 0, 4, 'hero'],
    ['formed stool', 1, 34, 'section'],
    ['liquid stool', 3, 2.2, 'section'],
    ['wet paper', 1, 44.5, 'hero'],
  ]
  const frames: { name: string; image: string }[] = []
  try {
    for (const [name, fixture, time, preset] of cases) {
      const script = FIXTURE_SCRIPTS[fixture]!
      stage.setCamera(preset)
      const player = createPlayer(canvas, script, { solver: createKinematicSolver(), skin: stage, render: { hud: true } })
      try {
        const n = Math.round(time * 120)
        // A translucent seam picks up the old destination even after seeking to
        // the identical tick. Exercise renderFrame at the reported 960x540 size.
        const paint = (colour: string) => {
          ctx.fillStyle = colour
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          player.renderFrame(n, 120)
          return ctx.getImageData(0, 0, canvas.width, canvas.height).data
        }
        const before = paint('#ff00ff')
        player.renderFrame(0, 120)
        const after = paint('#00ff00')
        const mismatch = before.findIndex((v, i) => v !== after[i])
        if (mismatch !== -1) throw new Error(`${name} differs at pixel ${Math.floor(mismatch / 4) % canvas.width}, ${Math.floor(mismatch / 4 / canvas.width)}`)
        frames.push({ name, image: canvas.toDataURL('image/png').split(',')[1]! })
      } finally { player.destroy() }
    }
    return frames
  } finally { stage.dispose() }
}

/** Probe the real Hero pixels down each jet. The matching clear frame identifies
 * which samples have studio or porcelain behind them, independent of lighting. */
export function inspectStreamOptics() {
  const stage = createStage3D({ quality: 'high', maxDpr: 1 })
  if (!stage) throw new Error('The stream optics test requires WebGL2')
  const view = { width: 960, height: 540, dpr: 1 }, canvas = document.createElement('canvas')
  canvas.width = view.width
  canvas.height = view.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const opts = { hud: false, burnLabels: false }
  const camera = new PerspectiveCamera(), projected = new Vector3()
  const samples = { standingPorcelain: [] as number[], seatedPorcelain: [] as number[] }
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
  try {
    for (const index of [0, 1]) {
      const script = FIXTURE_SCRIPTS[index]!, solver = createKinematicSolver()
      const event = script.events.find(e => e.kind === 'urine')!
      solver.reset(script)
      for (let i = 0; i < tickForTime(event.t0 + 3, script.durationS); i++) solver.step()
      const snap = solver.snapshot(), geometry = solver.geometry
      stage.draw(ctx, view, snap, geometry, { ...script, events: [] }, opts)
      const background = ctx.getImageData(0, 0, view.width, view.height).data
      stage.draw(ctx, view, snap, geometry, script, opts)
      const stream = ctx.getImageData(0, 0, view.width, view.height).data
      placeCamera(camera, stage.getCamera(), view.width / view.height)
      const path = urinePath(event, snap.t, script, geometry, snap.bowl.waterLevel, bowlProfile(geometry))
      const seen = new Set<number>()
      for (const point of path.samples) {
        if (point.f < .08 || point.f > .92 || point.q <= 0) continue
        projected.set(point.x, point.y, point.z).project(camera)
        if (Math.max(Math.abs(projected.x), Math.abs(projected.y)) >= .98) continue
        const pixel = Math.floor((projected.x + 1) * view.width / 2) +
          view.width * Math.floor((1 - projected.y) * view.height / 2)
        if (seen.has(pixel)) continue
        seen.add(pixel)
        const i = pixel * 4, clear = background[i]!, red = stream[i]!, blue = stream[i + 2]!
        if (clear > 185) {
          samples[index === 0 ? 'standingPorcelain' : 'seatedPorcelain'].push(red - blue)
        }
      }
    }
    return {
      straw: Object.entries(samples).map(([surface, values]) => ({ surface, count: values.length, warmth: median(values) })),
    }
  } finally { stage.dispose() }
}

/** Render isolated matter as a solid mask. A second render keeps only fragments
 * in front of the open section. This detects protruding geometry independently
 * of changing studio lighting, water distortion and antialiasing. */
export function inspectMatterPixels(dataset: DerivedDataset) {
  const renderer = new WebGLRenderer({ antialias: false })
  const width = 280, height = 200
  renderer.setSize(width, height, false)
  renderer.setClearColor(0)
  const gl = renderer.getContext()
  const bytes = new Uint8Array(width * height * 4)
  const scene = new Scene(), matter = createMatter(), camera = new PerspectiveCamera()
  const mask = new MeshBasicMaterial({ color: 0xffffff, side: DoubleSide })
  scene.overrideMaterial = mask
  scene.add(matter.group)
  const removedHalf = [new Plane(new Vector3(0, 0, 1), -.001)]
  const solver = createKinematicSolver()
  const aspect = width / height
  function countPixels() {
    renderer.render(scene, camera)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
    let count = 0
    for (let i = 0; i < bytes.length; i += 4) if (bytes[i] || bytes[i+1] || bytes[i+2]) count++
    return count
  }
  try {
    // Void, formed stool, separate pellets, liquid release and wet paper.
    for (const [fixture, at] of [[0, 4], [1, 34], [2, 3], [3, 2.2], [1, 44.5]] as const) {
      const script = FIXTURE_SCRIPTS[fixture]!
      solver.reset(script)
      for (let i = 0; i < tickForTime(at, script.durationS); i++) solver.step()
      const snap = solver.snapshot(), geometry = solver.geometry
      const rings = bowlProfile(geometry)
      placeCamera(camera, cameraForScene('top', geometry, aspect), aspect)
      for (const quality of ['low', 'medium', 'high'] as const) {
        matter.update(snap, script, geometry, quality, false, 1, rings, snap.bowl.waterLevel, camera, height)
        renderer.clippingPlanes = []
        if (!countPixels()) throw new Error('Empty Top reference mask for fixture ' + fixture)
        renderer.clippingPlanes = removedHalf
        if (countPixels()) throw new Error('Matter crossed the open section in ' + quality + ' fixture ' + fixture)
      }
    }
    renderer.clippingPlanes = []
    // The film lies just inside the bowl wall. A near-side camera can see the
    // main jet and crown while the ceramic section hides its contact patch.
    const script = FIXTURE_SCRIPTS[0]!
    solver.reset(script)
    for (let i = 0; i < tickForTime(1.5, script.durationS); i++) solver.step()
    const geometry = solver.geometry, rings = bowlProfile(geometry), snap = solver.snapshot()
    const fixture = createCeramics(), ray = new Raycaster(), pointOnFilm = new Vector3()
    ray.layers.enable(1)
    try {
      for (const requested of [0, 1]) {
        const cut = presetCutaway('low', requested)
        fixture.update(geometry, rings, cut, 32)
        placeCamera(camera, cameraForScene('low', geometry, aspect, fixture.group, 0, cut), aspect)
        matter.update(snap, script, geometry, 'low', false, cut, rings, snap.bowl.waterLevel, camera, height)
        const jet = matter.jetOptics.mesh.geometry, finish = jet.getAttribute('finish'), position = jet.getAttribute('position')
        const film = new Set<number>()
        for (let i = 0; i < jet.drawRange.count; i++) {
          const j = jet.index!.getX(i)
          if (finish.getZ(j) === 1) film.add(j)
        }
        if (!film.size) throw new Error('Missing standing wall film in Low')
        for (const j of film) {
          pointOnFilm.fromBufferAttribute(position, j)
          ray.far = pointOnFilm.distanceTo(camera.position) - .01
          ray.set(camera.position, pointOnFilm.sub(camera.position).normalize())
          if (ray.intersectObjects(fixture.group.children, false).length) throw new Error('Low occludes the impact film')
        }
      }
    } finally { fixture.dispose() }
    let voids = 0, pauses = 0, emitterCloseups = 0
    const point = new Vector3()
    function inFrame(x: number, y: number) {
      point.set(x, y, -.8).project(camera)
      return Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && Math.abs(point.z) < 1
    }
    for (const session of dataset.sessions) {
      if (!session.voids.some(v => (v.volumeMl ?? 0) > 0)) continue
      const result = compileForDataset(session, dataset)
      if (!result.ok) throw new Error(result.error)
      const story = narrativeScript(result.script, session)
      const physical = story.playback?.source ?? story
      solver.reset(physical)
      const geometry = solver.geometry, rings = bowlProfile(geometry)
      const hero = cameraForScene('hero', geometry, aspect)
      let tick = 0
      const midpoints = story.events.filter(e => e.kind === 'urine').map(e => (e.t0 + e.t1) / 2).sort((a, b) => a-b)
      for (const mid of midpoints) {
        const sourceT = story.playback ? realTimeAt(story.playback.clock, mid) : mid
        const target = tickForTime(sourceT, physical.durationS)
        while (tick < target) { solver.step(); tick++ }
        const snap = solver.snapshot()
        const pause = activeCaptions(story, mid).some(c => c.text === GAP_CAPTION_TEXT && c.kind === 'modeled')
        function paintStream(frame = snap) {
          matter.update(frame, physical, geometry, 'high', false, 1, rings, frame.bowl.waterLevel, camera, height)
          for (const mesh of matter.group.children) {
            mesh.visible &&= mesh.name === 'Urine droplets' || mesh.name === 'Urine jet'
          }
          return countPixels()
        }
        placeCamera(camera, hero, aspect)
        if (pause) {
          // A pause may still contain its detached tail until the last parcel lands.
          // The entire path is empty after even a zero-speed parcel has landed.
          const maxFlight = maxFlightTime(geometry, snap.bowl.waterLevel)
          const quiet = physical.events.filter(e => e.kind === 'urine').every(e =>
            integrateCurveRange(e.curve, snap.t - maxFlight, snap.t) === 0)
          if (quiet && paintStream()) throw new Error('Jet persisted beyond its ballistic flight time')
        } else if (!paintStream()) {
          const event = physical.events.find(e => e.kind === 'urine' && snap.t >= e.t0 && snap.t <= e.t1)
          if (!event || event.kind !== 'urine') throw new Error('No physical void at midpoint ' + voids)
          const nozzle = urinePath(event, snap.t, physical, geometry, snap.bowl.waterLevel, rings).samples[0]!
          const onset = urineRateAt(event, snap.t) > 0 && urineRateAt(event, snap.t - SIM_DT) === 0
          // The final third breaks into separated drops. The continuous upper
          // stream must be visible whenever it falls inside the viewport.
          const breakup = snap.bowl.waterLevel + (nozzle.y - snap.bowl.waterLevel) / 3
          let visibleStream = inFrame(nozzle.x, nozzle.y)
          for (let k = 0; !pause && !visibleStream && k < snap.fluid.count; k++) {
            visibleStream = snap.fluid.kind[k] === FluidKind.urine && snap.fluid.y[k]! > breakup
              && inFrame(snap.fluid.x[k]!, snap.fluid.y[k]!)
          }
          if (visibleStream && !onset) throw new Error('No stream pixels inside Hero at void midpoint ' + voids)
          // At very low flow even the first physical particle can be pending.
          // Check the modeled stream directly with the fixture still stationary.
          placeCamera(camera, { ...hero, distance: 22, azimuth: 0, elevation: .1,
            target: { x: nozzle.x, y: nozzle.y - 2, z: -.8 } }, aspect)
          let pixels = paintStream()
          if (!pixels && onset) {
            // A presentation midpoint can fall microseconds into a resumed lobe.
            // Give the front 50 ms to travel far enough to cover a pixel.
            const saved = solver.save()
            for (let i = 0; i < 6; i++) solver.step()
            pixels = paintStream(solver.snapshot())
            solver.restore(saved)
          }
          if (!pixels) throw new Error('Missing jet at void midpoint ' + voids)
          emitterCloseups++
        }
        if (pause) pauses++
        voids++
      }
    }
    return { voids, pauses, emitterCloseups }
  } finally {
    mask.dispose(); matter.dispose()
    renderer.dispose(); renderer.forceContextLoss()
  }
}
