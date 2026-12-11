/**
 * Hand-written fixture sessions for the compiler, the solvers and the UI.
 *
 * Entirely synthetic: no real ids, names or readings. Three sessions cover the main
 * replay paths, in the API shape the real account produces (every row but colour at
 * startTime, the three active-time rows with '0' for an absent activity, colour as a series
 * inside the visit):
 *
 *  1. a standing void with measured flow (420 mL);
 *  2. a seated combined session: a urination with no volume or flow (the device reports
 *     neither in a visit with stool, F1), then a Bristol 4 medium/medium sinking stool in
 *     2 evacuations with 3 paper uses;
 *  3. Bristol 1 pellets, small, floating, after a long wait for the first evacuation, with
 *     the device's Bristol type.
 *
 * FIXTURE_REGISTRY is a stand-in for the registry built by src/derive, limited to the
 * void-scope and session-scope ids. It exists so this module can be tested alone; the
 * real registry is the source of truth for labels and descriptions; registry-drift.test.ts
 * fails when a label, unit, kind, trendability or citation here drifts from it.
 */
import type {
  DerivedSession,
  MetricDef,
  MetricKind,
  MetricValue,
  StoolRecord,
  VoidRecord,
} from '../contracts/derived.ts'
import type { CompileContext, FlushScript } from '../contracts/script.ts'
import type { DatasetSettings } from '../contracts/settings.ts'
import { DEFAULT_SETTINGS, toDatasetSettings } from '../contracts/settings.ts'
import { M } from '../contracts/metric-ids.ts'
import {
  EXTRUSION_SPEED_CM_S,
  MIN_VALID_VOID_ML,
  STOOL_DENSITY,
  STOOL_DIAMETER_CM,
  STOOL_MASS_G,
  URETHRA_ALPHA,
  exitAreaMm2,
  exitSpeedMS,
} from '../contracts/models.ts'
import { compile } from './compile.ts'

// ---------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------

function def(
  id: string,
  label: string,
  unit: string,
  kind: MetricKind,
  scope: 'void' | 'session',
  formula: string,
  guard: string,
  extra: Partial<MetricDef> = {},
): MetricDef {
  const valueType = extra.valueType ?? 'number'
  return {
    id,
    label,
    unit,
    kind,
    scope,
    valueType,
    trendable: kind !== 'modeled' && valueType === 'number',
    description: `${label}.`,
    formula,
    inputs: [],
    guard,
    ...extra,
  }
}

// Citations copied from src/derive/metrics/citations.ts; registry-drift.test.ts pins them.
const YANG_2014 = {
  text: 'Yang et al. 2014, PNAS, doi:10.1073/pnas.1402289111 (urethral exit area scaling)',
  url: 'https://doi.org/10.1073/pnas.1402289111',
}
const YANG_HU_2017 = {
  text: 'Yang et al. 2017, Soft Matter, doi:10.1039/C6SM02795D (extrusion speed)',
  url: 'https://doi.org/10.1039/C6SM02795D',
}
const ABRAMS_2002 = {
  text: 'Abrams et al. 2002, The standardisation of terminology of lower urinary tract function (International Continence Society), Neurourol Urodyn, doi:10.1002/nau.10052 (flow time and average flow rate definitions)',
  url: 'https://doi.org/10.1002/nau.10052',
}
const BRAY_2016_ADAPTED = {
  text: `Adapted from Bray et al. 2016, Int J Urol, doi:10.1111/iju.13099 (the sqrt(Qmax) on sqrt(V) relation; this project uses a free intercept, no origin observation and its own eligibility cutoff of ${MIN_VALID_VOID_ML} mL)`,
  url: 'https://doi.org/10.1111/iju.13099',
}
const CIE_2004 = { text: 'CIE 15:2004 Colorimetry; sRGB per IEC 61966-2-1 (D65 white)' }
const LEVITT_1972 = {
  text: 'Levitt and Duane 1972, N Engl J Med (floating stools are gas)',
  url: 'https://doi.org/10.1056/NEJM197205042861804',
}
const ROSE_2015 = {
  text: 'Rose et al. 2015, Crit Rev Environ Sci Technol (stool mass anchors)',
  url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4500995',
}

