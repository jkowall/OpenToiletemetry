/**
 * Privacy guard. Fails the build when anything that could be real data enters the repository.
 *
 * Scope: EVERY file that would be committed. The tree is walked from the repository root,
 * honouring every .gitignore on the way (the same files `git ls-files -co --exclude-standard`
 * lists) and never entering .git. Every text file is scanned whatever its extension; a file whose
 * first 8000 bytes contain a NUL byte is treated as binary, skipped, and named in the report.
 *
 * Checks (each returns findings; nothing here throws on bad content):
 *   1. live-token: `thr_pat_live_` followed by a token character.
 *   2. token-prefix: any other `thr_pat_` string, using the detection rule of src/contracts/throne.ts
 *      (`thr_pat_` followed by any run of characters that are not whitespace or quotes), unless it
 *      is a synthetic test token (`thr_pat_test_...`, or the bare word `thr_pat_test`) or a placeholder. The tail (after the prefix,
 *      or after `thr_pat_live_`) is a token when it starts with a token character (a letter, a
 *      digit, `-`, `_` or `+`), whatever its length, or when it is 8 or more characters of anything
 *      else (`/`, `=`, `.`, `~`, `%` and so on), unless it starts with a documented placeholder:
 *      `[REDACTED]`, a pattern (`[A-Za-z...`, `[^...`, `(?...`, `/.test(`, `|user-`), an ellipsis
 *      (`...`) or a template expression (`${...}`). The bare prefix and short punctuation runs in
 *      prose or code (`thr_pat_`, `thr_pat_live_`, `thr_pat_:`, `/thr_pat_/)`) are not tokens.
 *   3. demo-flag: fixtures/demo/derived.json declares `demo: true`.
 *   4. synthetic-id: in every JSON file under fixtures/, every session id has the generator's
 *      shape and every session entry has such an id. This is a shape check only: a real session id
 *      has the same shape, so the demo fixtures are pinned to their generator byte for byte by
 *      test/scripts/generated-fresh.test.ts. In every JSON file anywhere in the tree, the value of
 *      every key ending in `userId`, `user_id` or `user-id` (any case, so `ownerUserId` and
 *      `UserID` too) is `demo-user`.
 *   5. email: no email address except on example domains (example.com, .org, .net and their
 *      subdomains, the reserved .example, .test, .invalid and .localhost names) and noreply
 *      addresses (local part noreply or no-reply, or the users.noreply.github.com domain).
 *   6. size: no file under fixtures/ larger than 15 MB.
 *   7. home-path: no absolute home directory path (macOS `/Users/<name>`, Linux `/home/<name>`,
 *      Windows `C:\Users\<name>` or `C:/Users/<name>`) and no path into the contents of the real
 *      data directory (`.opentoiletemetry/raw/...`). Only this script and its test, which have to
 *      spell the patterns, are exempt from this one check.
 *
 * Usage: node scripts/check-fixtures.ts [repoRoot]
 */
