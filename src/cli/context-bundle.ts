/**
 * Builds the ContextBundle the dashboard reads from ./data/context.json: every
 * connector's <dataDir>/context/<source>/data.json that parses as a ContextFile.
 * Tolerant by design: an unreadable or malformed file is skipped, and points that do
 * not match ContextPoint are dropped, so one broken connector never hides the others.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ContextBundle, ContextFile, ContextPoint } from '../contracts/context.ts'

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isTimestamp(v: unknown): v is string {
  return typeof v === 'string' && !Number.isNaN(Date.parse(v))
}

function parsePoint(raw: unknown): ContextPoint | null {
  if (!isRecord(raw)) return null
  const { t, tEnd, metric, v, unit } = raw
  if (!isTimestamp(t) || typeof metric !== 'string' || metric === '') return null
  if (typeof v !== 'number' || !Number.isFinite(v) || typeof unit !== 'string') return null
  if (tEnd !== undefined && !isTimestamp(tEnd)) return null
  return tEnd === undefined ? { t, metric, v, unit } : { t, tEnd, metric, v, unit }
}

/** The ContextFile in `raw`, with malformed points dropped, or null when it is not one. */
export function parseContextFile(raw: unknown): ContextFile | null {
  if (!isRecord(raw) || raw['schemaVersion'] !== 1) return null
  const { source, fetchedAt, points } = raw
  if (typeof source !== 'string' || source === '' || typeof fetchedAt !== 'string') return null
  if (!Array.isArray(points)) return null
  const kept: ContextPoint[] = []
  for (const p of points) {
    const parsed = parsePoint(p)
    if (parsed) kept.push(parsed)
  }
  return { schemaVersion: 1, source, fetchedAt, points: kept }
}

/** The ContextBundle in `raw` (files re-validated one by one), or null when it is not one. */
export function parseContextBundle(raw: unknown): ContextBundle | null {
  if (!isRecord(raw) || raw['schemaVersion'] !== 1 || !Array.isArray(raw['files'])) return null
  const files: ContextFile[] = []
  for (const f of raw['files']) {
    const parsed = parseContextFile(f)
    if (parsed) files.push(parsed)
  }
  return { schemaVersion: 1, files }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Collect <dataDir>/context/<source>/data.json files, sorted by source. Returns null
 * when no connector has produced a usable file, so the server can answer 404.
 */
export function loadContextBundle(dataDir: string): ContextBundle | null {
  const root = join(dataDir, 'context')
  if (!existsSync(root)) return null
  const files: ContextFile[] = []
  for (const name of readdirSync(root).sort()) {
    const file = join(root, name, 'data.json')
    try {
      if (!statSync(join(root, name)).isDirectory() || !existsSync(file)) continue
    } catch {
      continue
    }
    const parsed = parseContextFile(readJson(file))
    if (parsed) files.push(parsed)
  }
  return files.length > 0 ? { schemaVersion: 1, files } : null
}

/** A prebuilt bundle file (the demo ships fixtures/demo/context.json). */
export function loadContextBundleFile(path: string): ContextBundle | null {
  if (!existsSync(path)) return null
  return parseContextBundle(readJson(path))
}
