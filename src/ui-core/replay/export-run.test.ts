import { describe, expect, it, vi } from 'vitest'
import type { ExportRequest, ExportResult } from '../../contracts/export.ts'
import type { Player, Solver, TickFx } from '../../contracts/sim.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver } from '../../sim/index.ts'
import { ExportRefusedError, collectFxSliced, runExport, runShareCard, wantsAudio } from './export-run.ts'
import { skin } from '../../skins/cutaway/index.ts'

const script = FIXTURE_SCRIPTS[0]!

function harness(result: Partial<ExportResult> = {}) {
  const requests: ExportRequest[] = []
  const destroyed: Player[] = []
  const canvases: { width: number; height: number }[] = []
  const renderOpts: unknown[] = []
  const fx: TickFx[] = [{ type: 'plop', x: 0, y: 0, strength: 1, tick: 5 }]
  const solvers: Solver[] = []
  const deps = {
    createCanvas: (width: number, height: number) => {
      canvases.push({ width, height })
      return { width, height } as HTMLCanvasElement
    },
    createSolver: async () => {
      const s = createKinematicSolver()
      solvers.push(s)
      return s
    },
    collectFx: vi.fn(() => fx),
    createPlayer: (_c: HTMLCanvasElement, _s: unknown, opts: { render?: unknown }) => {
      renderOpts.push(opts.render)
      const p = { destroy: () => destroyed.push(p) } as unknown as Player
      return p
    },
  }
  const mod = {
    supportedFormats: async () => [],
    exportReplay: vi.fn(async (req: ExportRequest): Promise<ExportResult> => {
      requests.push(req)
      return { blob: new Blob(['x']), fileName: 'replay', mimeType: 'video/mp4', frames: 1, audio: req.fx != null, ...result }
    }),
  }
  return { requests, destroyed, canvases, renderOpts, deps, mod, fx, solvers }
}

describe('runExport', () => {
  it('refuses before drawing anything when the server no longer serves the dataset (release-S2)', async () => {
    const h = harness()
    const deps = { ...h.deps, checkDataset: async () => 'Run derive again.' }
    const err = await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: true, format: 'png', withSound: false, deps }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ExportRefusedError)
    expect((err as Error).message).toBe('Run derive again.')
    expect(h.mod.exportReplay).not.toHaveBeenCalled()
    expect(h.canvases).toEqual([])
  })
  it('uses its own canvas, solver and player, burns labels, and cleans up', async () => {
    const h = harness()
    const res = await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: true, format: 'mp4', withSound: true, deps: h.deps })
    expect(h.canvases).toEqual([{ width: 1280, height: 800 }])
    expect(h.renderOpts).toEqual([{ hud: true, burnLabels: true }])
    expect(h.requests[0]!.fps).toBe(30)
    expect(h.requests[0]!.fx).toBe(h.fx)
    expect(h.requests[0]!.at).toBeUndefined()
    // one solver for the frames and a separate one for the audio pass
    expect(h.solvers).toHaveLength(2)
    expect(h.destroyed).toHaveLength(1)
    expect(res.fileName).toBe('replay.mp4')
  })

  it('passes the frame time for png and no sound track for gif or png', async () => {
    const h = harness()
    await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'png', at: 9999, withSound: true, deps: h.deps })
    expect(h.requests[0]!.at).toBe(script.durationS)
    expect(h.requests[0]!.fx).toBeNull()
    expect(h.deps.collectFx).not.toHaveBeenCalled()
    await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'gif', withSound: true, deps: h.deps })
    expect(h.requests[1]!.fps).toBe(15)
    expect(h.requests[1]!.fx).toBeNull()
  })

  it('passes a GIF range through to the exporter and leaves it out for png', async () => {
    const h = harness()
    await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'gif', range: { t0: 2, t1: 12 }, withSound: false, deps: h.deps })
    expect(h.requests[0]!.range).toEqual({ t0: 2, t1: 12 })
    await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'png', range: { t0: 2, t1: 12 }, withSound: false, deps: h.deps })
    expect(h.requests[1]!.range).toBeUndefined()
    await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'gif', withSound: false, deps: h.deps })
    expect(h.requests[2]!.range).toBeUndefined()
  })

  it('destroys the export player when the exporter rejects', async () => {
    const h = harness()
    h.mod.exportReplay.mockRejectedValueOnce(new Error('no encoder'))
    await expect(runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'webm', withSound: false, deps: h.deps })).rejects.toThrow('no encoder')
    expect(h.destroyed).toHaveLength(1)
  })

  it('does nothing when already aborted', async () => {
    const h = harness()
    const ac = new AbortController()
    ac.abort()
    await expect(runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'gif', withSound: false, signal: ac.signal, deps: h.deps })).rejects.toThrow()
    expect(h.canvases).toEqual([])
  })

  it('wants audio only for video with sound on', () => {
    expect(wantsAudio('mp4', true)).toBe(true)
    expect(wantsAudio('webm', false)).toBe(false)
    expect(wantsAudio('gif', true)).toBe(false)
  })
})

