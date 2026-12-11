/**
 * What-if playground: turns a handful of slider values into a synthetic DerivedSession
 * the flush-script compiler can replay. Nothing here reads or implies real data: the
 * session id, timestamps and settings are fixed placeholders, and the body mass comes
 * from the project defaults, never from the loaded dataset.
 *
 * Pure: no DOM, no clock, no randomness. The same inputs always give the same session.
 */
import type { Buoyancy, DerivedSession, SizeClass, StoolRecord, VoidRecord } from '../../contracts/derived.ts'
import type { Posture } from '../../contracts/script.ts'
import type { DatasetSettings } from '../../contracts/settings.ts'
import { M } from '../../contracts/metric-ids.ts'
import { DEFAULT_SETTINGS, toDatasetSettings } from '../../contracts/settings.ts'

export interface PlaygroundInputs {
  /** 0 means no urination */
  urineMl: number
  qAvgMlS: number
  qMaxMlS: number
  posture: Posture
  dropHeightCm: number
  /** false means no stool */
  stool: boolean
  bristol: number
  size: SizeClass
  buoyancy: Buoyancy
  paperWads: number
}

/** Slider ranges. Wide enough to explore, narrow enough to stay plausible. */
export const LIMITS = {
  urineMl: { min: 0, max: 800, step: 10 },
  qAvgMlS: { min: 2, max: 30, step: 0.5 },
  qMaxMlS: { min: 2, max: 50, step: 0.5 },
  dropHeightCm: { min: 8, max: 25, step: 0.5 },
  bristol: { min: 1, max: 7, step: 1 },
  paperWads: { min: 0, max: 6, step: 1 },
} as const

export const DEFAULT_INPUTS: PlaygroundInputs = {
  urineMl: 300,
  qAvgMlS: 12,
  qMaxMlS: 22,
  posture: 'seated',
  dropHeightCm: 15,
  stool: true,
  bristol: 4,
  size: 'medium',
  buoyancy: 'sinking',
  paperWads: 2,
}

export const PLAYGROUND_SESSION_ID = 'playground-what-if'

/** A fixed, obviously synthetic start; never a real date. */
const START_MS = Date.UTC(2000, 0, 1, 12, 0, 0)

const SIZES: readonly SizeClass[] = ['small', 'medium', 'large']
const BUOYANCIES: readonly Buoyancy[] = ['sinking', 'floating', 'mixed']

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.min(hi, Math.max(lo, n))
}

/** Clamp every field into its range and repair Qmax < Qavg. Never throws. */
export function sanitizeInputs(raw: Partial<PlaygroundInputs>): PlaygroundInputs {
  const d = DEFAULT_INPUTS
  const urineMl = clampNum(raw.urineMl, LIMITS.urineMl.min, LIMITS.urineMl.max, d.urineMl)
  const qAvgMlS = clampNum(raw.qAvgMlS, LIMITS.qAvgMlS.min, LIMITS.qAvgMlS.max, d.qAvgMlS)
  const qMaxMlS = Math.max(qAvgMlS, clampNum(raw.qMaxMlS, LIMITS.qMaxMlS.min, LIMITS.qMaxMlS.max, d.qMaxMlS))
  return {
    urineMl,
    qAvgMlS,
    qMaxMlS,
    posture: raw.posture === 'standing' || raw.posture === 'seated' ? raw.posture : d.posture,
    dropHeightCm: clampNum(raw.dropHeightCm, LIMITS.dropHeightCm.min, LIMITS.dropHeightCm.max, d.dropHeightCm),
    stool: typeof raw.stool === 'boolean' ? raw.stool : d.stool,
    bristol: Math.round(clampNum(raw.bristol, LIMITS.bristol.min, LIMITS.bristol.max, d.bristol)),
    size: SIZES.includes(raw.size as SizeClass) ? (raw.size as SizeClass) : d.size,
    buoyancy: BUOYANCIES.includes(raw.buoyancy as Buoyancy) ? (raw.buoyancy as Buoyancy) : d.buoyancy,
    paperWads: Math.round(clampNum(raw.paperWads, LIMITS.paperWads.min, LIMITS.paperWads.max, d.paperWads)),
  }
}

/** Real seconds of the what-if session's phases. */
export const LEAD_S = 3
const GAP_S = 4
const WRAP_UP_S = 15

/** Synthetic settings: project defaults with the playground's posture and drop height. */
export function playgroundSettings(inputs: PlaygroundInputs, skin?: string): DatasetSettings {
  const base = toDatasetSettings(DEFAULT_SETTINGS)
  return {
    ...base,
    posture: inputs.posture,
    dropHeightCm: inputs.dropHeightCm,
    skin: typeof skin === 'string' && skin ? skin : base.skin,
  }
}

