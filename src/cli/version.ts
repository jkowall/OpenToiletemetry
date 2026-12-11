import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The "version" field of <repoRoot>/package.json, or '0.0.0' when it cannot be read. */
export function readPackageVersion(repoRoot: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}
