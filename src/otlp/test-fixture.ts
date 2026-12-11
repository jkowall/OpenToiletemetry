import type { DerivedDataset, DerivedSession, MetricDef, VoidRecord } from '../contracts/derived.ts'

export const SESSION_IDS = ['sess-alpha-0001', 'sess-bravo-0002']

const def = (id: string, unit: string, kind: MetricDef['kind'], scope: MetricDef['scope'], valueType: 'number' | 'class' = 'number'): MetricDef => ({
  id, label: id, unit, kind, scope, valueType, trendable: false, description: `desc ${id}`, formula: '', inputs: [], guard: '',
})

const registry: MetricDef[] = [
  def('urine.volume', 'mL', 'measured', 'void'),
  def('urine.flow.max', 'mL/s', 'measured', 'void'),
  def('urine.exit_velocity.peak', 'm/s', 'modeled', 'void'),
  def('session.duration', 's', 'derived', 'session'),
  def('stool.bristol', '{class}', 'measured', 'session'),
  def('stool.time_to_first', 's', 'measured', 'session'),
  def('stool.buoyancy', '{class}', 'measured', 'session', 'class'),
  def('toilet.dwell.ratio', '1', 'derived', 'session'),
  def('toilet.day.session_count', '{session}', 'derived', 'day'),
]

const voidRec = (sid: string, index: number, vol: number | null, t: string | null): VoidRecord => ({
  key: `${sid}#v${index}`, index, t, volumeMl: vol, qAvgMlS: null, qMaxMlS: null, activeS: null, osmolality: null, colorHex: null, flowAvailable: false, avgFlowAvailable: false,
  metrics: {
    'urine.volume': vol === null ? { v: null, reason: 'missing' } : { v: vol },
    'urine.flow.max': { v: 12.5 },
    'urine.exit_velocity.peak': { v: 3.2, lo: 2, hi: 4 },
  },
})

const session = (id: string, start: string, hasStool: boolean, voids: VoidRecord[]): DerivedSession => ({
  id, start, end: start, localDay: start.slice(0, 10), localHour: 8, durationS: 120, totalSessionS: null, type: 'THRONE_DEVICE',
  hasStool, hasUrination: voids.length > 0, tags: ['free text tag'], night: false, voids,
  stool: hasStool ? { bristol: 4, bristolSource: 'device', buoyancy: 'sinking', diameter: null, volume: null, activeS: null, evacuations: null, timeToFirstS: 30, activeEvacuationS: null, wrapUpS: null, tpWads: null, userFeatures: [], userSymptoms: [] } : null,
  scores: {} as DerivedSession['scores'], insights: {}, lateUpdate: false, updated: start, rawSeries: {},
  metrics: {
    'session.duration': { v: 120, kind: 'measured' },
    'toilet.dwell.ratio': { v: 0.75 },
    'stool.bristol': hasStool ? { v: 4 } : { v: null, reason: 'no stool' },
    'stool.time_to_first': hasStool ? { v: 30 } : { v: null, reason: 'no stool' },
    'stool.buoyancy': { v: 'sinking' },
    'unknown.metric': { v: 1 },
  },
})

export function makeDataset(over: Partial<DerivedDataset> = {}): DerivedDataset {
  const [a, b] = SESSION_IDS as [string, string]
  return {
    schemaVersion: 1, generatedAt: '2026-01-03T00:00:00Z', demo: true,
    settings: { timezone: 'UTC', bodyMassKg: 80, posture: 'auto', dropHeightCm: 15, sleepWindow: { start: '23:00', end: '07:00' }, skin: 'cutaway' },
    registry,
    sessions: [
      session(a, '2026-01-01T08:00:00Z', false, [voidRec(a, 0, 250, null), voidRec(a, 1, 120.5, '2026-01-01T08:01:00Z')]),
      session(b, '2026-01-02T09:30:00Z', true, [voidRec(b, 0, null, null)]),
    ],
    days: [
      { day: '2026-01-01', sessionCount: 1, voidCount: 2, stoolCount: 0, coverageOk: true, inGap: false, metrics: { 'toilet.day.session_count': { v: 1 } } },
      { day: '2026-01-02', sessionCount: 1, voidCount: 1, stoolCount: 1, coverageOk: true, inGap: false, metrics: { 'toilet.day.session_count': { v: 1 } } },
    ],
    baselines: {}, qmaxFit: null, lifetime: { 'urine.lifetime.volume': { v: 999 } }, epochs: [],
    coverage: { firstDay: '2026-01-01', lastDay: '2026-01-02', daysWithSessions: 2, daysTotal: 2, flowCoverage: null },
    ...over,
  }
}
