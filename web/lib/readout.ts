import type { MetricDef, MetricKind, MetricValue } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import { effectiveKind, fmtNumber, formatMetricValue } from '#source/ui-core/lib/format.ts'
import { isPlaceholderValue } from '#source/ui-core/replay/describe.ts'
import { readableReason } from './reason.ts'
import { metricLeaf } from './dataset.ts'

export function availableLabel(label: string, available: boolean): string {
  return available ? label : label.replace(/ \(modeled\)/gi, '')
}

const unsignedUnits = new Set(['mL', 'mL/s', 's', 'h', 'L', 'm', 'cm', 'g', 'count'])
/** A UCUM annotation ('{void}', '{session}', '{wad}', '{class}' ...) names what is counted; it is never shown as a unit. */
const isAnnotation = (unit: string) => /^\{[^{}]*\}$/.test(unit.trim())

export function metricReadout(raw: MetricValue | undefined, def?: MetricDef, kind?: MetricKind, unit?: string) {
  const value = metricLeaf(raw)
  const effective = effectiveKind(def ?? (kind ? { kind } : undefined), value)
  const placeholder = typeof value.v === 'string' && isPlaceholderValue(value.v)
  const missing = typeof value.v === 'string' && value.v.trim() ? value.v : 'unavailable'
  const measureUnit = def?.unit ?? unit ?? '1'
  // The wipe index is a difference from a baseline, expressed in counts.
  const negative = typeof value.v === 'number' && value.v < 0 && (unsignedUnits.has(measureUnit) || isAnnotation(measureUnit)) && def?.id !== M.stoolWipeIndex
  const reading = negative ? { v: null, reason: 'negative value is not a measurement' } :
    placeholder ? { ...value, v: null } : value
  const formatted = formatMetricValue({ unit: measureUnit, kind: effective }, reading)
  if (def?.id === M.lifetimeStoolLength && typeof reading.v === 'number') {
    // A broad lifetime interval supports whole metres. Keep sub-metre
    // resolution when formatting a small subtotal and its interval.
    const { lo, hi } = reading
    const span = lo === undefined || hi === undefined ? 0 : hi - lo
    const digits = span > 0 ? Math.max(0, Math.min(2, -Math.floor(Math.log10(span)))) : 0
    const metres = (v: number) => fmtNumber(v, digits)
    formatted.text = metres(reading.v)
    if (lo !== undefined && hi !== undefined) formatted.band = metres(lo) + ' to ' + metres(hi) + ' m'
  }
  return {
    ...formatted,
    unit: def?.valueType === 'class' || typeof value.v === 'string' || isAnnotation(formatted.unit) ? '' : formatted.unit,
    reason: readableReason(formatted.reason),
    text: formatted.unavailable ? missing : formatted.text,
    kind: effective,
    source: value.src ?? null,
  }
}