export const FIXTURE_REGISTRY: MetricDef[] = [
  // void scope
  def(M.urineVolume, 'Void volume', 'mL', 'measured', 'void', 'urine.volume', 'present'),
  def(M.urineFlowAvg, 'Average flow', 'mL/s', 'measured', 'void', 'urine.flow.avg', 'present', {
    trendable: false,
    citation: ABRAMS_2002,
  }),
  def(M.urineFlowMax, 'Peak flow', 'mL/s', 'measured', 'void', 'urine.flow.max', 'present', {
    trendable: false,
  }),
  def(M.urineActiveTime, 'Void active time', 's', 'measured', 'void', 'active-time.pee / 1e6', 'present'),
  def(M.urineOsmolality, 'Osmolality estimate', 'mosm/kg', 'measured', 'void', 'urine.osmolality.max-estimate', 'present'),
  def(M.urineColorBStar, 'Colour yellowness (b*)', '1', 'derived', 'void', 'hex to CIELAB, take b*', 'colour present', {
    citation: CIE_2004,
  }),
  def(M.urineFlowTime, 'Flow time', 's', 'derived', 'void', '$T_Q = V / Q_{avg}$', 'flow available, V > 0', {
    citation: ABRAMS_2002,
  }),
  def(M.urineShapeFactor, 'Flow shape factor', '1', 'derived', 'void', '$S = Q_{avg} / Q_{max}$', 'flow available and 0 < S <= 1'),
  def(M.urineIntermittency, 'Flow intermittency proxy', '1', 'derived', 'void', '$1 - T_Q / T_{active}$', 'flow and active time available'),
  def(M.urineFitEligible, 'Eligible for personal flow fit', '1', 'derived', 'void', '1 when flow available and V >= 150 mL, else 0', 'always', {
    trendable: false,
    citation: BRAY_2016_ADAPTED,
  }),
  def(M.urineQmaxResidualZ, 'Volume-corrected peak flow (z)', '1', 'derived', 'void', 'residual of the personal fit in SD units', 'fit exists and void is eligible', {
    citation: BRAY_2016_ADAPTED,
  }),
  def(M.urineExitVelocityPeak, 'Exit speed at peak (modeled)', 'm/s', 'modeled', 'void', '$Q_{max} / A_{eff}$, band over alpha', 'flow available', {
    citation: YANG_2014,
  }),
  def(M.urineExitVelocityMean, 'Mean exit speed (modeled)', 'm/s', 'modeled', 'void', '$Q_{avg} / A_{eff}$, band over alpha', 'flow available', {
    citation: YANG_2014,
  }),

  // session scope
  def(M.sessionDuration, 'Session duration', 's', 'measured', 'session', 'vendor total session time, else end minus start', 'always'),
  def(M.throneGutHealth, 'Gut health score', '1', 'measured', 'session', 'scores.gutHealthScore', 'present'),
  def(M.throneHydration, 'Hydration score', '1', 'measured', 'session', 'scores.hydrationScore', 'present'),
  def(M.throneBathroomHabits, 'Bathroom habits score', '1', 'measured', 'session', 'scores.bathroomHabitsScore', 'present'),
  def(M.stoolBristol, 'Bristol type', '{type}', 'measured', 'session', 'chosen Bristol type', 'stool present'),
  def(M.stoolBuoyancy, 'Buoyancy', '{class}', 'measured', 'session', 'poo.buoyancy', 'present', {
    valueType: 'class',
    citation: LEVITT_1972,
  }),
  def(M.stoolDiameterClass, 'Diameter class', '{class}', 'measured', 'session', 'poo.diameter', 'present', {
    valueType: 'class',
  }),
  def(M.stoolVolumeClass, 'Volume class', '{class}', 'measured', 'session', 'poo.volume', 'present', {
    valueType: 'class',
  }),
  def(M.stoolTimeToFirst, 'Time to first movement', 's', 'measured', 'session', 'time to first evacuation', 'present'),
  def(M.stoolActiveEvacuationTime, 'Active evacuation time', 's', 'measured', 'session', 'first to last movement', 'present'),
  def(M.stoolWrapUpTime, 'Wrap-up time', 's', 'measured', 'session', 'last movement to end', 'present'),
  def(M.stoolEvacuations, 'Evacuations', '{evacuation}', 'measured', 'session', 'number of evacuations', 'present'),
  def(M.stoolTpWads, 'Toilet paper uses', '{wad}', 'measured', 'session', 'toilet paper uses', 'present'),
  def(M.stoolActiveTime, 'Stool active time', 's', 'measured', 'session', 'active-time.poo / 1e6', 'present'),
  def(M.dwellRatio, 'Dwell ratio', '1', 'derived', 'session', '$1 - T_{active} / T_{total}$', 'both present, total > 0'),
  def(M.stoolTimeToFirstZ, 'Time to first movement (robust z)', '1', 'derived', 'session', 'robust z against the trailing 28 days', 'at least 8 prior values and MAD > 0', {
    trendable: false,
  }),
  def(M.stoolWipeIndex, 'Wipe index', '{wad}', 'derived', 'session', 'wads minus the trailing 90-day median for the same Bristol group', 'at least 5 prior sessions in the group'),
  def(M.stoolMassBand, 'Stool mass band (modeled)', 'g', 'modeled', 'session', 'assumed mass band for the volume class', 'volume class present', {
    valueType: 'class',
    citation: ROSE_2015,
  }),
  def(M.stoolExtrusionSpeed, 'Extrusion speed (modeled)', 'cm/s', 'modeled', 'session', 'assumed speed band for the Bristol type', 'Bristol type present', {
    citation: YANG_HU_2017,
  }),
  def(M.stoolLength, 'Stool length (modeled)', 'cm', 'modeled', 'session', '$L = 4V / (\\pi D^2)$', 'volume and diameter class present', {
    citation: ROSE_2015,
  }),
]

