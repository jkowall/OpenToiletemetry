/**
 * Apple Health context connector. Makes no network calls: it reads a user-provided export
 * (export.zip or export.xml), aggregates selected HealthKit types to daily context points
 * and writes <dataDir>/context/applehealth/data.json atomically with mode 0600.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ConnectorResult, ConnectorRunOptions, ContextFile } from '../../contracts/context.ts'
import { Aggregator } from './aggregate.ts'
import { parseExportStream } from './parse.ts'
import { openExport } from './source.ts'
import type { ImportLimits } from './limits.ts'
import { containsThroneToken } from '../../contracts/throne.ts'
import { assertConnectorDir, ensureConnectorDir, writePrivateFileAtomic } from '../private-fs.ts'

export const SOURCE = 'applehealth'

export interface AppleHealthConfig {
  exportPath: string
  /** only keep source days on or after this date, 'YYYY-MM-DD' */
  since?: string
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

async function readConfig(dir: string, log: (l: string) => void): Promise<Partial<AppleHealthConfig>> {
  let text: string
  try {
    text = await readFile(join(dir, 'config.json'), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`${join(dir, 'config.json')} is not valid JSON`)
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('applehealth config.json must be an object')
  const o = parsed as Record<string, unknown>
  const cfg: Partial<AppleHealthConfig> = {}
  if (typeof o.exportPath === 'string') cfg.exportPath = o.exportPath
  if (typeof o.since === 'string') cfg.since = o.since
  for (const k of Object.keys(o)) if (k !== 'exportPath' && k !== 'since') log(`applehealth: ignoring unknown config key '${k}'`)
  return cfg
}

function expandPath(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return resolve(p)
}

/** Atomic, fsynced, mode 0600 whatever the umask or an earlier file (see private-fs.ts). */
async function writeAtomic(path: string, data: unknown, beforeRename: () => Promise<void>): Promise<void> {
  await writePrivateFileAtomic(path, JSON.stringify(data), { beforeRename })
}

export async function run(
  opts: ConnectorRunOptions & { exportPath?: string; limits?: Partial<ImportLimits> },
): Promise<ConnectorResult> {
  const log = opts.log ?? (() => {})
  const now = opts.now ?? (() => new Date())
  // context/applehealth must be a real directory inside the data directory, never a
  // symbolic link, before the config is read or anything is written (release-S6).
  const dir = await ensureConnectorDir(opts.dataDir, SOURCE)

  const cfg = await readConfig(dir, log)
  const exportPath = opts.exportPath ?? cfg.exportPath
  if (!exportPath) {
    throw new Error(
      `Apple Health: no export path. Pass exportPath or set {"exportPath": "/path/to/export.zip"} in ${join(dir, 'config.json')}`,
    )
  }
  if (containsThroneToken(exportPath)) {
    throw new Error('Apple Health: the export path holds a Throne API token. Set exportPath to the path of export.zip or export.xml.')
  }
  const since = cfg.since
  if (since !== undefined && !DATE_ONLY.test(since)) {
    throw new Error(`Apple Health: config 'since' must be YYYY-MM-DD, got '${since}'`)
  }

  const resolved = expandPath(exportPath)
  log(`applehealth: reading ${resolved}`)
  const agg = new Aggregator(since)
  const source = await openExport(resolved, opts.limits)
  let summary
  try {
    summary = await parseExportStream(source.stream, agg, opts.limits)
  } finally {
    source.close()
  }
  const points = agg.points()
  log(`applehealth: ${summary.recordsUsed} of ${summary.recordsSeen} records used, ${points.length} points`)

  const file: ContextFile = { schemaVersion: 1, source: SOURCE, fetchedAt: now().toISOString(), points }
  await ensureConnectorDir(opts.dataDir, SOURCE)
  await writeAtomic(join(dir, 'data.json'), file, () => assertConnectorDir(opts.dataDir, SOURCE, dir))

  let range: [string, string] | null = null
  if (points.length > 0) {
    let lo = points[0]!.t
    let hi = points[0]!.tEnd ?? points[0]!.t
    for (const p of points) {
      if (p.t < lo) lo = p.t
      const end = p.tEnd ?? p.t
      if (end > hi) hi = end
    }
    range = [lo, hi]
  }
  return { source: SOURCE, points: points.length, range, warnings: [...summary.warnings, ...agg.warnings()] }
}