describe('collectFxSliced (APP-3)', () => {
  it('yields the same effects as src/sim collectFx for every fixture', async () => {
    const { collectFx } = await import('../../sim/index.ts')
    for (const s of FIXTURE_SCRIPTS) {
      const sync = collectFx(createKinematicSolver(), s)
      let t = 0
      const sliced = await collectFxSliced(createKinematicSolver(), s, { sliceMs: 5, now: () => (t += 1), yieldFn: async () => {} })
      expect(sliced).toEqual(sync)
    }
  })

  it('gives the browser a turn between slices and stops at Cancel', async () => {
    const ac = new AbortController()
    let yields = 0
    let t = 0
    const run = collectFxSliced(createKinematicSolver(), script, {
      signal: ac.signal,
      sliceMs: 10,
      now: () => (t += 1),
      yieldFn: async () => {
        yields += 1
        if (yields === 3) ac.abort()
      },
    })
    await expect(run).rejects.toThrow()
    expect(yields).toBe(3)
  })

  it('runExport uses the sliced collector by default for video with sound', async () => {
    const h = harness()
    const { collectFx: _ignored, ...deps } = h.deps
    void _ignored
    const phases: string[] = []
    const res = await runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'mp4', withSound: true, deps, onPhase: (p) => phases.push(p) })
    expect(phases).toEqual(['sound', 'frames'])
    expect(Array.isArray(h.requests[0]!.fx)).toBe(true)
    expect(res.fileName).toBe('replay.mp4')
  })
})

describe('an export that finishes after Cancel hands back nothing (APP-6)', () => {
  it('rejects when the signal was aborted while the exporter ran', async () => {
    const h = harness()
    const ac = new AbortController()
    h.mod.exportReplay.mockImplementationOnce(async () => {
      ac.abort()
      return { blob: new Blob(['x']), fileName: 'a', mimeType: 'video/mp4', frames: 1, audio: false }
    })
    await expect(runExport({ mod: h.mod, script, skin, solverKind: 'kinematic', hud: false, format: 'mp4', withSound: false, signal: ac.signal, deps: h.deps })).rejects.toThrow()
    expect(h.destroyed).toHaveLength(1)
  })
})

describe('share card (APP-7)', () => {
  it('exports the frame as png, paints the card from it and returns a png', async () => {
    const h = harness({ fileName: 'opentoiletemetry-replay.png', mimeType: 'image/png' })
    const painted: unknown[] = []
    const card = { tag: 'card' } as unknown as HTMLCanvasElement
    const res = await runShareCard({
      mod: { ...h.mod, renderShareCard: (o) => (painted.push(o), card) },
      script,
      skin,
      solverKind: 'kinematic',
      hud: true,
      at: 3,
      deps: h.deps,
      toBitmap: async () => ({ width: 1, height: 1 }) as unknown as ImageBitmap,
      toBlob: async (c) => (c === card ? new Blob(['card'], { type: 'image/png' }) : new Blob()),
    })
    expect(h.requests[0]!.format).toBe('png')
    expect(h.requests[0]!.at).toBe(3)
    expect(painted).toHaveLength(1)
    expect((painted[0] as { script: unknown }).script).toBe(script)
    expect(res.fileName).toBe('opentoiletemetry-replay-share-card.png')
    expect(res.mimeType).toBe('image/png')
  })

  it('is offered only when the module paints it and png works', async () => {
    const { asExportModule, canShareCard } = await import('./exporting.ts')
    const base = { exportReplay: async () => ({}) as never, supportedFormats: async () => [] }
    const withCard = asExportModule({ ...base, renderShareCard: () => ({}) as HTMLCanvasElement })
    expect(typeof withCard?.renderShareCard).toBe('function')
    expect(canShareCard(withCard, ['png'])).toBe(true)
    expect(canShareCard(withCard, ['gif'])).toBe(false)
    expect(canShareCard(asExportModule(base), ['png'])).toBe(false)
    // the real exporter offers it
    const real = asExportModule(await import('../../export/index.ts'))
    expect(typeof real?.renderShareCard).toBe('function')
  })
})