// ---------------------------------------------------------------------------------
// Metric values (the subset of docs/METRIC_SPEC.md that needs no dataset history)
// ---------------------------------------------------------------------------------

const NEEDS_HISTORY = 'needs dataset history; not available for a single fixture session'

function value(v: number | string | null, reasonWhenNull: string, extra: Partial<MetricValue> = {}): MetricValue {
  return v === null ? { v: null, reason: reasonWhenNull } : { v, ...extra }
}

type VoidFacts = Omit<VoidRecord, 'key' | 'metrics'>

function voidMetrics(v: VoidFacts, bodyMassKg: number): Record<string, MetricValue> {
  const flow = v.flowAvailable && v.volumeMl !== null && v.qAvgMlS !== null && v.qMaxMlS !== null
  const flowTimeS = flow ? v.volumeMl! / v.qAvgMlS! : null
  const exitSpeed = (q: number | null): MetricValue =>
    !flow || q === null
      ? { v: null, reason: 'flow not available' }
      : {
          v: exitSpeedMS(q, exitAreaMm2(bodyMassKg)),
          lo: exitSpeedMS(q, exitAreaMm2(bodyMassKg, URETHRA_ALPHA.hi)),
          hi: exitSpeedMS(q, exitAreaMm2(bodyMassKg, URETHRA_ALPHA.lo)),
        }
  return {
    [M.urineVolume]: value(v.volumeMl, 'urine.volume not present', { src: 'urine.volume' }),
    [M.urineFlowAvg]: value(v.qAvgMlS, 'urine.flow.avg not present', { src: 'urine.flow.avg' }),
    [M.urineFlowMax]: value(v.qMaxMlS, 'urine.flow.max not present', { src: 'urine.flow.max' }),
    [M.urineActiveTime]: value(v.activeS, 'active-time.pee not present', { src: 'active-time.pee' }),
    [M.urineOsmolality]: value(v.osmolality, 'osmolality not present', {
      src: 'urine.osmolality.max-estimate',
    }),
    [M.urineColorBStar]: { v: null, reason: 'not computed for fixture sessions' },
    [M.urineFlowTime]: value(flowTimeS, 'flow not available'),
    [M.urineShapeFactor]: value(flow ? v.qAvgMlS! / v.qMaxMlS! : null, 'flow not available'),
    [M.urineIntermittency]: value(
      flowTimeS !== null && v.activeS !== null && v.activeS > 0
        ? Math.max(0, 1 - flowTimeS / v.activeS)
        : null,
      'flow or active time not available',
    ),
    [M.urineFitEligible]: { v: flow && v.volumeMl! >= MIN_VALID_VOID_ML ? 1 : 0 },
    [M.urineQmaxResidualZ]: { v: null, reason: NEEDS_HISTORY },
    [M.urineExitVelocityPeak]: exitSpeed(v.qMaxMlS),
    [M.urineExitVelocityMean]: exitSpeed(v.qAvgMlS),
  }
}

function makeVoid(sessionId: string, facts: VoidFacts, bodyMassKg: number): VoidRecord {
  return { ...facts, key: `${sessionId}#v${facts.index}`, metrics: voidMetrics(facts, bodyMassKg) }
}

interface SessionFacts {
  durationS: number
  totalSessionS: number | null
  scores: DerivedSession['scores']
  stool: StoolRecord | null
  /** active-time.total in seconds, when the device produced it */
  activeTotalS: number | null
}