import { existsSync, lstatSync, openSync, readFileSync, readSync, closeSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The id shape produced by makeSessionId in src/synth/rand.ts. */
export const SYNTHETIC_SESSION_ID = /^SE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The only user id the generator emits (USER_ID in src/synth/generate.ts). */
export const DEMO_USER_ID = 'demo-user'
export const MAX_FIXTURE_BYTES = 15 * 1024 * 1024

export type CheckName = 'live-token' | 'token-prefix' | 'demo-flag' | 'synthetic-id' | 'email' | 'size' | 'home-path'

export interface Finding {
  check: CheckName
  /** Path relative to the repo root, forward slashes. */
  file: string
  message: string
}

export interface CheckReport {
  findings: Finding[]
  /** Text files scanned. */
  filesScanned: number
  /** Files that were not scanned, with the reason (binary content, symbolic link). */
  skipped?: { file: string; reason: string }[]
}

// Every pattern that names the token prefix is assembled at run time so this file does not
// contain a match for its own checks.
const PAT = ['thr', 'pat', ''].join('_')
/** The contract's detection rule: the prefix and any run of non-whitespace, non-quote characters. */
const TOKEN_CANDIDATE = new RegExp(`${PAT}[^\\s"'\`]*`, 'g')
/** A character that can start a token tail (see check 2 above). */
const TOKEN_CHAR = /[A-Za-z0-9_+-]/
/**
 * A tail that starts with any other character is a token when it is at least this long, unless it
 * starts with one of PLACEHOLDER_TAILS. Shorter runs are prose or code punctuation (`thr_pat_:`,
 * `/thr_pat_/)`); a real token tail is far longer than this.
 */
const MIN_ODD_TOKEN_TAIL = 8
/** The documented placeholder and pattern spellings. .gitleaks.toml allowlists the same list. */
export const PLACEHOLDER_TAILS: readonly string[] = ['[REDACTED]', '[A-Za-z', '[^', '(?', '${', '...', '/.test(', '|user-']
// Bounded quantifiers keep the scan linear on huge files with long unbroken runs of characters.
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24})(?![A-Za-z0-9-])/g
export const ALLOWED_EMAIL_DOMAINS: readonly string[] = ['example.com', 'example.org', 'example.net', 'users.noreply.github.com']
const RESERVED_TLDS = ['example', 'test', 'invalid', 'localhost']
const NOREPLY_LOCAL = /^(?:no-?reply|noreply\+.*)$/i
const SESSION_REF = /SE-[0-9A-Za-z-]+/g

const U = 'Users'
const H = 'home'
const NAME = `[^/\\\\\\s'"\`<>(){}\\[\\],;:*?|]{1,64}`
const HOME_PATH = new RegExp(
  [
    `(?<![A-Za-z0-9_.-])/${U}/${NAME}(?=/|$|[\\s'"\`<>),;])`,
    `(?<![A-Za-z0-9_.-])/${H}/${NAME}(?=/|$|[\\s'"\`<>),;])`,
    `[A-Za-z]:(?:\\\\{1,2}|/)${U}(?:\\\\{1,2}|/)${NAME}`,
  ].join('|'),
  'm',
)
const DATA_DIR_PATH = new RegExp(`\\.opentoiletemetry/${'raw'}/[0-9A-Za-z_-]`)
/** Files that must spell the home path patterns in order to test them. */
const HOME_PATH_EXEMPT = new Set(['scripts/check-fixtures.ts', 'test/scripts/check-fixtures.test.ts'])
/** A NUL byte in the first BINARY_SNIFF_BYTES marks a binary file (the heuristic git uses). */
const BINARY_SNIFF_BYTES = 8000

/** Redact a match so the report itself never echoes a full token or address. */
function redact(s: string): string {
  return s.length <= 14 ? `${s.slice(0, 4)}...` : `${s.slice(0, 14)}...`
}

/**
 * Classify one `thr_pat_...` candidate: null when it is a test token or a documented placeholder,
 * otherwise the check it fails.
 */
export function classifyTokenCandidate(candidate: string): 'live-token' | 'token-prefix' | null {
  if (!candidate.startsWith(PAT)) return null
  const tail = candidate.slice(PAT.length)
  // `thr_pat_test_...` tokens and the bare word `thr_pat_test` (prose about the prefix) only; a
  // prefix cut short before `test_` is a negative control and is built at run time.
  if (tail.startsWith('test_') || tail === 'test') return null
  if (tail.startsWith('live_')) return isSecretTail(tail.slice('live_'.length)) ? 'live-token' : null
  return isSecretTail(tail) ? 'token-prefix' : null
}

/**
 * A tail is a secret when it starts with a token character, or when it is at least
 * MIN_ODD_TOKEN_TAIL characters of anything else, unless it starts with a documented placeholder.
 */
function isSecretTail(tail: string): boolean {
  if (tail === '') return false
  if (TOKEN_CHAR.test(tail[0] as string)) return true
  if (PLACEHOLDER_TAILS.some((p) => tail.startsWith(p))) return false
  return tail.length >= MIN_ODD_TOKEN_TAIL
}

