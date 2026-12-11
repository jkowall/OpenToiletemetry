/**
 * Number and value formatting helpers. Pure, no DOM, no locale lookups that depend on the
 * host: output is stable across machines so tests and screenshots do not drift.
 */
import type { MetricDef, MetricKind, MetricValue } from '../../contracts/derived.ts'

export const UNAVAILABLE = 'unavailable'

/** Fixed-point with grouping, trimmed to at most `digits` decimals. null for non-finite. */
export function fmtNumber(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return UNAVAILABLE
  const rounded = Number(v.toFixed(digits))
  const [int = '0', frac] = Math.abs(rounded).toFixed(digits).split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const trimmed = frac !== undefined ? frac.replace(/0+$/, '') : ''
  const sign = rounded < 0 ? '-' : ''
  return `${sign}${grouped}${trimmed ? `.${trimmed}` : ''}`
}

/** Share 0..1 as a percentage string. */
export function fmtPercent(share: number | null | undefined, digits = 0): string {
  if (share === null || share === undefined || !Number.isFinite(share)) return UNAVAILABLE
  return `${fmtNumber(share * 100, digits)}%`
}

/** Seconds as "45 s", "3 min 12 s" or "1 h 05 min". */
export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return UNAVAILABLE
  const s = Math.round(seconds)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (s < 3600) {
    const rem = s % 60
    return rem === 0 ? `${m} min` : `${m} min ${rem} s`
  }
  const h = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  return `${h} h ${String(mm).padStart(2, '0')} min`
}

/** Fractional hours 0..24 as "HH:MM". */
export function fmtHour(hour: number): string {
  if (!Number.isFinite(hour)) return UNAVAILABLE
  const total = Math.round((((hour % 24) + 24) % 24) * 60) % 1440
  const h = Math.floor(total / 60)
  const m = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** 'YYYY-MM-DD' to "Mon 5 Jan" in UTC (the string is already a calendar day). */
export function fmtDay(day: string): string {
  const d = parseDay(day)
  if (!d) return day
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] ?? ''
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] ?? ''
  return `${wd} ${d.getUTCDate()} ${mo}`
}

/** 'YYYY-MM-DD' to a UTC midnight Date, or null when malformed. */
export function parseDay(day: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const d = new Date(`${day}T00:00:00Z`)
  // reject rollover such as 2026-02-31, which Date silently turns into March
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day ? null : d
}

const clockFormatters = new Map<string, Intl.DateTimeFormat>()

/**
 * Local calendar day and fractional hour of an instant, read directly from the timestamp in
 * an IANA zone (never by adding elapsed time to another wall-clock reading, which goes wrong
 * across a DST change). null for an unparseable instant or an unknown zone.
 */
export function localClock(iso: string, timeZone: string): { day: string; hour: number } | null {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  let f = clockFormatters.get(timeZone)
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    } catch {
      return null
    }
    clockFormatters.set(timeZone, f)
  }
  const parts: Record<string, string> = {}
  for (const part of f.formatToParts(new Date(ms))) parts[part.type] = part.value
  const { year, month, day, hour, minute, second } = parts
  if (!year || !month || !day || hour === undefined || minute === undefined || second === undefined) return null
  const h = Number(hour) % 24
  const hours = h + Number(minute) / 60 + (Number(second) + (ms % 1000 + 1000) % 1000 / 1000) / 3600
  if (!Number.isFinite(hours)) return null
  return { day: `${year.padStart(4, '0')}-${month}-${day}`, hour: Math.min(hours, 24 - 1e-9) }
}

/** Text for a session's elapsed duration: a null duration is "not measured", never 0. */
export const NOT_MEASURED = 'not measured'
export function fmtSessionDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return `duration ${NOT_MEASURED}`
  return fmtDuration(seconds)
}

/** Timestamp plus a day label: "Mon 5 Jan 14:32" built from dataset-local day and hour. */
export function fmtLocalStamp(localDay: string, localHour: number): string {
  return `${fmtDay(localDay)} ${fmtHour(localHour)}`
}

/** UCUM unit to display text. Annotation units and '1' render as nothing. */
/** A UCUM curly-brace annotation such as '{void}' or '{class}': a label, not a unit. */
export function isUnitAnnotation(unit: string): boolean {
  return /^\{[^{}]*\}$/.test(unit)
}

/** Annotations that count things (sessions, voids, evacuations, toilet paper uses). */
const COUNT_ANNOTATIONS: ReadonlySet<string> = new Set(['{count}', '{session}', '{void}', '{evacuation}', '{wad}'])

export function fmtUnit(unit: string): string {
  // Any curly-brace annotation ('{void}', '{session}', '{class}', ...) has no display unit.
  if (isUnitAnnotation(unit)) return ''
  switch (unit) {
    case '1':
      return ''
    case 'mosm/kg':
      return 'mOsm/kg'
    case 'bit':
      return 'bits'
    default:
      return unit
  }
}