function stoolLength(stool: StoolRecord): MetricValue {
  if (stool.volume === null || stool.diameter === null) {
    return { v: null, reason: 'volume or diameter class not present' }
  }
  if (stool.bristol !== null && stool.bristol >= 6) {
    return { v: null, reason: 'not modeled for loose stool (Bristol 6 to 7)' }
  }
  const mass = STOOL_MASS_G[stool.volume]
  const d = STOOL_DIAMETER_CM[stool.diameter].mid
  const perGram = 4 / (STOOL_DENSITY[stool.buoyancy ?? 'mixed'] * Math.PI * d * d)
  return { v: mass.mid * perGram, lo: mass.lo * perGram, hi: mass.hi * perGram }
}

/**
 * The input derive would name for the chosen Bristol type (normalise.ts bristolFact:
 * scores.bristolStoolScale, then user-input.bss, then bss). A fixture's bristolSource must
 * match the rows it carries, so its provenance is one derive could produce.
 */
function bristolSrc(stool: StoolRecord | null): Partial<MetricValue> {
  switch (stool?.bristolSource) {
    case 'score': return { src: 'scores.bristolStoolScale' }
    case 'user': return { src: 'user-input.bss' }
    case 'device': return { src: 'bss' }
    default: return {}
  }
}

function sessionMetrics(s: SessionFacts): Record<string, MetricValue> {
  const stool = s.stool
  const noStool = 'no stool in this session'
  const total = s.totalSessionS ?? s.durationS
  const speed = stool?.bristol == null ? undefined : EXTRUSION_SPEED_CM_S[stool.bristol]
  const mass = stool?.volume == null ? undefined : STOOL_MASS_G[stool.volume]
  return {
    [M.sessionDuration]:
      s.totalSessionS !== null
        ? { v: s.totalSessionS, src: 'bathroomHabits.totalSessionTimeS' }
        : { v: s.durationS, kind: 'derived', src: 'endTime-startTime' },
    [M.throneGutHealth]: value(s.scores.gutHealthScore ?? null, 'score not present'),
    [M.throneHydration]: value(s.scores.hydrationScore ?? null, 'score not present'),
    [M.throneBathroomHabits]: value(s.scores.bathroomHabitsScore ?? null, 'score not present'),
    [M.stoolBristol]: value(stool?.bristol ?? null, noStool, bristolSrc(stool)),
    [M.stoolBuoyancy]: value(stool?.buoyancy ?? null, noStool, { src: 'poo.buoyancy' }),
    [M.stoolDiameterClass]: value(stool?.diameter ?? null, noStool, { src: 'poo.diameter' }),
    [M.stoolVolumeClass]: value(stool?.volume ?? null, noStool, { src: 'poo.volume' }),
    [M.stoolTimeToFirst]: value(stool?.timeToFirstS ?? null, noStool, {
      src: 'bathroomHabits.timeToFirstEvacuationS',
    }),
    [M.stoolActiveEvacuationTime]: value(stool?.activeEvacuationS ?? null, noStool, {
      src: 'bathroomHabits.activeEvacuationTimeS',
    }),
    [M.stoolWrapUpTime]: value(stool?.wrapUpS ?? null, noStool, { src: 'bathroomHabits.wrapUpTimeS' }),
    [M.stoolEvacuations]: value(stool?.evacuations ?? null, noStool, {
      src: 'bathroomHabits.numberOfEvacuations',
    }),
    [M.stoolTpWads]: value(stool?.tpWads ?? null, noStool, { src: 'bathroomHabits.totalTpWads' }),
    [M.stoolActiveTime]: value(stool?.activeS ?? null, noStool, { src: 'active-time.poo' }),
    [M.dwellRatio]: value(
      s.activeTotalS !== null && total > 0 ? Math.min(1, Math.max(0, 1 - s.activeTotalS / total)) : null,
      'active time or total time not present',
    ),
    [M.stoolTimeToFirstZ]: { v: null, reason: NEEDS_HISTORY },
    [M.stoolWipeIndex]: { v: null, reason: NEEDS_HISTORY },
    [M.stoolMassBand]:
      stool?.volume == null || mass === undefined
        ? { v: null, reason: 'volume class not present' }
        : { v: stool.volume, lo: mass.lo, hi: mass.hi },
    [M.stoolExtrusionSpeed]:
      speed === undefined
        ? { v: null, reason: 'Bristol type not present' }
        : { v: speed.mid, lo: speed.lo, hi: speed.hi },
    [M.stoolLength]: stool === null ? { v: null, reason: noStool } : stoolLength(stool),
  }
}

