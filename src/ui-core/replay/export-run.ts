/**
 * One export run. The visible replay is never touched: the export gets its own canvas
 * of the export size (detached from the page, so the player draws at dpr 1), its own
 * solver and its own Player. Every frame comes from Player.renderFrame, which always
 * burns in the disclaimer and, for demo scripts, the DEMO watermark.
 */
import type { ExportFormat, ExportResult } from '../../contracts/export.ts'
import type { FlushScript } from '../../contracts/script.ts'
import type { CreatePlayerFn, CollectFxFn, Skin, Solver, TickFx } from '../../contracts/sim.ts'
import { totalTicks } from '../../contracts/emission.ts'
import { collectFx, createPlayer } from '../../sim/index.ts'
import { exportFps, exportSize, safeFileName } from './exporting.ts'
import type { ExportModule, RenderShareCardFn } from './exporting.ts'
import { yieldToBrowser } from './sliced-seek.ts'
import { createSolver } from './solvers.ts'
import { datasetExportRefusal } from '../lib/data.ts'
import type { SolverKind } from './solvers.ts'

export interface ExportRunDeps {
  createCanvas: (width: number, height: number) => HTMLCanvasElement
  createPlayer: CreatePlayerFn
  createSolver: (kind: SolverKind) => Promise<Solver>
  collectFx: CollectFxFn
  /** null when the export may go ahead, else why not (release-S2: the dataset is still served) */
  checkDataset: () => Promise<string | null>
}

export interface ExportRunOptions {
  mod: ExportModule
  script: FlushScript
  skin: Skin
  solverKind: SolverKind
  hud: boolean
  format: ExportFormat
  /** sim time of the frame, for png */
  at?: number
  /** sim-time range for gif and video; omitted means the whole replay */
  range?: { t0: number; t1: number }
  /** include the synthesised sound track (video only) */
  withSound: boolean
  onProgress?: (done: number, total: number) => void
  /** which stage is running: the sound effects pass (video with sound) or the frames */
  onPhase?: (phase: 'sound' | 'frames') => void
  signal?: AbortSignal
  deps?: Partial<ExportRunDeps>
}

function browserCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}

const DEFAULT_DEPS: ExportRunDeps = {
  createCanvas: browserCanvas,
  createPlayer,
  createSolver: (kind) => createSolver(kind),
  collectFx,
  checkDataset: () => datasetExportRefusal(),
}

/** Refused before any frame is drawn, with the server's reason. */
export class ExportRefusedError extends Error {}

export interface CollectFxSlicedOptions {
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  /** wall time per slice before yielding, ms (default 12) */
  sliceMs?: number
  /** how to give the browser a turn (tests pass a stub) */
  yieldFn?: () => Promise<void>
  /** clock for slicing (tests pass a stub) */
  now?: () => number
}

/**
 * The same effects as src/sim collectFx (a drift test compares them), computed in time
 * slices that yield to the browser and check the abort signal between slices (APP-3): a
 * slow solver no longer blocks the page for seconds, and Cancel takes effect at the next
 * slice.
 */
export async function collectFxSliced(solver: Solver, script: FlushScript, o: CollectFxSlicedOptions = {}): Promise<TickFx[]> {
  const sliceMs = o.sliceMs ?? 12
  const yieldFn = o.yieldFn ?? yieldToBrowser
  const now = o.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  o.signal?.throwIfAborted()
  solver.reset(script)
  const out: TickFx[] = []
  const n = totalTicks(script.durationS)
  let sliceStart = now()
  for (let k = 0; k < n; k++) {
    solver.step()
    const snap = solver.snapshot()
    for (const fx of snap.fx) out.push({ ...fx, tick: snap.tick })
    if (now() - sliceStart >= sliceMs) {
      o.onProgress?.(k + 1, n)
      await yieldFn()
      o.signal?.throwIfAborted()
      sliceStart = now()
    }
  }
  o.onProgress?.(n, n)
  return out
}

