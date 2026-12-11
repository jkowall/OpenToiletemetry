/**
 * WHOOP context connector (opt-in). Reads recovery, sleep, cycle and workout
 * collections from the WHOOP developer API v2 and writes
 * <dataDir>/context/whoop/data.json. Host: api.prod.whoop.com only.
 * Credentials come from environment variables and are never written anywhere.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConnectorResult, ConnectorRunOptions, ContextFile, ContextPoint } from '../../contracts/context.ts'
import { WhoopClient, WhoopError, redact } from './client.ts'
import { mapCycles, mapRecovery, mapSleep, mapWorkouts } from './map.ts'
import { containsThroneToken } from '../../contracts/throne.ts'
import { assertConnectorDir, ensureConnectorDir, writePrivateFileAtomic } from '../private-fs.ts'

export interface WhoopRunOptions extends ConnectorRunOptions {
  /** injected for tests; defaults to a real timer */
  sleep?: (ms: number) => Promise<void>
}

const SOURCE = 'whoop'

function configError(msg: string): WhoopError {
  return new WhoopError(msg)
}

/** True only for a real calendar date; Date.parse alone accepts 2026-02-31 and rolls it over. */
function isCalendarDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const ms = Date.parse(`${d}T00:00:00.000Z`)
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === d
}

async function readStartDate(dir: string): Promise<string> {
  let raw: string
  try {
    raw = await readFile(join(dir, 'config.json'), 'utf8')
  } catch {
    throw configError(`WHOOP config not found. Create ${join(dir, 'config.json')} containing {"startDate":"YYYY-MM-DD"}.`)
  }
  let cfg: unknown
  try {
    cfg = JSON.parse(raw)
  } catch {
    throw configError(`WHOOP config at ${join(dir, 'config.json')} is not valid JSON.`)
  }
  const d = (cfg as { startDate?: unknown } | null)?.startDate
  if (typeof d !== 'string' || !isCalendarDate(d)) {
    throw configError('WHOOP config needs startDate in YYYY-MM-DD form.')
  }
  return d
}

/** Atomic, fsynced, mode 0600 whatever the umask or an earlier file (see private-fs.ts). */
async function writeAtomic(file: string, data: ContextFile, beforeRename: () => Promise<void>): Promise<void> {
  await writePrivateFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, { beforeRename })
}

export async function run(opts: WhoopRunOptions): Promise<ConnectorResult> {
  const env = opts.env ?? process.env
  const now = opts.now ?? (() => new Date())
  const log = opts.log ?? (() => {})
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const accessToken = env.WHOOP_ACCESS_TOKEN?.trim()
  if (!accessToken) {
    throw configError(
      'WHOOP_ACCESS_TOKEN is not set. Export it in your environment (see src/context/whoop/README.md for how to obtain tokens).',
    )
  }
  const refreshToken = env.WHOOP_REFRESH_TOKEN?.trim() || undefined
  const clientId = env.WHOOP_CLIENT_ID?.trim() || undefined
  const clientSecret = env.WHOOP_CLIENT_SECRET?.trim() || undefined
  const secrets = [accessToken, refreshToken, clientId, clientSecret]
  // A Throne API token may be sent only to the Throne API. One pasted into a WHOOP setting
  // is refused before any request (the value is never echoed).
  for (const [name, value] of [
    ['WHOOP_ACCESS_TOKEN', accessToken],
    ['WHOOP_REFRESH_TOKEN', refreshToken],
    ['WHOOP_CLIENT_ID', clientId],
    ['WHOOP_CLIENT_SECRET', clientSecret],
  ] as const) {
    if (value !== undefined && containsThroneToken(value)) {
      throw configError(`${name} holds a Throne API token, which is sent only to the Throne API. Set it to your WHOOP credential.`)
    }
  }
  // Redacts the env credentials and, once the client exists, any token issued by a refresh.
  let client: WhoopClient | undefined
  const safeLog = (line: string): void => {
    const clean = redact(line, secrets)
    log(client ? client.redact(clean) : clean)
  }

  // context/whoop must be a real directory inside the data directory, never a symbolic
  // link, before its config is read or any request is made (release-S6).
  const dir = await ensureConnectorDir(opts.dataDir, SOURCE)
  const startDate = await readStartDate(dir)
  const startIso = `${startDate}T00:00:00.000Z`
  const endIso = now().toISOString()
  if (startIso >= endIso) {
    throw configError(`WHOOP config startDate ${startDate} is not before the current time.`)
  }

  client = new WhoopClient(
    { accessToken, refreshToken, clientId, clientSecret },
    { fetch: opts.fetch ?? fetch, sleep, now, log: safeLog },
  )

  try {
    const warnings: string[] = []
    const points: ContextPoint[] = []
    const plan: Array<[string, string, (r: unknown[]) => ContextPoint[]]> = [
      ['recovery', '/recovery', mapRecovery],
      ['sleep', '/activity/sleep', mapSleep],
      ['cycle', '/cycle', mapCycles],
      ['workout', '/activity/workout', mapWorkouts],
    ]
    for (const [name, path, map] of plan) {
      const records = await client.collect(path, startIso, endIso)
      const mapped = map(records)
      safeLog(`WHOOP ${name}: ${records.length} records, ${mapped.length} points`)
      points.push(...mapped)
    }

    const seen = new Set<string>()
    const unique = points.filter((p) => {
      const k = `${p.metric}|${p.t}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    unique.sort((a, b) => a.t.localeCompare(b.t) || a.metric.localeCompare(b.metric))

    if (client.refreshTokenRotated) {
      warnings.push(
        'WHOOP issued a new refresh token and it was not saved (credentials are never written to disk). The refresh token in your environment is likely single-use; obtain new tokens before the next run.',
      )
    }

    await ensureConnectorDir(opts.dataDir, SOURCE)
    await writeAtomic(join(dir, 'data.json'), {
      schemaVersion: 1,
      source: SOURCE,
      fetchedAt: now().toISOString(),
      points: unique,
    }, () => assertConnectorDir(opts.dataDir, SOURCE, dir))

    let range: [string, string] | null = null
    if (unique.length > 0) {
      let last = unique[0]!.tEnd ?? unique[0]!.t
      for (const p of unique) {
        const e = p.tEnd ?? p.t
        if (e > last) last = e
      }
      range = [unique[0]!.t, last]
    }
    return { source: SOURCE, points: unique.length, range, warnings }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new WhoopError(client.redact(redact(message, secrets)))
  }
}