// ---------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------

/** Default settings (80 kg, 15 cm drop, posture 'auto', UTC). */
export const FIXTURE_SETTINGS: DatasetSettings = toDatasetSettings(DEFAULT_SETTINGS)

const BODY_MASS_KG = FIXTURE_SETTINGS.bodyMassKg

function row(series: string, timestamp: string, v: string): { series: string; timestamp: string; value: string } {
  return { series, timestamp, value: v }
}

/** A within-void colour series (F3): `n` rows of one colour, one second apart from `firstIso`. */
function colourRows(firstIso: string, n: number, hex: string): Array<{ series: string; timestamp: string; value: string }> {
  const first = Date.parse(firstIso)
  return Array.from({ length: n }, (_, k) => row('urine.color.avg', new Date(first + k * 1000).toISOString(), hex))
}

/** 1. Standing void with measured flow: 420 mL at 14 mL/s average, 22.4 mL/s peak, so T = 30 s. */
function standingVoid(): DerivedSession {
  const id = 'fixture-standing-void'
  const start = '2026-03-02T07:14:05Z'
  const facts: SessionFacts = {
    durationS: 62,
    totalSessionS: null,
    scores: { hydrationScore: 72 },
    stool: null,
    activeTotalS: 31.5,
  }
  return {
    id,
    start,
    end: '2026-03-02T07:15:07Z',
    localDay: '2026-03-02',
    localHour: 7 + 14 / 60 + 5 / 3600,
    durationS: facts.durationS,
    totalSessionS: facts.totalSessionS,
    type: 'THRONE_DEVICE',
    hasStool: false,
    hasUrination: true,
    tags: [],
    night: false,
    voids: [
      makeVoid(
        id,
        {
          index: 0,
          t: null,
          volumeMl: 420,
          qAvgMlS: 14,
          qMaxMlS: 22.4,
          activeS: 31.5,
          osmolality: 540,
          colorHex: '#e3cf63',
          flowAvailable: true,
          avgFlowAvailable: true,
        },
        BODY_MASS_KG,
      ),
    ],
    stool: facts.stool,
    scores: facts.scores,
    insights: {},
    metrics: sessionMetrics(facts),
    lateUpdate: false,
    updated: '2026-03-02T07:16:00Z',
    rawSeries: {
      'urine.volume': [row('urine.volume', start, '420')],
      'urine.flow.avg': [row('urine.flow.avg', start, '14')],
      'urine.flow.max': [row('urine.flow.max', start, '22.4')],
      'active-time.pee': [row('active-time.pee', start, '31500000')],
      'active-time.poo': [row('active-time.poo', start, '0')],
      'active-time.total': [row('active-time.total', start, '31500000')],
      'urine.osmolality.max-estimate': [row('urine.osmolality.max-estimate', start, '540')],
      'urine.color.avg': colourRows('2026-03-02T07:14:12.250Z', 24, '#e3cf63'),
      hydration: [row('hydration', start, '72')],
    },
  }
}

/**
 * 2. Seated combined session. The urination has an active time, osmolality and colour but no
 * volume and no flow: the real account never reports them in a visit with stool (F1), so
 * the replay draws the urination as a modeled stream (default flow over the measured active
 * time) with its measured colour. The stool timing is fully measured.
 */