export function checkLiveTokens(file: string, text: string): Finding[] {
  for (const m of text.matchAll(TOKEN_CANDIDATE)) {
    if (classifyTokenCandidate(m[0]) === 'live-token') {
      return [{ check: 'live-token', file, message: `string that looks like a live Throne token (${redact(m[0])})` }]
    }
  }
  return []
}

export function checkTokenPrefixes(file: string, text: string): Finding[] {
  const out: Finding[] = []
  for (const m of text.matchAll(TOKEN_CANDIDATE)) {
    // Live-looking tokens are reported by checkLiveTokens; do not double count.
    if (classifyTokenCandidate(m[0]) !== 'token-prefix') continue
    out.push({ check: 'token-prefix', file, message: `token-like string without the ${PAT}test_ prefix (${redact(m[0])})` })
  }
  return out
}

export function isAllowedEmail(local: string, domain: string): boolean {
  const d = domain.toLowerCase()
  if (NOREPLY_LOCAL.test(local)) return true
  if (ALLOWED_EMAIL_DOMAINS.some((a) => d === a || d.endsWith(`.${a}`))) return true
  const tld = d.slice(d.lastIndexOf('.') + 1)
  return RESERVED_TLDS.includes(tld)
}

export function checkEmails(file: string, text: string): Finding[] {
  const out: Finding[] = []
  const seen = new Set<string>()
  for (const m of text.matchAll(EMAIL)) {
    const domain = (m[1] ?? '').toLowerCase()
    const local = m[0].slice(0, m[0].length - domain.length - 1)
    if (isAllowedEmail(local, domain) || seen.has(domain)) continue
    seen.add(domain)
    out.push({ check: 'email', file, message: `email address on a non-example domain (@${domain})` })
  }
  return out
}

export function checkFileSize(file: string, bytes: number, max: number = MAX_FIXTURE_BYTES): Finding[] {
  if (bytes <= max) return []
  const mb = (n: number): string => (n / (1024 * 1024)).toFixed(1)
  return [{ check: 'size', file, message: `${mb(bytes)} MB exceeds the ${mb(max)} MB fixture limit` }]
}

/** derived.json must declare demo === true. Unparseable JSON is a failure too. */
export function checkDemoFlag(file: string, text: string): Finding[] {
  try {
    const parsed: unknown = JSON.parse(text)
    const demo = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).demo : undefined
    if (demo === true) return []
    return [{ check: 'demo-flag', file, message: 'derived dataset does not declare demo === true' }]
  } catch {
    return [{ check: 'demo-flag', file, message: 'derived dataset is not valid JSON' }]
  }
}

/** Absolute home paths and paths into the real data directory leak who ran the tool and where the data lives. */
export function checkHomePaths(file: string, text: string): Finding[] {
  const out: Finding[] = []
  if (HOME_PATH.test(text)) out.push({ check: 'home-path', file, message: 'absolute home directory path (use a relative path or ~)' })
  if (DATA_DIR_PATH.test(text)) out.push({ check: 'home-path', file, message: 'path into the real data directory contents' })
  return out
}

function walk(value: unknown, visit: (key: string | null, v: unknown) => void, key: string | null = null): void {
  visit(key, value)
  if (Array.isArray(value)) for (const item of value) walk(item, visit, null)
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) walk(v, visit, k)
  }
}

function userIdFindings(file: string, parsed: unknown): Finding[] {
  const badUsers = new Set<string>()
  walk(parsed, (key, v) => {
    if (key !== null && /user[-_]?id$/i.test(key) && v !== DEMO_USER_ID) badUsers.add(String(v))
  })
  return [...badUsers].map((u) => ({ check: 'synthetic-id' as const, file, message: `user id is not "${DEMO_USER_ID}" (${redact(u)})` }))
}

/**
 * Every key ending in `userId`, `user_id` or `user-id` (any case) in a JSON document must hold the demo user. Text that is not JSON has no
 * keys to check and yields nothing (the file is still scanned by every text check).
 */
export function checkUserIds(file: string, text: string): Finding[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  return userIdFindings(file, parsed)
}

