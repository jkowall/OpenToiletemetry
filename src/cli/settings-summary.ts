/**
 * Human summary of settings and credentials for "status", plus OTLP header loading.
 * Never prints a secret: the token and header values are reported as present or absent,
 * header names only, and the OTLP endpoint without userinfo, query or fragment.
 */
import type { Settings } from '../contracts/settings.ts'
import { TOKEN_ENV } from '../contracts/settings.ts'
import type { Env } from './io.ts'
import { CliError } from './io.ts'

/** Standard OpenTelemetry variables; the metrics-specific one wins, as in the OTel SDKs. */
export const OTLP_HEADERS_ENV = ['OTEL_EXPORTER_OTLP_METRICS_HEADERS', 'OTEL_EXPORTER_OTLP_HEADERS'] as const

/**
 * Parse OTEL_EXPORTER_OTLP_(METRICS_)HEADERS: comma-separated key=value pairs with
 * percent-encoded values (OpenTelemetry exporter spec). Errors never include values.
 */
export function parseOtlpHeaders(env: Env): { headers: Record<string, string>; from: string | null } {
  for (const name of OTLP_HEADERS_ENV) {
    const raw = env[name]?.trim()
    if (!raw) continue
    const headers: Record<string, string> = {}
    for (const part of raw.split(',')) {
      if (part.trim() === '') continue
      const at = part.indexOf('=')
      const key = at > 0 ? part.slice(0, at).trim() : ''
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) {
        throw new CliError(`${name} has an entry without a valid header name (values are not shown).`)
      }
      let value: string
      try {
        value = decodeURIComponent(part.slice(at + 1).trim())
      } catch {
        throw new CliError(`${name}: the value for "${key}" is not valid percent-encoding (value not shown).`)
      }
      headers[key] = value
    }
    return { headers, from: name }
  }
  return { headers: {}, from: null }
}

/** origin + path only: credentials, query and fragment can carry secrets. */
export function describeEndpoint(endpoint: string): string {
  try {
    const u = new URL(endpoint)
    const hidden = u.username || u.password || u.search || u.hash ? ' (credentials/query hidden)' : ''
    return `${u.origin}${u.pathname}${hidden}`
  } catch {
    return '(invalid URL)'
  }
}

export function settingsSummary(settings: Settings, env: Env): string[] {
  const lines = [
    `Timezone: ${settings.timezone}`,
    `Body mass: ${settings.bodyMassKg} kg (used by modeled values only)`,
    `Posture: ${settings.posture}`,
    `Drop height: ${settings.dropHeightCm} cm`,
    `Sleep window: ${settings.sleepWindow.start} to ${settings.sleepWindow.end}`,
    `Skin: ${settings.skin}`,
    `Excluded sessions: ${settings.excludedSessionIds.length}`,
    `OTLP export: ${settings.otlpEndpoint ? describeEndpoint(settings.otlpEndpoint) : 'off'}`,
  ]
  let headerLine: string
  try {
    const { headers, from } = parseOtlpHeaders(env)
    const names = Object.keys(headers)
    headerLine = from ? `OTLP headers: ${names.length} from ${from} (${names.join(', ')}; values hidden)` : 'OTLP headers: none'
  } catch (e) {
    headerLine = `OTLP headers: ${(e as Error).message}`
  }
  lines.push(headerLine)
  lines.push(
    env[TOKEN_ENV]?.trim()
      ? `API token: ${TOKEN_ENV} is set (value hidden)`
      : `API token: ${TOKEN_ENV} not set (sync reads the macOS Keychain; see "opentoiletemetry token")`,
  )
  return lines
}
