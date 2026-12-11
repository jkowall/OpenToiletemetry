import { expect, it } from 'vitest'
import { compilePlayground } from '#source/ui-core/replay/compile.ts'
import { activeCaptions } from './narrative.ts'
import { liveScript } from './live-skin.ts'

it('removes only live canvas captions while preserving event indices and the export script', () => {
  const result = compilePlayground({}, [])
  if (!result.ok) throw new Error(result.error)
  const caption = { kind:'caption' as const, t0:1, t1:3, text:'Passing stool 12 s (modeled)' }
  const script = { ...result.script, events:[caption,...result.script.events] }
  const live = liveScript(script)
  expect(liveScript(script)).toBe(live)
  expect(activeCaptions(live, 2)).toHaveLength(0)
  expect(activeCaptions(script, 2)[0]).toEqual({ text:'Passing stool 12 s', kind:'modeled' })
  expect(live.events.length).toBe(script.events.length)
  for (const [i, ev] of script.events.entries()) {
    if (ev.kind !== 'caption') expect(live.events[i]).toBe(ev)
  }
})
