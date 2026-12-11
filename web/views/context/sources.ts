import type { ContextBundle } from '../../../src/contracts/context.ts'
import { metricLabel } from './series.ts'

export const connectors = [
  { id: 'openmeteo', name: 'Open-Meteo weather', command: 'opentoiletemetry context openmeteo',
    detail: 'The CLI sends rounded coordinates, the timezone, date range and requested weather fields to archive-api.open-meteo.com and api.open-meteo.com. Temperature and humidity return to the local data folder.' },
  { id: 'applehealth', name: 'Apple Health export', command: 'opentoiletemetry context applehealth <path to export.zip>',
    detail: 'The CLI reads sleep, activity and nutrition records from a local Health export. It writes daily summaries on this computer without contacting Apple.' },
  { id: 'whoop', name: 'WHOOP', command: 'opentoiletemetry context whoop',
    detail: 'The CLI sends an authenticated date-range request to api.prod.whoop.com for recovery, sleep and strain records. OAuth credentials come from the environment.' },
]

const descriptions = new Map(connectors.map(c => [c.id, c]))
const fixtureNames = new Map([['demo-weather', 'Weather fixture'], ['demo-wearable', 'Wearable fixture']])

export function sourceInventory(bundle: ContextBundle | null) {
  const ids = new Map<string, Set<string>>()
  for (const file of bundle?.files ?? []) {
    const metrics = ids.get(file.source) ?? new Set<string>()
    for (const point of file.points) metrics.add(point.metric)
    ids.set(file.source, metrics)
  }
  return [...ids].map(([id, metrics]) => ({
    id, name: descriptions.get(id)?.name ?? fixtureNames.get(id) ?? id, metrics: [...metrics].map(metricLabel).sort(),
    detail: id.startsWith('demo-') ? 'Synthetic fixture supplied by this dashboard.'
      : descriptions.get(id)?.detail ?? 'The local bundle does not describe this source’s upstream service.',
  }))
}
