/** Small hand-built synthetic dataset for tests. Not used by the server. */
import type { DerivedDataset, DerivedSession, MetricDef, VoidRecord } from '../contracts/derived.ts'

export function def(over: Partial<MetricDef> & { id: string }): MetricDef {
  return {
    label: over.id,
    unit: '1',
    kind: 'derived',
    scope: 'day',
    valueType: 'number',
    trendable: true,
    description: 'test metric',
    formula: 'x',
    inputs: [],
    guard: 'always',
    ...over,
  }
}

function voidRec(sessionId: string, index: number, volumeMl: number): VoidRecord {
  return {
    key: `${sessionId}#v${index}`,
    index,
    t: null,
    volumeMl,
    qAvgMlS: 10,
    qMaxMlS: 20,
    activeS: 20,
    osmolality: null,
    colorHex: null,
    flowAvailable: true,
    avgFlowAvailable: true,
    metrics: {
      'urine.volume': { v: volumeMl, kind: 'measured', src: 'urine.volume' },
      'urine.exit_velocity.peak': { v: 3.2, lo: 2.5, hi: 4.1 },
    },
  }
}

function session(id: string, day: string, hour: number, stool: boolean): DerivedSession {
  return {
    id,
    start: `${day}T${String(Math.floor(hour)).padStart(2, '0')}:00:00Z`,
    end: `${day}T${String(Math.floor(hour)).padStart(2, '0')}:05:00Z`,
    localDay: day,
    localHour: hour,
    durationS: 300,
    totalSessionS: stool ? 280 : null,
    type: 'toilet',
    hasStool: stool,
    hasUrination: true,
    tags: [],
    night: hour < 6,
    voids: [voidRec(id, 0, 250)],
    stool: stool
      ? {
          bristol: 4,
          // the score card's type, as on the real account (which sends no user-input.bss, F10)
          bristolSource: 'score',
          buoyancy: 'sinking',
          diameter: 'medium',
          volume: 'medium',
          activeS: 60,
          evacuations: 1,
          timeToFirstS: 40,
          activeEvacuationS: 30,
          wrapUpS: 20,
          tpWads: 3,
          userFeatures: [],
          userSymptoms: [],
        }
      : null,
    scores: { bristolStoolScale: stool ? 4 : null },
    insights: {},
    metrics: {
      'session.duration': { v: 300, kind: 'derived' },
    },
    lateUpdate: false,
    updated: `${day}T${String(Math.floor(hour)).padStart(2, '0')}:06:00Z`,
    rawSeries: { 'urine.volume': [{ series: 'urine.volume', timestamp: `${day}T00:00:00Z`, value: '250' }] },
  }
}

/** 10 days, 2025-03-01 .. 2025-03-10, one or two sessions a day. Daily volume = 1000 + 10 * index. */
export function makeDataset(over: Partial<DerivedDataset> = {}): DerivedDataset {
  const days = Array.from({ length: 10 }, (_, i) => `2025-03-${String(i + 1).padStart(2, '0')}`)
  const sessions: DerivedSession[] = []
  days.forEach((d, i) => {
    sessions.push(session(`sess-${d}-a`, d, 7, i % 2 === 0))
    if (i % 3 === 0) sessions.push(session(`sess-${d}-b`, d, 22, false))
  })
  const registry: MetricDef[] = [
    def({ id: 'urine.day.volume', label: 'Daily urine volume', unit: 'mL', kind: 'derived', scope: 'day' }),
    def({ id: 'urine.volume', label: 'Void volume', unit: 'mL', kind: 'measured', scope: 'void' }),
    def({ id: 'urine.exit_velocity.peak', label: 'Peak exit velocity', unit: 'm/s', kind: 'modeled', scope: 'void', trendable: false }),
    // As in the registry and docs/METRIC_SPEC.md: derived, day scope, trendable.
    def({ id: 'urine.day.qmax_at_300', label: 'Peak flow at 300 mL', unit: 'mL/s', kind: 'derived', scope: 'day', trendable: true }),
    def({ id: 'session.duration', label: 'Session duration', unit: 's', kind: 'measured', scope: 'session' }),
    def({ id: 'stool.buoyancy', label: 'Buoyancy', unit: '{class}', kind: 'measured', scope: 'session', valueType: 'class', trendable: false }),
    def({ id: 'urine.lifetime.volume', label: 'Lifetime urine volume', unit: 'mL', kind: 'derived', scope: 'lifetime', trendable: false }),
  ]
  return {
    schemaVersion: 1,
    generatedAt: '2025-03-11T00:00:00Z',
    demo: false,
    settings: {
      timezone: 'UTC',
      bodyMassKg: 80,
      posture: 'auto',
      dropHeightCm: 15,
      sleepWindow: { start: '23:00', end: '07:00' },
      skin: 'cutaway',
    },
    registry,
    sessions,
    days: days.map((d, i) => ({
      day: d,
      sessionCount: 1,
      voidCount: 1,
      stoolCount: i % 2 === 0 ? 1 : 0,
      coverageOk: true,
      inGap: false,
      metrics: { 'urine.day.volume': { v: 1000 + 10 * i } },
    })),
    baselines: {
      'urine.day.volume': days.map((d, i) => ({
        day: d,
        value: 1000 + 10 * i,
        median: i >= 7 ? 1030 : null,
        mad: i >= 7 ? 20 : null,
        n: i,
      })),
    },
    qmaxFit: {
      n: 12,
      b0: 1.1,
      b1: 0.2,
      residualSd: 0.3,
      qmaxAt300: { v: 21.5, lo: 19, hi: 24 },
      volumeRange: [80, 520],
    },
    lifetime: { 'urine.lifetime.volume': { v: 10450 } },
    epochs: [],
    coverage: { firstDay: days[0] ?? null, lastDay: days[9] ?? null, daysWithSessions: 10, daysTotal: 10, flowCoverage: 1 },
    ...over,
  }
}
