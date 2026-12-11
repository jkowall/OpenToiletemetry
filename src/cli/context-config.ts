/**
 * "opentoiletemetry context <source> --set key=value": writes
 * <dataDir>/context/<source>/config.json after checking every key against what that
 * connector reads (see src/context/<source>/index.ts). Credentials are refused here on
 * purpose: connectors take secrets from environment variables only. Two checks keep one
 * out of a config file written here: a key named like a credential is refused, and a value
 * that contains a Throne API token (thr_pat_...) or one of the secret literals the caller
 * passes is refused without being echoed. A secret of another shape typed into a value of
 * an ordinary key (for example a path) cannot be recognised and is not caught.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { containsThroneToken } from '../contracts/throne.ts'
import { CliError } from './io.ts'

export const CONTEXT_SOURCES = ['openmeteo', 'applehealth', 'whoop'] as const
export type ContextSource = (typeof CONTEXT_SOURCES)[number]

export function isContextSource(s: string | undefined): s is ContextSource {
  return (CONTEXT_SOURCES as readonly string[]).includes(s ?? '')
}

type KeyKind = 'latitude' | 'longitude' | 'date' | 'path' | 'timezone'

interface ConnectorSpec {
  keys: Readonly<Record<string, KeyKind>>
  required: readonly string[]
  /** environment variables that hold this connector's secrets (named in messages) */
  secretEnv: readonly string[]
}

export const CONNECTOR_SPECS: Readonly<Record<ContextSource, ConnectorSpec>> = {
  openmeteo: {
    // timezone: optional; when absent the CLI passes the dataset's time zone at run time.
    keys: { latitude: 'latitude', longitude: 'longitude', startDate: 'date', endDate: 'date', timezone: 'timezone' },
    required: ['latitude', 'longitude', 'startDate'],
    secretEnv: [],
  },
  whoop: {
    keys: { startDate: 'date' },
    required: ['startDate'],
    secretEnv: ['WHOOP_ACCESS_TOKEN', 'WHOOP_REFRESH_TOKEN', 'WHOOP_CLIENT_ID', 'WHOOP_CLIENT_SECRET'],
  },
  applehealth: {
    keys: { exportPath: 'path', since: 'date' },
    // The export path may instead be given as an argument to "context applehealth <path>".
    required: [],
    secretEnv: [],
  },
}

const SECRET_KEY_RE = /token|secret|password|passwd|api[-_]?key|auth|credential|client[-_]?id|bearer/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function contextConfigPath(dataDir: string, source: ContextSource): string {
  return join(dataDir, 'context', source, 'config.json')
}

function isCalendarDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false
  const ms = Date.parse(`${v}T00:00:00Z`)
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v
}

function parseValue(source: ContextSource, key: string, kind: KeyKind, raw: string): string | number {
  const value = raw.trim()
  switch (kind) {
    case 'latitude':
    case 'longitude': {
      const limit = kind === 'latitude' ? 90 : 180
      const n = Number(value)
      if (value === '' || !Number.isFinite(n) || Math.abs(n) > limit) {
        throw new CliError(`${source}: ${key} must be a number between -${limit} and ${limit}.`)
      }
      return n
    }
    case 'date':
      if (!isCalendarDate(value)) throw new CliError(`${source}: ${key} must be a date formatted YYYY-MM-DD.`)
      return value
    case 'path':
      if (value === '') throw new CliError(`${source}: ${key} must not be empty.`)
      return value
    case 'timezone':
      try {
        if (value === '') throw new Error('empty')
        new Intl.DateTimeFormat('en-US', { timeZone: value })
      } catch {
        throw new CliError(`${source}: ${key} must be an IANA time zone name such as America/New_York.`)
      }
      return value
  }
}

