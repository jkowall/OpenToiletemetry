/**
 * Warn when dashboard sources have changed since dist/web was built. Only file
 * modification times are needed.
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const UI_OUT_DIR = 'dist/web'
export const UI_BUILD_COMMAND = 'npm run build:ui'

/** Dashboard sources and build inputs, relative to the repository root. */
export const UI_SOURCE_DIRS: readonly string[] = [
  'web',
  join('src', 'ui-core', 'lib'),
  join('src', 'ui-core', 'replay'),
  'src/contracts',
  'src/script',
  'src/sim',
  'src/sim-mpm',
  'src/skins',
  'src/audio',
  'src/export',
  'src/derive',
]
export const UI_BUILD_FILES: readonly string[] = [
  'vite.web.config.ts', 'svelte.config.js', 'scripts/vite-third-party-notices.ts', 'package.json', 'package-lock.json',
]

/** Modification time (ms) of a regular file, or null. */
function fileMtimeMs(path: string): number | null {
  try {
    const st = statSync(path)
    return st.isFile() ? st.mtimeMs : null
  } catch {
    return null
  }
}

/** Files that never reach the bundle and must not mark the build stale. */
function ignored(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules' || /\.test\.ts$/.test(name)
}

/** Newest mtime (ms) of any regular file under `dir`, or null when there is none. */
export function newestMtimeMs(dir: string, depth = 0): number | null {
  if (depth > 32) return null
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return null
  }
  let newest: number | null = null
  for (const name of entries) {
    if (ignored(name)) continue
    const p = join(dir, name)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    const t = st.isDirectory() ? newestMtimeMs(p, depth + 1) : st.isFile() ? st.mtimeMs : null
    if (t !== null && (newest === null || t > newest)) newest = t
  }
  return newest
}

export interface UiBuildFreshness {
  stale: boolean
  /** newest source file time, ms since the epoch (null when no sources were found) */
  sourceMs: number | null
  /** newest built file time, ms since the epoch (null when nothing is built) */
  buildMs: number | null
}

/**
 * Compare `uiRoot` (the build) with the UI sources under `repoRoot`. Without sources (an
 * install that ships only the build) the build is never reported stale.
 */
export function checkUiBuild(uiRoot: string, repoRoot: string): UiBuildFreshness {
  const buildMs = newestMtimeMs(uiRoot)
  let sourceMs: number | null = null
  const times = [
    ...UI_SOURCE_DIRS.map((d) => newestMtimeMs(join(repoRoot, d))),
    ...UI_BUILD_FILES.map((f) => fileMtimeMs(join(repoRoot, f))),
  ]
  for (const t of times) {
    if (t !== null && (sourceMs === null || t > sourceMs)) sourceMs = t
  }
  const stale = buildMs !== null && sourceMs !== null && sourceMs > buildMs
  return { stale, sourceMs, buildMs }
}

/** The line "serve" prints for a stale build, or null when the build is current. */
export function uiBuildWarning(uiRoot: string, repoRoot: string): string | null {
  const f = checkUiBuild(uiRoot, repoRoot)
  if (!f.stale || f.sourceMs === null || f.buildMs === null) return null
  return (
    `warning: the dashboard build (${uiRoot}) is older than its sources ` +
    `(built ${new Date(f.buildMs).toISOString()}, sources changed ${new Date(f.sourceMs).toISOString()}). ` +
    `Run "${UI_BUILD_COMMAND}" and restart serve to see the current version.`
  )
}