/**
 * The osmolality unit is delivered as mOsm/kg by belief only (the contract: "believed
 * mOsm/kg, unverified"; the research notes list it as a day-one verification item). Every
 * place that names the unit next to osmolality numbers uses this hedged wording.
 */
export const OSMOLALITY_UNIT_HEDGED = 'believed mOsm/kg, unverified'
export const OSMOLALITY_UNIT_NOTE =
  'The osmolality unit is believed to be mOsm/kg; this project has not verified it against the vendor documentation.'

/** Digits to show for a unit when the caller has no better idea. */
export function defaultDigits(unit: string, magnitude: number): number {
  if (unit === '{type}') return 0
  // Counts show whole numbers; a fractional count (a median of an even number of counts, or
  // a difference from one, such as the wipe index) keeps one digit so 0.5 never shows as 1.
  if (COUNT_ANNOTATIONS.has(unit)) return Number.isInteger(magnitude) ? 0 : 1
  const a = Math.abs(magnitude)
  if (a >= 1000) return 0
  if (a >= 100) return 0
  if (a >= 10) return 1
  return 2
}

export interface FormattedValue {
  /** display text without unit; "unavailable" when null */
  text: string
  unit: string
  unavailable: boolean
  /** why the value is missing, when it is */
  reason: string | null
  /** "lo to hi" with the unit, when a band is present */
  band: string | null
  /**
   * Set when the value is modeled (by its own kind or the registry's) but carries no usable
   * band: the text "no band available" with the reason. Every caller shows it next to the
   * value, so a modeled number is never rendered bare. null otherwise.
   */
  bandNote?: string | null
}

/** The phrase shown next to a modeled number that has no band. */
export const NO_BAND = 'no band available'

/** "no band available: <reason>", the single wording for a modeled value without bounds. */
export function noBandNote(reason: string): string {
  const r = reason.trim().replace(/\.$/, '')
  return r ? `${NO_BAND}: ${r}` : NO_BAND
}

/** A usable band: both bounds finite numbers with lo <= hi. */
export function validBand(lo: unknown, hi: unknown): boolean {
  return typeof lo === 'number' && typeof hi === 'number' && Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi
}

/**
 * Format one MetricValue against its registry entry (def may be missing for unknown ids).
 * When the effective kind is modeled (the value's own kind, else def.kind when the caller
 * passes it) and no valid band exists, the value is still shown but `bandNote` says "no band
 * available" with the reason; an invalid band (non-finite, or lo > hi) is never shown.
 */
export function formatMetricValue(
  def: (Pick<MetricDef, 'unit'> & Partial<Pick<MetricDef, 'kind'>>) | undefined,
  mv: MetricValue | undefined,
): FormattedValue {
  const unit = def ? fmtUnit(def.unit) : ''
  if (!mv || mv.v === null || mv.v === undefined) {
    return {
      text: UNAVAILABLE,
      unit: '',
      unavailable: true,
      reason: mv?.reason ?? 'No value was produced for this metric.',
      band: null,
      bandNote: null,
    }
  }
  const raw = def?.unit ?? ''
  let text: string
  if (typeof mv.v === 'number') {
    text = fmtNumber(mv.v, defaultDigits(raw, mv.v))
  } else {
    text = mv.v
  }
  let band: string | null = null
  if (validBand(mv.lo, mv.hi)) {
    const lo = mv.lo as number
    const hi = mv.hi as number
    const digits = defaultDigits(raw, Math.max(Math.abs(lo), Math.abs(hi)))
    band = `${fmtNumber(lo, digits)} to ${fmtNumber(hi, digits)}${unit ? ` ${unit}` : ''}`
  }
  const kindRaw: unknown = mv.kind ?? def?.kind
  // an unknown kind string reads as modeled (contract); a value with no kind anywhere is not judged here
  const modeled = kindRaw !== undefined && kindRaw !== null && asKind(kindRaw) === 'modeled'
  let bandNote: string | null = null
  if (modeled && band === null && typeof mv.v === 'number') {
    const invalid = mv.lo !== undefined || mv.hi !== undefined
    bandNote = noBandNote(
      invalid ? 'the bounds given for this modeled value are not a valid range' : 'the dataset gives no bounds for this modeled value',
    )
  }
  return { text, unit, unavailable: false, reason: null, band, bandNote }
}

const KINDS: readonly MetricKind[] = ['measured', 'derived', 'modeled']

/** True for one of the three contract kinds; anything else (a future or corrupt value) is false. */
export function isMetricKind(x: unknown): x is MetricKind {
  return typeof x === 'string' && (KINDS as readonly string[]).includes(x)
}