/**
 * Session ids and user ids must be synthetic. Any `SE-...` reference anywhere in the text must match the
 * generator pattern (a trailing `#v0` style suffix is ignored), every user id key must be demo-user,
 * and the `id` of each entry in a top-level array or in `sessions` must be a synthetic session id.
 */
export function checkSyntheticIds(file: string, text: string): Finding[] {
  const out: Finding[] = []
  const bad = new Set<string>()
  for (const m of text.matchAll(SESSION_REF)) {
    if (!SYNTHETIC_SESSION_ID.test(m[0])) bad.add(m[0])
  }
  for (const id of bad) out.push({ check: 'synthetic-id', file, message: `session id does not match the synthetic pattern (${redact(id)})` })

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return [...out, { check: 'synthetic-id', file, message: 'fixture is not valid JSON' }]
  }
  out.push(...userIdFindings(file, parsed))

  const lists: unknown[] = []
  if (Array.isArray(parsed)) lists.push(parsed)
  else if (typeof parsed === 'object' && parsed !== null) {
    const s = (parsed as Record<string, unknown>).sessions
    if (Array.isArray(s)) lists.push(s)
  }
  let badIds = 0
  for (const list of lists) {
    for (const row of list as unknown[]) {
      const id = typeof row === 'object' && row !== null ? (row as Record<string, unknown>).id : undefined
      if (typeof id !== 'string' || !SYNTHETIC_SESSION_ID.test(id)) badIds++
    }
  }
  if (badIds > 0) out.push({ check: 'synthetic-id', file, message: `${badIds} session entries have a missing or non-synthetic id` })
  return out
}

// ---------------------------------------------------------------------------------- .gitignore

interface IgnoreRule {
  /** directory of the .gitignore, relative to the root, '' for the root, else ending in '/' */
  base: string
  negate: boolean
  dirOnly: boolean
  re: RegExp
}

function globToRegex(glob: string): string {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slashAfter = glob[i + 2] === '/'
        out += slashAfter ? '(?:.*/)?' : '.*'
        i += slashAfter ? 2 : 1
      } else out += '[^/]*'
    } else if (c === '?') out += '[^/]'
    else if (c === '[') {
      const close = glob.indexOf(']', i + 1)
      if (close < 0) out += '\\['
      else {
        out += `[${glob.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`
        i = close
      }
    } else if (c === '\\' && i + 1 < glob.length) {
      out += (glob[i + 1] as string).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      i++
    } else out += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  }
  return out
}

