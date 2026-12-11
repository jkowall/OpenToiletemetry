import type { ExportRequest } from '../../src/contracts/export.ts'
import { runExport } from '../../src/export/index.ts'
import { createGifWriter, paletteSampleFrames } from '../../src/export/gif.ts'
import { defaultYield, runFrameLoop } from '../../src/export/loop.ts'

export function createGifCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  // The first context request fixes its attributes, before the export player draws.
  canvas.getContext('2d', { willReadFrequently: true })
  return canvas
}

/** Encode the export canvas at native resolution to preserve HUD glyphs. */
export function exportStudioGif(request: ExportRequest) {
  return runExport(request, { async encodeGif(req, plan) {
    const { width, height } = req.canvas
    const ctx = req.canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('The export drawing surface is unavailable.')
    const read = () => ctx.getImageData(0, 0, width, height).data
    const sample = []
    for (const n of paletteSampleFrames(plan)) {
      req.signal?.throwIfAborted()
      req.player.renderFrame(n, req.fps)
      sample.push(read())
      await defaultYield()
    }
    const writer = createGifWriter(width, height, req.fps, { sample })
    sample.length = 0
    await runFrameLoop(req, plan, { onFrame: () => writer.addFrame(read()) })
    return new Blob([writer.finish() as BlobPart], { type: 'image/gif' })
  } })
}
