import type { ContextBundle, ContextFile } from '../../../src/contracts/context.ts'
import type { DerivedDataset, MetricDef, MetricKind } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { alignDays, contextUnitText, dailyContext, localDay, pairDays, type ContextMetric, type DayRow } from '#source/ui-core/lib/context.ts'
import { defaultDigits, effectiveKind, fmtNumber, fmtUnit, OSMOLALITY_UNIT_HEDGED, parseDay } from '#source/ui-core/lib/format.ts'

const labels = new Map(Object.entries({
  'weather.temperature': 'Outdoor temperature',
  'weather.apparent_temperature': 'Apparent temperature',
  'weather.humidity': 'Relative humidity',
  'weather.dew_point': 'Dew point',
  'weather.day.temperature.max': 'Daily high temperature',
  'weather.day.temperature.min': 'Daily low temperature',
  'weather.day.apparent_temperature.max': 'Daily high apparent temperature',
  'weather.day.humidity.mean': 'Daily mean humidity',
  'body.sleep.duration': 'Sleep duration',
  'activity.steps': 'Steps',
  'activity.energy.active': 'Active energy',
  'body.heart_rate.resting': 'Resting heart rate',
  'body.mass': 'Body mass',
  'nutrition.water': 'Dietary water',
  'nutrition.caffeine': 'Caffeine',
  'nutrition.fiber': 'Dietary fiber',
  'nutrition.alcohol': 'Alcohol',
  'whoop.recovery.score': 'WHOOP recovery score',
  'whoop.hrv.rmssd': 'Heart rate variability (RMSSD)',
  'whoop.resting_heart_rate': 'Resting heart rate',
  'whoop.sleep.duration': 'Sleep duration',
  'whoop.sleep.performance': 'Sleep performance',
  'whoop.strain.day': 'Day strain',
  'whoop.workout.strain': 'Workout strain',
}))

export const metricLabel = (id: string): string => labels.get(id) ?? id

export function contextZone(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 && localDay(0, raw) ? raw : null
}

export interface SourceSeries extends ContextMetric {
  key: string
  label: string
  source: string
}

export function contextSeries(bundle: ContextBundle, timeZone: string): SourceSeries[] {
  // The shared aggregator keys by metric id. Partition by source and unit first so
  // simultaneous step counts from two wearables cannot be added to one another.
  const partitions = new Map<string, ContextFile>()
  for (const file of bundle.files) {
    for (const point of file.points) {
      const key = JSON.stringify([file.source, point.unit])
      let group = partitions.get(key)
      if (!group) {
        group = { ...file, points: [] }
        partitions.set(key, group)
      }
      group.points.push(point)
    }
  }
  return [...partitions.values()].flatMap(file =>
    dailyContext({ schemaVersion: 1, files: [file] }, timeZone).map(metric => ({
      ...metric,
      source: file.source,
      key: JSON.stringify([file.source, metric.id, metric.unit]),
      label: metricLabel(metric.id),
    })),
  )
}

export interface SignalRow extends DayRow {
  date: Date
  toiletKind: MetricKind | null
  contextReason: string | null
}

export function compareDays(dataset: Pick<DerivedDataset, 'days'>, toilet: MetricDef, context: SourceSeries) {
  const aligned = alignDays(dataset, toilet.id, context.days)
  const rows = aligned.flatMap((row, i): SignalRow[] => {
    const date = parseDay(row.day)
    if (!date) return []
    const value = dataset.days[i]?.metrics[toilet.id]
    const finite = row.context !== null && Number.isFinite(row.context)
    return [{
      ...row, date, context: finite ? row.context : null,
      contextReason: finite ? null : row.context === null ? 'No source reading that day.' : 'Daily aggregate exceeds the numeric range.',
      toiletKind: row.toilet === null ? null : effectiveKind(toilet, value),
      toiletReason: value?.v === null && value.reason ? value.reason : row.toiletReason,
    }]
  }).sort((a, b) => a.date.getTime() - b.date.getTime())
  const { pairs, excludedCoverage } = pairDays(rows)
  return { rows, pairs, excludedCoverage }
}

export function toiletUnit(def: MetricDef): string {
  return def.id === M.dayOsmolalityMedian ? OSMOLALITY_UNIT_HEDGED : fmtUnit(def.unit)
}

export function signalText(row: SignalRow, field: 'toilet' | 'context', def: MetricDef, series: SourceSeries): string {
  const value = row[field]
  if (value === null) return (field === 'toilet' ? row.toiletReason : row.contextReason) || 'No value that day.'
  const unit = field === 'toilet' ? toiletUnit(def) : contextUnitText(series.unit)
  const digits = defaultDigits(field === 'toilet' ? def.unit : series.unit, value)
  const kind = field === 'toilet' ? row.toiletKind : 'derived'
  return [fmtNumber(value, digits), unit, '(' + kind + ')'].filter(Boolean).join(' ')
}
