/**
 * CONTRACT: optional context data (weather, wearables, Apple Health) joined to toilet
 * metrics for exploratory comparison only. Each connector lives in src/context/<source>
 * and reads/writes only inside <dataDir>/context/<source>/:
 *
 *   config.json   connector-specific configuration, written by the user or the CLI
 *   data.json     ContextFile (below), rewritten atomically on each run
 *
 * Connectors are opt-in, off by default, and are the ONLY code allowed to call hosts
 * other than api.thronescience.com. Each brief names its allowed hosts. Credentials for
 * a connector come from environment variables, never from files in the repository.
 */

export interface ContextPoint {
  /** RFC 3339 UTC start of the interval or instant */
  t: string
  /** RFC 3339 UTC end for interval data (sleep, workouts, hourly weather); omit for instants */
  tEnd?: string
  /** OpenTelemetry-style id, e.g. 'weather.temperature', 'body.sleep.duration' */
  metric: string
  v: number
  /** UCUM unit */
  unit: string
}

export interface ContextFile {
  schemaVersion: 1
  source: string
  fetchedAt: string
  points: ContextPoint[]
}

/** Shape every connector's entry point follows (src/context/<source>/index.ts). */
export interface ConnectorRunOptions {
  dataDir: string
  /** injected for tests */
  fetch?: typeof fetch
  now?: () => Date
  env?: Record<string, string | undefined>
  log?: (line: string) => void
}

export interface ConnectorResult {
  source: string
  points: number
  /** first and last timestamp covered, null when no points */
  range: [string, string] | null
  warnings: string[]
}

/**
 * What the dashboard reads from ./data/context.json: every connector's ContextFile in one
 * document. A missing file (404) or an empty list means no connector is configured. The
 * CLI `serve` command and the dev server build it from <dataDir>/context/<source>/data.json;
 * the demo build ships a synthetic one (fixtures/demo/context.json).
 */
export interface ContextBundle {
  schemaVersion: 1
  files: ContextFile[]
}
