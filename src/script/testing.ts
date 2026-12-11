/**
 * Test support for the compiler: terse builders for DerivedSession records and a seeded
 * generator of random-but-plausible sessions. Synthetic data only. Not part of the
 * public entry point.
 */
import type { Buoyancy, DerivedSession, SizeClass, StoolRecord, VoidRecord } from '../contracts/derived.ts'
import type { Rng } from '../contracts/emission.ts'
import type { CompileContext } from '../contracts/script.ts'
import {
  DEFAULT_MODELED_FLOW_TIME_S,
  EXPECTED_ACTIVE_FLOW_RATIO,
  UNMEASURED_VOID_CAPTION_S,
} from './constants.ts'
import { FIXTURE_REGISTRY, FIXTURE_SETTINGS } from './fixtures.ts'

export const TEST_START = '2026-05-01T12:00:00Z'

export function makeContext(overrides: Partial<CompileContext['settings']> = {}): CompileContext {
  return {
    settings: { ...FIXTURE_SETTINGS, ...overrides },
    registry: FIXTURE_REGISTRY,
    demo: true,
  }
}

/** A void with no metric values, so the compiler exercises its record-field fallbacks. */
export function makeVoid(overrides: Partial<VoidRecord> = {}): VoidRecord {
  const index = overrides.index ?? 0
  const base: VoidRecord = {
    key: `test#v${index}`,
    index,
    t: null,
    volumeMl: 300,
    qAvgMlS: 12,
    qMaxMlS: 20,
    activeS: 25,
    osmolality: null,
    colorHex: '#e0c860',
    flowAvailable: true,
    avgFlowAvailable: true,
    metrics: {},
  }
  const v = { ...base, ...overrides }
  // unless a test sets it, the average flag follows derive's rule for the values given:
  // the pair, or a positive average with no peak
  if (overrides.avgFlowAvailable === undefined) {
    v.avgFlowAvailable = v.flowAvailable || (v.qMaxMlS === null && v.qAvgMlS !== null && v.qAvgMlS > 0)
  }
  return v
}

export function makeStool(overrides: Partial<StoolRecord> = {}): StoolRecord {
  return {
    bristol: 4,
    bristolSource: 'device',
    buoyancy: 'sinking',
    diameter: 'medium',
    volume: 'medium',
    activeS: 10,
    evacuations: 1,
    timeToFirstS: 30,
    activeEvacuationS: 0,
    wrapUpS: 60,
    tpWads: 2,
    userFeatures: [],
    userSymptoms: [],
    ...overrides,
  }
}

export function makeSession(overrides: Partial<DerivedSession> = {}): DerivedSession {
  const voids = overrides.voids ?? []
  const stool = overrides.stool ?? null
  // An explicit null is kept: it is the contract's "end time unusable, length unknown".
  const durationS = overrides.durationS === undefined ? 180 : overrides.durationS
  return {
    id: 'test-session',
    start: TEST_START,
    end: new Date(
      Date.parse(TEST_START) + (durationS !== null && Number.isFinite(durationS) ? durationS : 0) * 1000,
    ).toISOString(),
    localDay: '2026-05-01',
    localHour: 12,
    durationS,
    totalSessionS: null,
    type: 'THRONE_DEVICE',
    hasStool: stool !== null,
    hasUrination: voids.length > 0,
    tags: [],
    night: false,
    voids,
    stool,
    scores: {},
    insights: {},
    metrics: {},
    lateUpdate: false,
    updated: TEST_START,
    rawSeries: {},
    ...overrides,
  }
}

// ---------------------------------------------------------------------------------
// Random plausible sessions
// ---------------------------------------------------------------------------------

function between(rng: Rng, lo: number, hi: number): number {
  return lo + (hi - lo) * rng.next()
}

function int(rng: Rng, lo: number, hi: number): number {
  return lo + Math.floor(rng.next() * (hi - lo + 1))
}

function chance(rng: Rng, p: number): boolean {
  return rng.next() < p
}

function pick<T>(rng: Rng, options: readonly T[]): T {
  return options[Math.min(options.length - 1, Math.floor(rng.next() * options.length))]!
}

const SIZES: readonly SizeClass[] = ['small', 'medium', 'large']
const BUOYANCIES: readonly Buoyancy[] = ['sinking', 'floating', 'mixed']