/** Split "key=value" pairs. The value may itself contain "=". */
export function parseAssignments(pairs: readonly string[]): Array<[string, string]> {
  return pairs.map((p) => {
    const at = p.indexOf('=')
    if (at <= 0) throw new CliError(`Expected key=value, got "${p.length > 40 ? p.slice(0, 40) + '...' : p}".`)
    return [p.slice(0, at).trim(), p.slice(at + 1)]
  })
}

/** Secret literals shorter than this are not matched (they would match ordinary text). */
const MIN_LITERAL_SECRET_LENGTH = 8

/** True when `value` holds a Throne token or one of `secrets` (value-free check). */
function holdsSecret(value: string, secrets: readonly (string | undefined)[]): 'throne' | 'literal' | null {
  if (containsThroneToken(value)) return 'throne'
  for (const s of secrets) if (s !== undefined && s.length >= MIN_LITERAL_SECRET_LENGTH && value.includes(s)) return 'literal'
  return null
}

/**
 * Merge `pairs` over the existing config and validate the result. Unknown keys, keys
 * named like a credential, and values that contain a Throne API token or one of
 * `knownSecrets` (for example the token and connector credentials in the environment) are
 * refused; credential values are never echoed. A value carried over from the existing file
 * that holds one is dropped. Throws CliError naming the first problem.
 */
export function buildContextConfig(
  source: ContextSource,
  existing: Record<string, unknown>,
  pairs: readonly string[],
  knownSecrets: readonly (string | undefined)[] = [],
): Record<string, unknown> {
  const spec = CONNECTOR_SPECS[source]
  // Own-property checks and a null-prototype result throughout: "__proto__",
  // "constructor" or "toString" must never pass as a known key or supply an inherited
  // value. JSON.parse makes "__proto__" an own key, so it is seen and dropped here.
  const next: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  // Keep only keys the connector understands from the old file.
  for (const [k, v] of Object.entries(existing)) {
    if (!Object.hasOwn(spec.keys, k)) continue
    if (typeof v === 'string' && holdsSecret(v, knownSecrets) !== null) continue
    next[k] = v
  }
  for (const [key, raw] of parseAssignments(pairs)) {
    if (SECRET_KEY_RE.test(key)) {
      const where = spec.secretEnv.length > 0 ? ` Set ${spec.secretEnv.join(', ')} in the environment instead.` : ''
      throw new CliError(`${source}: "${key}" looks like a credential and is never written to a config file.${where}`)
    }
    const kind = Object.hasOwn(spec.keys, key) ? spec.keys[key] : undefined
    if (!kind) {
      throw new CliError(`${source}: unknown key "${key}". Known keys: ${Object.keys(spec.keys).join(', ')}.`)
    }
    const held = holdsSecret(raw, knownSecrets)
    if (held !== null) {
      const what = held === 'throne' ? 'a Throne API token' : 'a credential from the environment'
      throw new CliError(`${source}: the value given for "${key}" looks like ${what} and is never written to a config file.`)
    }
    next[key] = parseValue(source, key, kind, raw)
  }
  const missing = spec.required.filter((k) => !Object.hasOwn(next, k) || next[k] === undefined)
  if (missing.length > 0) {
    throw new CliError(`${source}: missing required key(s): ${missing.join(', ')}. Pass them with --set key=value.`)
  }
  if (typeof next['startDate'] === 'string' && typeof next['endDate'] === 'string' && next['endDate'] < next['startDate']) {
    throw new CliError(`${source}: endDate must not be before startDate.`)
  }
  // A plain object again for callers (JSON.stringify and spreading work either way).
  return { ...next }
}

/** The current config.json as an object; {} when absent; CliError when unreadable. */
export function readContextConfig(dataDir: string, source: ContextSource): Record<string, unknown> {
  const path = contextConfigPath(dataDir, source)
  if (!existsSync(path)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new CliError(`${path} is not valid JSON. Fix or delete it, then try again.`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CliError(`${path} must contain a JSON object.`)
  }
  return parsed as Record<string, unknown>
}