/**
 * A kind that is safe to index KIND_LETTER / KIND_LABEL with. Unknown kinds fall back to
 * 'modeled', the most cautious label: an unrecognised value is never shown as a measurement.
 */
export function asKind(x: unknown): MetricKind {
  return isMetricKind(x) ? x : 'modeled'
}

/**
 * Effective kind of one value: the value's own override, else the registry default, else
 * 'derived' for ids the registry does not know. Unknown kind strings are treated as 'modeled'.
 */
export function effectiveKind(def: Pick<MetricDef, 'kind'> | undefined, mv: MetricValue | undefined): MetricKind {
  const raw: unknown = mv?.kind ?? def?.kind
  return raw === undefined || raw === null ? 'derived' : asKind(raw)
}

/**
 * Citation links come from the dataset, so only plain http(s) URLs become links; anything
 * else (javascript:, data:, relative paths) is rendered as text. Returns null when unsafe.
 */
export function safeHref(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const t = url.trim()
  return /^https?:\/\/[^\s]+$/i.test(t) ? t : null
}

export const KIND_LETTER: Record<MetricKind, string> = { measured: 'M', derived: 'D', modeled: '~' }
/**
 * Badge titles. 'measured' means the value was passed through from the API unchanged
 * apart from units: the device reported it, or the user entered it in the app (a Bristol
 * type, for example), so the general title names both sources (kindLabel names the one).
 */
export const KIND_LABEL: Record<MetricKind, string> = {
  measured: 'Reported by the device or the app',
  derived: 'Derived by arithmetic on measured values',
  modeled: 'Modeled from assumed constants; not a measurement',
}

/** Title for a value the user entered in the app (MetricValue.src is a user-input series). */
export const USER_ENTRY_LABEL = 'Entered by you in the app'

/** True for a dataset source field that is the user's own entry ('user-input.bss', ...). */
export function isUserEntrySrc(src: unknown): boolean {
  return typeof src === 'string' && /^user-input\./.test(src.trim())
}

/**
 * The badge title for one value: 'Entered by you in the app' for a measured value whose
 * source is the user's entry, else KIND_LABEL for its kind. Unknown kinds read as modeled.
 */
export function kindLabel(kind: unknown, src?: unknown): string {
  const k = asKind(kind)
  return k === 'measured' && isUserEntrySrc(src) ? USER_ENTRY_LABEL : KIND_LABEL[k]
}

/**
 * The badge's word (shown, or read by a screen reader): 'entered by you' for a measured
 * value whose source is the user's entry, else the kind. Never 'measured' for a value
 * the user typed. Unknown kinds read as modeled.
 */
export function kindWord(kind: unknown, src?: unknown): string {
  const k = asKind(kind)
  return k === 'measured' && isUserEntrySrc(src) ? 'entered by you' : k
}

/**
 * ' (entered by you in the app)', ' (reported by the device)' or ' (vendor score)'
 * after a Bristol type, from the field that supplied it: MetricValue.src (the winning
 * field) first, else StoolRecord.bristolSource. '' when neither says.
 */
export function bristolSourceNote(src: unknown, bristolSource: unknown): string {
  const s = typeof src === 'string' ? src.trim() : ''
  if (isUserEntrySrc(s)) return ' (entered by you in the app)'
  if (s === 'bss') return ' (reported by the device)'
  if (s === 'scores.bristolStoolScale') return ' (vendor score)'
  if (bristolSource === 'user') return ' (entered by you in the app)'
  if (bristolSource === 'device') return ' (reported by the device)'
  if (bristolSource === 'score') return ' (vendor score)'
  return ''
}

/**
 * Turn the registry's light LaTeX ($...$, \sqrt{}, _{}, \le ...) into readable plain text.
 * Not a TeX engine: it only covers what the registry uses.
 */
export function plainFormula(src: string): string {
  let out = src.replace(/\$/g, '')
  // \sqrt{...} with balanced braces
  for (;;) {
    const i = out.indexOf('\\sqrt{')
    if (i < 0) break
    let depth = 0
    let j = i + 5
    for (; j < out.length; j++) {
      const c = out[j]
      if (c === '{') depth++
      else if (c === '}') {
        depth--
        if (depth === 0) break
      }
    }
    if (j >= out.length) break
    out = `${out.slice(0, i)}√(${out.slice(i + 6, j)})${out.slice(j + 1)}`
  }
  const symbols: Record<string, string> = {
    '\\le': '≤',
    '\\ge': '≥',
    '\\cdot': '·',
    '\\pi': 'π',
    '\\approx': '≈',
    '\\tilde': '~',
    '\\times': '×',
  }
  for (const [k, v] of Object.entries(symbols)) out = out.split(k).join(v)
  out = out.replace(/_\{([^{}]*)\}/g, '_$1').replace(/\^\{([^{}]*)\}/g, '^$1')
  return out.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
}
