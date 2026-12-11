/**
 * Lint step for the UI's .svelte files: compiles every component with svelte/compiler
 * (the same compiler Vite uses) and fails on any warning or error. Replaces svelte-check,
 * which supports only TypeScript 5 and 6 and is not a dependency of this repository. Type errors in
 * <script lang="ts"> blocks are not checked here (the compiler only strips types); the
 * .ts modules they import are covered by tsc.
 *
 *   node scripts/check-svelte.ts [dir]      exit 0 when clean, 1 otherwise
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from 'svelte/compiler'

export interface SvelteProblem {
  file: string
  line: number | null
  column: number | null
  code: string
  message: string
  severity: 'error' | 'warning'
}

/** Every .svelte file under `dir`, sorted, skipping node_modules and build output. */
export function findSvelteFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (name.endsWith('.svelte')) out.push(p)
    }
  }
  walk(dir)
  return out
}

interface Located {
  code?: string
  message?: string
  start?: { line?: number; column?: number }
}

function problem(file: string, w: Located, severity: SvelteProblem['severity']): SvelteProblem {
  return {
    file,
    line: w.start?.line ?? null,
    column: w.start?.column ?? null,
    code: w.code ?? 'unknown',
    message: (w.message ?? '').split('\n')[0] ?? '',
    severity,
  }
}

/** Compile one component source; returns its warnings and, if it fails, the error. */
export function checkSource(source: string, filename: string): SvelteProblem[] {
  try {
    const res = compile(source, { filename, generate: 'client', dev: false })
    return res.warnings.map((w) => problem(filename, w as Located, 'warning'))
  } catch (e) {
    const err = (typeof e === 'object' && e !== null ? e : { message: String(e) }) as Located
    return [problem(filename, err, 'error')]
  }
}

export function checkDir(dir: string): { files: number; problems: SvelteProblem[] } {
  const files = findSvelteFiles(dir)
  const problems = files.flatMap((f) => checkSource(readFileSync(f, 'utf8'), f))
  return { files: files.length, problems }
}

export function formatProblem(p: SvelteProblem, root: string): string {
  const at = p.line === null ? '' : `:${p.line}:${(p.column ?? 0) + 1}`
  return `${relative(root, p.file)}${at} ${p.severity} ${p.code}: ${p.message}`
}

const uiDir = fileURLToPath(new URL('../web/', import.meta.url))

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2] ?? uiDir
  const { files, problems } = checkDir(dir)
  for (const p of problems) console.log(formatProblem(p, process.cwd()))
  console.log(`${files} .svelte files compiled, ${problems.length} problem${problems.length === 1 ? '' : 's'}.`)
  process.exitCode = problems.length === 0 ? 0 : 1
}