function randomHex(rng: Rng): string {
  const channel = (lo: number, hi: number): string => int(rng, lo, hi).toString(16).padStart(2, '0')
  return `#${channel(200, 245)}${channel(170, 225)}${channel(40, 140)}`
}

/** One void; returns the record and the real seconds it needs. */
function randomVoid(rng: Rng, index: number): { record: VoidRecord; neededS: number } {
  if (chance(rng, 0.08)) {
    const activeS = chance(rng, 0.5) ? between(rng, 3, 30) : null
    const record = makeVoid({
      index,
      volumeMl: null,
      qAvgMlS: null,
      qMaxMlS: null,
      activeS,
      colorHex: null,
      flowAvailable: false,
    })
    // drawn as a modeled stream: the active time less the usual overhead, or the default
    const neededS =
      activeS === null
        ? DEFAULT_MODELED_FLOW_TIME_S
        : Math.max(UNMEASURED_VOID_CAPTION_S, activeS / EXPECTED_ACTIVE_FLOW_RATIO)
    return { record, neededS }
  }
  const volumeMl = Math.round(between(rng, 30, 800))
  const colorHex = chance(rng, 0.7) ? randomHex(rng) : null
  if (chance(rng, 0.55)) {
    // Flow times of 8 to 45 s, with the average flow kept inside a believable range.
    const qAvgMlS = Math.min(28, Math.max(2.5, volumeMl / between(rng, 8, 45)))
    // Mostly ordinary shape factors, sometimes beyond the range the solver clamps to.
    const shape = chance(rng, 0.85) ? between(rng, 0.3, 0.95) : pick(rng, [0.12, 0.2, 0.985, 1])
    const flowTimeS = volumeMl / qAvgMlS
    const stretch = pick(rng, [
      between(rng, -0.05, 0.08),
      between(rng, -0.05, 0.08),
      between(rng, 0.11, 0.6),
      between(rng, 0.61, 1.5),
    ])
    const activeS = chance(rng, 0.15) ? null : flowTimeS * (1 + stretch)
    const record = makeVoid({
      index,
      volumeMl,
      qAvgMlS,
      qMaxMlS: qAvgMlS / shape,
      activeS,
      colorHex,
      flowAvailable: true,
    })
    return { record, neededS: Math.max(flowTimeS, activeS ?? 0) }
  }
  const activeS = chance(rng, 0.25) ? null : between(rng, 5, 60)
  const record = makeVoid({
    index,
    volumeMl,
    qAvgMlS: null,
    qMaxMlS: null,
    activeS,
    colorHex,
    flowAvailable: false,
  })
  return { record, neededS: activeS ?? volumeMl / 12 }
}

function randomStool(rng: Rng): StoolRecord {
  const evacuations = chance(rng, 0.15) ? null : pick(rng, [1, 1, 1, 2, 2, 3, 4])
  const count = evacuations ?? 1
  return makeStool({
    bristol: chance(rng, 0.1) ? null : int(rng, 1, 7),
    bristolSource: null,
    buoyancy: chance(rng, 0.15) ? null : pick(rng, BUOYANCIES),
    diameter: chance(rng, 0.1) ? null : pick(rng, SIZES),
    volume: chance(rng, 0.1) ? null : pick(rng, SIZES),
    activeS: between(rng, 2, 40),
    evacuations,
    timeToFirstS: chance(rng, 0.15) ? null : between(rng, 5, 400),
    activeEvacuationS: chance(rng, 0.15) ? null : count > 1 ? between(rng, 2, 120) : 0,
    wrapUpS: chance(rng, 0.1) ? null : between(rng, 10, 200),
    tpWads: chance(rng, 0.1) ? null : int(rng, 0, 8),
  })
}

/**
 * A random session whose parts are mutually consistent: the session is long enough for
 * everything the records describe. Every field the device may omit is sometimes null.
 */