function seatedCombined(): DerivedSession {
  const id = 'fixture-seated-combined'
  const start = '2026-03-03T06:48:20Z'
  const stool: StoolRecord = {
    bristol: 4,
    bristolSource: 'score',
    buoyancy: 'sinking',
    diameter: 'medium',
    volume: 'medium',
    activeS: 14.2,
    evacuations: 2,
    timeToFirstS: 48,
    activeEvacuationS: 36,
    wrapUpS: 96,
    tpWads: 3,
    userFeatures: [],
    userSymptoms: [],
  }
  const facts: SessionFacts = {
    durationS: 188,
    totalSessionS: 185,
    scores: { bristolStoolScale: 4, gutHealthScore: 81, bathroomHabitsScore: 3, hydrationScore: 64 },
    stool,
    activeTotalS: 35.7,
  }
  return {
    id,
    start,
    end: '2026-03-03T06:51:28Z',
    localDay: '2026-03-03',
    localHour: 6 + 48 / 60 + 20 / 3600,
    durationS: facts.durationS,
    totalSessionS: facts.totalSessionS,
    type: 'THRONE_DEVICE',
    hasStool: true,
    hasUrination: true,
    tags: [],
    night: true,
    voids: [
      makeVoid(
        id,
        {
          index: 0,
          t: null,
          volumeMl: null,
          qAvgMlS: null,
          qMaxMlS: null,
          activeS: 21.5,
          osmolality: 610,
          colorHex: '#d9bf4f',
          flowAvailable: false,
          avgFlowAvailable: false,
        },
        BODY_MASS_KG,
      ),
    ],
    stool,
    scores: facts.scores,
    insights: {},
    metrics: sessionMetrics(facts),
    lateUpdate: false,
    updated: '2026-03-03T06:53:00Z',
    rawSeries: {
      'active-time.pee': [row('active-time.pee', start, '21500000')],
      'active-time.poo': [row('active-time.poo', start, '14200000')],
      'active-time.total': [row('active-time.total', start, '35700000')],
      'urine.osmolality.max-estimate': [row('urine.osmolality.max-estimate', start, '610')],
      'urine.color.avg': colourRows('2026-03-03T06:48:31.500Z', 20, '#d9bf4f'),
      hydration: [row('hydration', start, '64')],
      bss: [row('bss', start, '4')],
      'poo.buoyancy': [row('poo.buoyancy', start, 'sinking')],
      'poo.diameter': [row('poo.diameter', start, 'medium')],
      'poo.volume': [row('poo.volume', start, 'medium')],
    },
  }
}

/**
 * 3. Bristol 1 pellets, small, floating, after a wait of more than five minutes. The
 * modeled column would take about 100 s at the central speed, so the 20 s cap applies. The
 * Bristol type comes from the vendor score, which derive prefers over the device's bss row
 * (normalise.ts bristolFact); the two agree, as on the real account, which sends no
 * user-input.bss (F10).
 */
function pelletsFloating(): DerivedSession {
  const id = 'fixture-pellets-floating'
  const start = '2026-03-04T19:02:10Z'
  const stool: StoolRecord = {
    bristol: 1,
    bristolSource: 'score',
    buoyancy: 'floating',
    diameter: 'small',
    volume: 'small',
    activeS: 22,
    evacuations: 1,
    timeToFirstS: 312,
    activeEvacuationS: 0,
    wrapUpS: 40,
    tpWads: 2,
    userFeatures: [],
    userSymptoms: [],
  }
  const facts: SessionFacts = {
    durationS: 375,
    totalSessionS: 372,
    scores: { bristolStoolScale: 1, gutHealthScore: 58, bathroomHabitsScore: 2 },
    stool,
    activeTotalS: 22,
  }
  return {
    id,
    start,
    end: '2026-03-04T19:08:25Z',
    localDay: '2026-03-04',
    localHour: 19 + 2 / 60 + 10 / 3600,
    durationS: facts.durationS,
    totalSessionS: facts.totalSessionS,
    type: 'THRONE_DEVICE',
    hasStool: true,
    hasUrination: false,
    tags: [],
    night: false,
    voids: [],
    stool,
    scores: facts.scores,
    insights: {},
    metrics: sessionMetrics(facts),
    lateUpdate: false,
    updated: '2026-03-04T19:10:00Z',
    rawSeries: {
      bss: [row('bss', start, '1')],
      'poo.buoyancy': [row('poo.buoyancy', start, 'floating')],
      'poo.diameter': [row('poo.diameter', start, 'small')],
      'poo.volume': [row('poo.volume', start, 'small')],
      'active-time.pee': [row('active-time.pee', start, '0')],
      'active-time.poo': [row('active-time.poo', start, '22000000')],
      'active-time.total': [row('active-time.total', start, '22000000')],
    },
  }
}

export const FIXTURE_SESSIONS: DerivedSession[] = [standingVoid(), seatedCombined(), pelletsFloating()]

/** Compile context for the fixtures. `demo` is true: this is synthetic data. */
export const FIXTURE_CONTEXT: CompileContext = {
  settings: FIXTURE_SETTINGS,
  registry: FIXTURE_REGISTRY,
  demo: true,
}

/** FIXTURE_SESSIONS compiled with FIXTURE_CONTEXT, in the same order. */
export const FIXTURE_SCRIPTS: FlushScript[] = FIXTURE_SESSIONS.map((session) =>
  compile(session, FIXTURE_CONTEXT),
)