export function wantsAudio(format: ExportFormat, withSound: boolean): boolean {
  return withSound && (format === 'mp4' || format === 'webm')
}

export async function runExport(o: ExportRunOptions): Promise<ExportResult> {
  const deps: ExportRunDeps = { ...DEFAULT_DEPS, ...o.deps }
  o.signal?.throwIfAborted()
  // A tab that loaded the dataset before `exclude` still holds it: ask the server first.
  const refusal = await deps.checkDataset()
  if (refusal !== null) throw new ExportRefusedError(refusal)
  o.signal?.throwIfAborted()
  const { width, height } = exportSize(o.format)
  const canvas = deps.createCanvas(width, height)
  const solver = await deps.createSolver(o.solverKind)
  o.signal?.throwIfAborted()
  let fx: TickFx[] | null = null
  if (wantsAudio(o.format, o.withSound)) {
    o.onPhase?.('sound')
    const fxSolver = await deps.createSolver(o.solverKind)
    // an injected collector (tests) runs as given; the default yields between slices
    fx = o.deps?.collectFx
      ? deps.collectFx(fxSolver, o.script)
      : await collectFxSliced(fxSolver, o.script, { ...(o.signal ? { signal: o.signal } : {}), ...(o.onProgress ? { onProgress: o.onProgress } : {}) })
    o.signal?.throwIfAborted()
  }
  o.onPhase?.('frames')
  const player = deps.createPlayer(canvas, o.script, {
    solver,
    skin: o.skin,
    render: { hud: o.hud, burnLabels: true },
  })
  try {
    const result = await o.mod.exportReplay({
      player,
      canvas,
      script: o.script,
      format: o.format,
      fps: exportFps(o.format),
      ...(o.format === 'png' ? { at: Math.max(0, Math.min(o.script.durationS, o.at ?? 0)) } : {}),
      ...(o.format !== 'png' && o.range ? { range: { t0: o.range.t0, t1: o.range.t1 } } : {}),
      fx,
      ...(o.onProgress ? { onProgress: o.onProgress } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
    })
    // an exporter that finished after Cancel (or an unmount) must not hand back a file (APP-6)
    o.signal?.throwIfAborted()
    return { ...result, fileName: safeFileName(result.fileName, o.format) }
  } finally {
    player.destroy()
  }
}

export interface ShareCardRunOptions extends Omit<ExportRunOptions, 'format' | 'range' | 'withSound' | 'mod'> {
  mod: ExportModule & { renderShareCard: RenderShareCardFn }
  /** seams for tests: decode the frame and encode the card */
  toBitmap?: (blob: Blob) => Promise<ImageBitmap | HTMLCanvasElement>
  toBlob?: (canvas: HTMLCanvasElement) => Promise<Blob>
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The share card could not be turned into an image.'))), 'image/png')
  })
}

/**
 * The share card (APP-7): the current frame, exported like a PNG (labels burned in, its
 * own player), painted by src/export renderShareCard with the headline numbers, their
 * provenance and the disclaimer, and returned as a PNG Blob for a local download.
 */
export async function runShareCard(o: ShareCardRunOptions): Promise<ExportResult> {
  const frame = await runExport({ ...o, mod: o.mod, format: 'png', withSound: false })
  o.signal?.throwIfAborted()
  const bitmap = await (o.toBitmap ?? ((b: Blob) => createImageBitmap(b)))(frame.blob)
  o.signal?.throwIfAborted()
  const card = o.mod.renderShareCard({ script: o.script, frame: bitmap })
  const blob = await (o.toBlob ?? canvasPng)(card)
  o.signal?.throwIfAborted()
  const base = frame.fileName.replace(/\.png$/i, '')
  return { blob, fileName: safeFileName(`${base}-share-card`, 'png'), mimeType: 'image/png', frames: 1, audio: false }
}