/** Parse one .gitignore file (gitignore(5): negation, anchoring, directory-only, *, **, ?). */
export function parseGitignore(text: string, base = ''): IgnoreRule[] {
  const rules: IgnoreRule[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.replace(/(?<!\\)\s+$/, '')
    if (line === '' || line.startsWith('#')) continue
    let negate = false
    if (line.startsWith('!')) {
      negate = true
      line = line.slice(1)
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1)
    let dirOnly = false
    if (line.endsWith('/')) {
      dirOnly = true
      line = line.slice(0, -1)
    }
    if (line === '') continue
    const anchored = line.includes('/')
    if (line.startsWith('/')) line = line.slice(1)
    const body = globToRegex(line)
    const re = new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`)
    rules.push({ base, negate, dirOnly, re })
  }
  return rules
}

function isIgnored(rules: readonly IgnoreRule[], rel: string, isDir: boolean): boolean {
  let ignored = false
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue
    if (r.base !== '' && !rel.startsWith(r.base)) continue
    if (r.re.test(rel.slice(r.base.length))) ignored = !r.negate
  }
  return ignored
}

/**
 * Every file that would be committed, as paths relative to the root with forward slashes, sorted.
 * Honours every .gitignore in the tree; never enters .git; does not follow symbolic links (they are
 * returned in `links`).
 */
export function collectCandidateFiles(root: string): { files: string[]; links: string[] } {
  const files: string[] = []
  const links: string[] = []
  const visit = (dirRel: string, inherited: readonly IgnoreRule[]): void => {
    const dirAbs = join(root, dirRel)
    let rules = inherited
    const gi = join(dirAbs, '.gitignore')
    if (existsSync(gi)) rules = [...inherited, ...parseGitignore(readFileSync(gi, 'utf8'), dirRel)]
    const entries = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const e of entries) {
      if (e.name === '.git') continue
      const rel = `${dirRel}${e.name}`
      if (e.isSymbolicLink()) {
        if (!isIgnored(rules, rel, false)) links.push(rel)
        continue
      }
      if (e.isDirectory()) {
        if (!isIgnored(rules, rel, true)) visit(`${rel}/`, rules)
      } else if (e.isFile() && !isIgnored(rules, rel, false)) files.push(rel)
    }
  }
  if (existsSync(root)) visit('', [])
  return { files: files.sort(), links: links.sort() }
}

/** Every file the guard scans, as absolute paths, sorted. */
export function collectFiles(root: string): string[] {
  return collectCandidateFiles(root).files.map((rel) => join(root, rel))
}

/** Kept for compatibility: the same candidate set as collectFiles. */
export function collectRepoFiles(root: string): string[] {
  return collectFiles(root)
}

/** True when the file looks binary (a NUL byte in its first 8000 bytes). */
export function isBinaryFile(abs: string): boolean {
  const fd = openSync(abs, 'r')
  try {
    const buf = Buffer.alloc(BINARY_SNIFF_BYTES)
    const n = readSync(fd, buf, 0, BINARY_SNIFF_BYTES, 0)
    return buf.subarray(0, n).includes(0)
  } finally {
    closeSync(fd)
  }
}

export function runChecks(root: string): CheckReport {
  const findings: Finding[] = []
  const skipped: { file: string; reason: string }[] = []
  const { files, links } = collectCandidateFiles(root)
  for (const l of links) skipped.push({ file: l, reason: 'symbolic link, not followed' })
  let scanned = 0
  for (const rel of files) {
    const abs = join(root, rel)
    if (rel.startsWith('fixtures/')) findings.push(...checkFileSize(rel, statSync(abs).size))
    if (isBinaryFile(abs)) {
      skipped.push({ file: rel, reason: 'binary' })
      continue
    }
    scanned++
    const text = readFileSync(abs, 'utf8')
    findings.push(...checkLiveTokens(rel, text), ...checkTokenPrefixes(rel, text), ...checkEmails(rel, text))
    if (!HOME_PATH_EXEMPT.has(rel)) findings.push(...checkHomePaths(rel, text))
    if (rel === 'fixtures/demo/derived.json') findings.push(...checkDemoFlag(rel, text))
    if (/^fixtures\/.+\.json$/.test(rel)) findings.push(...checkSyntheticIds(rel, text))
    else if (rel.endsWith('.json')) findings.push(...checkUserIds(rel, text))
  }
  if (!existsSync(join(root, 'fixtures/demo/derived.json')) || !lstatSync(join(root, 'fixtures/demo/derived.json')).isFile()) {
    findings.push({ check: 'demo-flag', file: 'fixtures/demo/derived.json', message: 'file is missing; run the derive stage on the demo sessions' })
  }
  return { findings, filesScanned: scanned, skipped }
}

export function formatReport(report: CheckReport): string {
  const skipped = report.skipped ?? []
  const skipLines = skipped.length === 0 ? [] : [`  skipped ${skipped.length} files:`, ...skipped.map((s) => `    ${s.file} (${s.reason})`)]
  if (report.findings.length === 0) {
    return [`check-fixtures: PASS (${report.filesScanned} files scanned, 0 findings)`, ...skipLines].join('\n')
  }
  const lines = report.findings.map((f) => `  [${f.check}] ${f.file}: ${f.message}`)
  return [`check-fixtures: FAIL (${report.findings.length} findings in ${report.filesScanned} files)`, ...lines, ...skipLines].join('\n')
}

/** CLI entry. Returns the process exit code. */
export function main(argv: string[], log: (s: string) => void = console.log): number {
  const root = resolve(argv[0] ?? fileURLToPath(new URL('..', import.meta.url)))
  const report = runChecks(root)
  log(formatReport(report))
  return report.findings.length === 0 ? 0 : 1
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2))