/** The one synthetic session for the given inputs. */
export function buildPlaygroundSession(rawInputs: Partial<PlaygroundInputs>): DerivedSession {
  const inputs = sanitizeInputs(rawInputs)
  const hasUrine = inputs.urineMl > 0
  const flowS = hasUrine ? inputs.urineMl / inputs.qAvgMlS : 0

  const voids: VoidRecord[] = hasUrine
    ? [
        {
          key: `${PLAYGROUND_SESSION_ID}#v0`,
          index: 0,
          // the made-up void starts after the lead-in, so the replay draws the lead-in
          t: new Date(START_MS + LEAD_S * 1000).toISOString(),
          volumeMl: inputs.urineMl,
          qAvgMlS: inputs.qAvgMlS,
          qMaxMlS: inputs.qMaxMlS,
          // no active time: nobody typed one, and a computed value would read as a made-up
          // input (HON-08); without it the curve is one continuous lobe anyway
          activeS: null,
          osmolality: null,
          colorHex: null,
          flowAvailable: true,
          avgFlowAvailable: true,
          metrics: {},
        },
      ]
    : []

  // Stool timings are not inputs: nobody typed them, so they are left null and the replay
  // uses its modeled spacing (labelled modeled), never a computed value that would be shown
  // as a made-up input or contradict what is drawn (HON-08).
  const stool: StoolRecord | null = inputs.stool
    ? {
        bristol: inputs.bristol,
        bristolSource: 'user',
        buoyancy: inputs.buoyancy,
        diameter: inputs.size,
        volume: inputs.size,
        activeS: null,
        // not an input either: the replay draws one evacuation when the count is unknown
        evacuations: null,
        timeToFirstS: null,
        activeEvacuationS: null,
        wrapUpS: null,
        tpWads: inputs.paperWads,
        userFeatures: [],
        userSymptoms: [],
      }
    : null

  // Without stool there is no record to carry paper uses; the replay then has none.
  const stoolS = inputs.stool ? 25 : 0
  const durationS = Math.ceil(LEAD_S + flowS + (inputs.stool ? GAP_S + stoolS + WRAP_UP_S : GAP_S))
  return {
    id: PLAYGROUND_SESSION_ID,
    start: new Date(START_MS).toISOString(),
    end: new Date(START_MS + durationS * 1000).toISOString(),
    localDay: '2000-01-01',
    localHour: 12,
    durationS,
    totalSessionS: null,
    // a what-if of a device visit: drawn as the device's would be (no record-source label);
    // FlushScript.inputSource 'made-up' labels every readout as a typed input instead
    type: 'THRONE_DEVICE',
    hasStool: inputs.stool,
    hasUrination: hasUrine,
    tags: ['what-if'],
    night: false,
    voids,
    stool,
    scores: {},
    insights: {},
    metrics: {},
    lateUpdate: false,
    updated: new Date(START_MS).toISOString(),
    rawSeries: {},
  }
}

/** Short plain-language summary of the inputs, for the canvas label. */
export function describeInputs(raw: Partial<PlaygroundInputs>): string {
  const i = sanitizeInputs(raw)
  const parts: string[] = []
  parts.push(i.urineMl > 0 ? `${i.urineMl} mL at ${i.qAvgMlS} mL/s average, ${i.qMaxMlS} mL/s peak` : 'no urine')
  parts.push(i.stool ? `Bristol type ${i.bristol}, ${i.size}, ${i.buoyancy}` : 'no stool')
  if (i.stool) parts.push(`${i.paperWads} paper wad${i.paperWads === 1 ? '' : 's'}`)
  parts.push(`${i.posture}, drop ${i.dropHeightCm} cm`)
  return parts.join('; ')
}

/** Each playground input and the metric ids whose readouts show it. */
export const INPUT_METRIC_IDS: Readonly<Record<keyof PlaygroundInputs, readonly string[]>> = {
  urineMl: [M.urineVolume],
  qAvgMlS: [M.urineFlowAvg],
  qMaxMlS: [M.urineFlowMax],
  posture: [],
  dropHeightCm: [],
  stool: [],
  bristol: [M.stoolBristol],
  size: [M.stoolDiameterClass, M.stoolVolumeClass],
  buoyancy: [M.stoolBuoyancy],
  paperWads: [M.stoolTpWads],
}

/**
 * Metric ids of the readouts that show an input the user set (HON-08). Readouts of inputs
 * left at their defaults are labelled as defaults, not as values the user typed.
 */
export function typedInputIds(set: Iterable<keyof PlaygroundInputs>): Set<string> {
  const out = new Set<string>()
  for (const k of set) for (const id of INPUT_METRIC_IDS[k] ?? []) out.add(id)
  return out
}

/** Input fields whose values differ between two input sets (a preset or a slider change). */
export function changedInputs(a: Partial<PlaygroundInputs>, b: Partial<PlaygroundInputs>): (keyof PlaygroundInputs)[] {
  const x = sanitizeInputs(a)
  const y = sanitizeInputs(b)
  return (Object.keys(x) as (keyof PlaygroundInputs)[]).filter((k) => x[k] !== y[k])
}
