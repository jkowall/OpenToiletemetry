import { describe, expect, it } from 'vitest'
import { RECONSTRUCTION_NOTE } from '../../../src/contracts/legal.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { DEFAULT_INPUTS, typedInputIds } from '#source/ui-core/replay/playground.ts'
import { compileLab, editInput, labEvents, PRESETS, presetInputs, previewTime } from './lab.ts'

describe('playground inputs', () => {
  it('links the two flow sliders in both directions and retains independent state per edit', () => {
    const initial = presetInputs()
    const high = editInput(initial, 'qAvgMlS', 26)
    expect(high.inputs.qMaxMlS).toBe(26)
    const low = editInput(high, 'qMaxMlS', 5)
    expect(low.inputs.qAvgMlS).toBe(5)
    expect(high.inputs.qAvgMlS).toBe(26)
    expect(initial.inputs).toEqual(DEFAULT_INPUTS)
    expect(editInput(low, 'qMaxMlS', 5)).toBe(low)
  })
  it('retains the made-up source in the footer and keeps defaults distinct in frame and transcript', () => {
    const state = editInput(presetInputs(), 'urineMl', 470)
    const result = compileLab(state, [])
    if (!result.ok) throw new Error(result.error)
    const script = result.script
    expect(script.inputSource).toBe('made-up')
    expect(script.demo).toBe(true)
    expect(script.disclaimer).toContain('Driven by the made-up inputs on this page, not by your data. ' + RECONSTRUCTION_NOTE)
    expect(script.hud.find(h => h.id === M.urineVolume)?.label).not.toContain('default')
    expect(script.hud.find(h => h.id === M.urineFlowAvg)?.label).toContain('default input')
    const events = labEvents(script, typedInputIds(state.touched))
    expect(events.find(e => e.kind === 'urine')?.note).toContain('made-up volume')
    expect(events.filter(e => e.kind === 'caption' && /\d/.test(e.note ?? ''))
      .every(e => /\((?:made-up input|derived|modeled)\)$/.test(e.note ?? ''))).toBe(true)
    expect(JSON.stringify(events)).not.toMatch(/the measured (volume|peak flow|classes)/)
  })
  it('selects a visible frame in the event the user edited, including paper', () => {
    const state = editInput(presetInputs(), 'paperWads', 3)
    const result = compileLab(state, [])
    if (!result.ok) throw new Error(result.error)
    const first = result.script.events.find(e => e.kind === 'paper')
    expect(first).toBeDefined()
    expect(previewTime(result.script, state.focus)).toBeGreaterThan(first!.t)
    for (const preset of PRESETS) {
      const run = presetInputs(preset)
      expect(compileLab(run, []).ok).toBe(true)
      expect(run.inputs).toEqual({ ...DEFAULT_INPUTS, ...preset.values })
    }
  })
})
