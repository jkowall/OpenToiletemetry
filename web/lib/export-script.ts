import { DISCLAIMER } from '../../src/script/index.ts'
import type { FlushScript } from '../../src/contracts/script.ts'

const month = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const calendarDate = new RegExp(
  String.raw`\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)|\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})\b|\d{1,2}(?:st|nd|rd|th)?\s+${month}\b|${month}\.?\s+\d{1,2}(?:st|nd|rd|th)?\b)`, 'i')

/** Registry labels, units and categorical values can be supplied by the local dataset.
 * Remove identifying rows before wrapping them. Keep empty captions in their original
 * slots since particles address script events by index. */
export function exportScript(script: FlushScript): FlushScript {
  const id = script.sessionId.normalize('NFKC')
  // Short ids (e.g. "a") can also be ordinary letters in almost every label.
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const shortId = id && id.length < 8
    ? new RegExp(String.raw`(?:^|[^\p{L}\p{N}])${escaped}(?=$|[^\p{L}\p{N}])`, 'iu')
    : null
  const foldedId = id.toLowerCase()
  const identifies = (value: string) => {
    const s = value.normalize('NFKC')
    const hasId = shortId ? shortId.test(s) : foldedId !== '' && s.toLowerCase().includes(foldedId)
    return hasId || calendarDate.test(s)
  }
  // The legal sentence must be burned in verbatim. If an external script puts
  // identifying text in that sentence, the two export requirements conflict.
  if (script.disclaimer !== DISCLAIMER && identifies(script.disclaimer)) {
    throw new Error('The replay disclaimer contains identifying text and cannot be exported.')
  }
  const hud = script.hud.filter(h => h && typeof h.value === 'string' && !identifies([h.label, h.value, h.unit].join(' ')))
  const events = script.events.map(e => e.kind === 'caption' && identifies(e.text) ? { ...e, text: '' } : e)
  return hud.length === script.hud.length && events.every((e, i) => e === script.events[i])
    ? script : { ...script, hud, events }
}
