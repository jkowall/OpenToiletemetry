import { describe, expect, it, vi } from 'vitest'
import {
  asExportModule,
  estimateGifBytes,
  exportChoices,
  exportFps,
  exportSize,
  fmtBytes,
  GIF_WINDOW_S,
  gifRange,
  loadExporter,
  pickVideoFormat,
  safeFileName,
  supportedFormatsOf,
} from './exporting.ts'

const fakeModule = {
  exportReplay: vi.fn(),
  supportedFormats: vi.fn(async () => ['png', 'gif', 'webm'] as const),
}

describe('export choices', () => {
  it('prefers mp4, then webm, for video', () => {
    expect(pickVideoFormat(['webm', 'mp4'])).toBe('mp4')
    expect(pickVideoFormat(['webm'])).toBe('webm')
    expect(pickVideoFormat(['png', 'gif'])).toBeNull()
  })

  it('offers all three choices and disables the unsupported ones', () => {
    const c = exportChoices(['png', 'webm'])
    expect(c.map((x) => x.id)).toEqual(['png', 'gif', 'video'])
    expect(c.map((x) => x.format)).toEqual(['png', null, 'webm'])
    expect(c[2]!.label).toMatch(/WEBM/)
    expect(c.filter((x) => x.audio).map((x) => x.id)).toEqual(['video'])
    expect(exportChoices([])[2]!.audio).toBe(false)
  })

  it('uses the contract frame rates and a sensible size per format', () => {
    expect(exportFps('gif')).toBe(15)
    expect(exportFps('mp4')).toBe(30)
    expect(exportSize('gif').width).toBeLessThan(exportSize('mp4').width)
    expect(exportSize('png').width).toBeGreaterThanOrEqual(exportSize('mp4').width)
  })
})

describe('safeFileName', () => {
  it('keeps a clean suggestion and fixes the extension', () => {
    expect(safeFileName('replay-cutaway.gif', 'gif')).toBe('replay-cutaway.gif')
    expect(safeFileName('replay', 'mp4')).toBe('replay.mp4')
  })

  it('strips paths and odd characters, and falls back to a generic name', () => {
    expect(safeFileName('../../etc/passwd', 'png')).toBe('passwd.png')
    expect(safeFileName('a b?c.webm', 'webm')).toBe('a-b-c.webm')
    expect(safeFileName(undefined, 'png')).toBe('opentoiletemetry-replay.png')
    expect(safeFileName('...', 'gif')).toBe('opentoiletemetry-replay.gif')
  })
})

describe('fmtBytes', () => {
  it('scales units', () => {
    expect(fmtBytes(512)).toBe('512 B')
    expect(fmtBytes(2048)).toBe('2 KB')
    expect(fmtBytes(3.5 * 1024 * 1024)).toBe('3.5 MB')
    expect(fmtBytes(Number.NaN)).toBe('?')
  })
})

describe('loading the exporter', () => {
  it('validates the module shape', () => {
    expect(asExportModule(fakeModule)).not.toBeNull()
    expect(asExportModule({ exportReplay: () => 0 })).toBeNull()
    expect(asExportModule(null)).toBeNull()
  })

  it('resolves to null when the module is missing, throws or has the wrong shape', async () => {
    expect(await loadExporter({})).toBeNull()
    expect(await loadExporter({ x: async () => { throw new Error('boom') } })).toBeNull()
    expect(await loadExporter({ x: async () => ({ nothing: true }) })).toBeNull()
    expect(await loadExporter({ x: async () => fakeModule })).not.toBeNull()
  })

  it('filters unknown formats and swallows failures', async () => {
    const mod = asExportModule({ exportReplay: vi.fn(), supportedFormats: async () => ['gif', 'avi', 'toString', 'png'] })
    expect(await supportedFormatsOf(mod)).toEqual(['gif', 'png'])
    const broken = asExportModule({ exportReplay: vi.fn(), supportedFormats: async () => { throw new Error('no') } })
    expect(await supportedFormatsOf(broken)).toEqual([])
    expect(await supportedFormatsOf(null)).toEqual([])
  })
})

describe('GIF length', () => {
  it('defaults to a short clip around the current time, labelled as such', () => {
    const gif = exportChoices(['gif'])[1]!
    expect(gif.label).toBe(`GIF, current ${GIF_WINDOW_S} seconds`)
    expect(gifRange('window', 30, 54)).toEqual({ t0: 28, t1: 38 })
    // shifted to stay inside the replay at both ends
    expect(gifRange('window', 0.5, 54)).toEqual({ t0: 0, t1: 10 })
    expect(gifRange('window', 53, 54)).toEqual({ t0: 44, t1: 54 })
    expect(gifRange('window', Number.NaN, 54)).toEqual({ t0: 0, t1: 10 })
  })

  it('exports the whole replay only when asked, or when it is shorter than the clip', () => {
    expect(gifRange('whole', 30, 54)).toEqual({ t0: 0, t1: 54 })
    expect(gifRange('window', 3, 8)).toEqual({ t0: 0, t1: 8 })
  })

  it('estimates the size of a whole-replay GIF in the measured ballpark', () => {
    // a 54 s replay measured 16.9 MB
    const mb = estimateGifBytes(54) / (1024 * 1024)
    expect(mb).toBeGreaterThan(12)
    expect(mb).toBeLessThan(22)
    expect(estimateGifBytes(GIF_WINDOW_S)).toBeLessThan(estimateGifBytes(54) / 4)
    expect(estimateGifBytes(Number.NaN)).toBe(0)
  })
})