export function randomSession(rng: Rng, n: number): DerivedSession {
  const shape = pick(rng, ['void', 'void', 'stool', 'combined', 'combined'] as const)
  const voidCount = shape === 'stool' ? 0 : pick(rng, [1, 1, 1, 1, 1, 1, 2, 2, 3])
  const stool = shape === 'void' ? null : randomStool(rng)

  const voids: VoidRecord[] = []
  const neededPerVoid: number[] = []
  for (let i = 0; i < voidCount; i++) {
    const { record, neededS } = randomVoid(rng, i)
    voids.push(record)
    neededPerVoid.push(neededS)
  }
  const urineNeededS = neededPerVoid.reduce((sum, s) => sum + s + 2, 0)
  const stoolNeededS =
    stool === null
      ? 0
      : (stool.timeToFirstS ?? urineNeededS + 2) +
        (stool.activeEvacuationS ?? 24 * (stool.evacuations ?? 1)) +
        22 +
        (stool.wrapUpS ?? 20)
  const realS = Math.max(urineNeededS, stoolNeededS) + between(rng, 5, 120)

  // Sometimes the voids carry their own timestamps, in order, inside the session.
  if (voids.length > 0 && chance(rng, 0.3)) {
    let offsetS = between(rng, 0, 20)
    voids.forEach((v, i) => {
      v.t = new Date(Date.parse(TEST_START) + Math.round(offsetS * 1000)).toISOString()
      offsetS += neededPerVoid[i]! + between(rng, 0, 15)
    })
  }

  const vendorTotal = chance(rng, 0.6)
  return makeSession({
    id: `fuzz-${n}`,
    durationS: vendorTotal ? realS + between(rng, 0, 3) : realS,
    totalSessionS: vendorTotal ? realS : null,
    voids,
    stool,
  })
}

// ---------------------------------------------------------------------------------
// Random hostile sessions
// ---------------------------------------------------------------------------------

/** A number field as a broken or careless producer might deliver it. */
function hostileNumber(rng: Rng, plausible: () => number): number | null {
  return pick(rng, [
    (): number | null => null,
    (): number => Number.NaN,
    (): number => -between(rng, 0.1, 50),
    (): number => 0,
    (): number => Number.POSITIVE_INFINITY,
    (): number => between(rng, 1e5, 1e7),
    plausible,
    plausible,
    plausible,
    plausible,
  ])()
}

/**
 * A session with no internal consistency at all: nulls, NaN, negatives, zeros, huge
 * values, unknown class strings, timestamps outside the session, zero-length sessions.
 * Only the structural fields (ids, void indexes) are sane. The compiler must neither
 * throw nor emit a script that breaks an invariant.
 */
export function hostileSession(rng: Rng, n: number): DerivedSession {
  const voidCount = int(rng, 0, 3)
  const voids: VoidRecord[] = []
  for (let index = 0; index < voidCount; index++) {
    voids.push(
      makeVoid({
        index,
        t: pick(rng, [
          null,
          null,
          'not a timestamp',
          new Date(Date.parse(TEST_START) + int(rng, -3600, 7200) * 1000).toISOString(),
        ]),
        volumeMl: hostileNumber(rng, () => between(rng, 0.5, 900)),
        qAvgMlS: hostileNumber(rng, () => between(rng, 1, 30)),
        qMaxMlS: hostileNumber(rng, () => between(rng, 1, 60)),
        activeS: hostileNumber(rng, () => between(rng, 1, 200)),
        colorHex: pick(rng, [null, '#e0c860', '#FFF', 'straw', '']),
        flowAvailable: chance(rng, 0.6),
      }),
    )
  }
  const stool = chance(rng, 0.6)
    ? makeStool({
        bristol: hostileNumber(rng, () => between(rng, 0, 9)),
        buoyancy: pick(rng, [null, 'sinking', 'floating', 'mixed', 'bobbing']) as Buoyancy | null,
        diameter: pick(rng, [null, 'small', 'medium', 'large', 'XL']) as SizeClass | null,
        volume: pick(rng, [null, 'small', 'medium', 'large', '']) as SizeClass | null,
        evacuations: hostileNumber(rng, () => between(rng, 0, 6)),
        timeToFirstS: hostileNumber(rng, () => between(rng, 0, 500)),
        activeEvacuationS: hostileNumber(rng, () => between(rng, 0, 200)),
        wrapUpS: hostileNumber(rng, () => between(rng, 0, 300)),
        tpWads: hostileNumber(rng, () => between(rng, 0, 12)),
      })
    : null
  return makeSession({
    id: `hostile-${n}`,
    type: pick(rng, ['THRONE_DEVICE', 'APP_IMAGE', 'MANUAL', 'SOMETHING_NEW']),
    durationS: pick(rng, [0, 0, between(rng, 0, 30), between(rng, 30, 900), Number.NaN, null]),
    totalSessionS: hostileNumber(rng, () => between(rng, 0, 900)),
    hasStool: chance(rng, 0.5),
    voids,
    stool,
  })
}
