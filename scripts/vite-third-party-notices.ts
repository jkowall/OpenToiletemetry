/**
 * Vite (Rollup or Rolldown) plugin: third-party licence notices for a browser bundle.
 *
 * Which packages are listed does not depend on the bundler's module ids. Published ESM often
 * ships another package's code inside its own prebuilt dist file (Plot carries isoformat and
 * interval-tree-1d, which carries binary-search-bounds; d3-array carries internmap), and such
 * embedded code has no module id of its own. So the list is the DEPENDENCY CLOSURE of what the
 * entry points import:
 *
 *  1. the entry points (the build input; an index.html contributes its module scripts) are
 *     scanned statically, following relative imports, package imports and literal import.meta.glob patterns
 *     through the project's own files, and every bare package import is recorded;
 *  2. each imported package is resolved through node_modules and its package.json
 *     dependencies (and installed optionalDependencies) are walked the same way, transitively;
 *  3. packages that emitted modules into the bundle are added as well (belt and braces);
 *  4. the bundler's own runtime helpers, which it injects as virtual modules with no node_modules
 *     path (`\0rolldown/runtime.js`, `\0vite/preload-helper.js`, `\0vite/modulepreload-polyfill.js`),
 *     are mapped to the installed package that owns them (see bundlerHelperRoots). A virtual module
 *     that no installed package owns fails the build, so a new injected helper cannot ship unlisted.
 *
 * Some packages carry code from an upstream project whose copyright lines appear only in that
 * file's header, not in the package's licence file. EMBEDDED_UPSTREAM_CODE names those files; the
 * header's copyright lines are read from the installed file at build time and printed under the
 * package's entry, with the upstream licence and its full text (kept under scripts/licenses/) when
 * that licence is established. The build fails if the file, its copyright lines or the licence
 * text are gone.
 *
 * Each package's licence text (a LICENSE, LICENCE or COPYING file, in any case and with any
 * extension; the package.json licence field when no file exists) goes into one plain-text file
 * (THIRD_PARTY_NOTICES.txt by default) in the build output.
 *
 * The build FAILS when a package has no licence information, a licence outside the
 * permissive allow-list, an MPL-2.0 licence without its notice text, or when the emitted file
 * does not cover the whole expected closure (checked by parsing the rendered file, so the
 * check also applies to notices written by another generator: see noticesCoverageProblems).
 * SPDX expressions are read simply: "A OR B" passes when either side is allowed, "A AND B"
 * only when both are.
 */
import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

export const DEFAULT_ALLOWED_LICENSES: readonly string[] = [
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'MPL-2.0',
  'CC0-1.0',
  'Unlicense',
]

export interface ThirdPartyNoticesOptions {
  /** output file name inside the build output; default THIRD_PARTY_NOTICES.txt */
  fileName?: string
  /** SPDX ids that may be bundled; default DEFAULT_ALLOWED_LICENSES */
  allow?: readonly string[]
  /**
   * entry files to scan for package imports; default: the build input (for Vite, the
   * index.html of the root). Paths are absolute or relative to the working directory.
   */
  entries?: readonly string[]
  /** text placed above the list (for example the project's own licence line) */
  header?: string
}

export interface BundledPackage {
  name: string
  version: string
  /** SPDX expression from package.json, or null */
  license: string | null
  /** where the source can be obtained (repository, else homepage, else the npm page) */
  source: string
  /** licence file text, or null when the package ships none */
  licenseText: string | null
  /** name of the licence file the text came from */
  licenseFile: string | null
  /** notices for upstream code embedded in this package (EMBEDDED_UPSTREAM_CODE), printed after the licence */
  embeddedNotice?: string
  /** why the embedded notice could not be read; a build problem */
  embeddedNoticeProblem?: string
}

/**
 * Files inside a package that are, by their own header, modified from another project whose
 * copyright lines the package's licence file does not repeat.
 */
export interface EmbeddedUpstreamCode {
  /** npm package name */
  package: string
  /** file inside the package whose leading comment carries the upstream copyright lines */
  file: string
  /** what the code is and where it came from; printed above the copyright lines */
  description: string
  /** what is known about the upstream licence and how it was established; printed below the copyright lines */
  licenseNote: string
  /** SPDX id of the upstream licence, when established; printed with the licence text */
  license?: string
  /** absolute path of the full licence text to print for this file; required when license is set */
  licenseTextFile?: string
}

/** Licence texts kept in the repository, for embedded code whose package does not ship them. */
const LICENSE_TEXT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'licenses')

export const EMBEDDED_UPSTREAM_CODE: readonly EmbeddedUpstreamCode[] = [
  {
    package: 'gifenc',
    file: 'src/pnnquant2.js',
    description:
      "gifenc's colour quantizer (src/pnnquant2.js, the quantize function) is, by its own header, modified from\n" +
      'PnnQuant.js, https://github.com/mcychan/PnnQuant.js (src/pnnquant.js). Its header carries these notices:',
    licenseNote:
      "gifenc's LICENSE.md (above) names only gifenc's author and states no separate licence for this code. PnnQuant.js\n" +
      'is licensed under the Mozilla Public License 2.0 (MPL-2.0): its repository carries an MPL-2.0 LICENSE file\n' +
      'today, and the Internet Archive capture of the repository page of 6 November 2020 already shows MPL-2.0. This\n' +
      'file is therefore distributed here under MPL-2.0, unmodified from the gifenc package, whose npm distribution\n' +
      '(src/pnnquant2.js) is its Source Code Form: https://www.npmjs.com/package/gifenc . The repository history of\n' +
      'PnnQuant.js was restarted in July 2023, so the exact revision gifenc copied cannot be compared with it.',
    license: 'MPL-2.0',
    licenseTextFile: join(LICENSE_TEXT_DIR, 'MPL-2.0.txt'),
  },
]

/** The copyright lines of a file's leading comment block(s), trimmed. */
export function headerCopyrightLines(source: string): string[] {
  const head = /^(?:\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/))+/.exec(source)?.[0] ?? ''
  return head
    .split('\n')
    .map((l) => l.replace(/^\s*(?:\/\/|\/\*+|\*)?\s*/, '').replace(/\s*\*\/\s*$/, '').trim())
    .filter((l) => /^copyright\b/i.test(l))
}

/** The embedded-upstream notice for a package directory, or a problem when the named file or its lines are gone. */
export function embeddedUpstreamNotice(
  root: string,
  name: string,
  table: readonly EmbeddedUpstreamCode[] = EMBEDDED_UPSTREAM_CODE,
): { text: string | null; problem: string | null } {
  const entries = table.filter((e) => e.package === name)
  if (entries.length === 0) return { text: null, problem: null }
  const parts: string[] = []
  for (const e of entries) {
    let lines: string[] = []
    try {
      lines = headerCopyrightLines(readFileSync(join(root, e.file), 'utf8'))
    } catch {
      return { text: null, problem: `${name}: ${e.file} (embedded upstream code) is missing; review EMBEDDED_UPSTREAM_CODE` }
    }
    if (lines.length === 0) return { text: null, problem: `${name}: ${e.file} no longer carries upstream copyright lines; review EMBEDDED_UPSTREAM_CODE` }
    const block = ['Embedded upstream code', e.description, '', ...lines.map((l) => `  ${l}`), '', e.licenseNote]
    if (e.license !== undefined) {
      let text: string
      try {
        text = readFileSync(e.licenseTextFile ?? '', 'utf8').trimEnd()
      } catch {
        return { text: null, problem: `${name}: the ${e.license} licence text for ${e.file} (embedded upstream code) is missing; review EMBEDDED_UPSTREAM_CODE` }
      }
      if (/\bMPL-2\.0\b/.test(e.license) && !/^Mozilla Public License Version 2\.0/.test(text)) {
        return { text: null, problem: `${name}: the licence text for ${e.file} is not the MPL-2.0 text; review EMBEDDED_UPSTREAM_CODE` }
      }
      block.push('', `Licence of ${e.file}: ${e.license}. Its full text follows.`, '', text)
    }
    parts.push(block.join('\n'))
  }
  return { text: parts.join('\n\n'), problem: null }
}

const LICENSE_FILE = /^(licen[cs]e|copying)([-._].*)?$/i

/** Package root directory of a module id inside node_modules, or null for project files. */
export function packageRootOf(id: string): string | null {
  const clean = id.replace(/^\0+/, '').split('?')[0] ?? ''
  const norm = clean.split(sep).join('/')
  const marker = '/node_modules/'
  const at = norm.lastIndexOf(marker)
  if (at < 0) return null
  const rest = norm.slice(at + marker.length).split('/')
  const first = rest[0]
  if (!first) return null
  const parts = first.startsWith('@') ? [first, rest[1]] : [first]
  if (parts.some((p) => !p)) return null
  return `${norm.slice(0, at + marker.length)}${parts.join('/')}`
}

function licenseField(pkg: Record<string, unknown>): string | null {
  const l = pkg.license
  if (typeof l === 'string' && l.trim()) return l.trim()
  if (l && typeof l === 'object' && typeof (l as { type?: unknown }).type === 'string') return (l as { type: string }).type
  const ls = pkg.licenses
  if (Array.isArray(ls)) {
    const types = ls.flatMap((x) => (x && typeof x === 'object' && typeof (x as { type?: unknown }).type === 'string' ? [(x as { type: string }).type] : []))
    if (types.length > 0) return types.length === 1 ? (types[0] as string) : `(${types.join(' OR ')})`
  }
  return null
}

function sourceOf(pkg: Record<string, unknown>, name: string): string {
  const repo = pkg.repository
  let url: string | null = null
  if (typeof repo === 'string') url = repo
  else if (repo && typeof repo === 'object' && typeof (repo as { url?: unknown }).url === 'string') url = (repo as { url: string }).url
  if (url) {
    url = url.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '')
    if (/^github:/.test(url)) url = `https://github.com/${url.slice(7)}`
    else if (/^[\w.-]+\/[\w.-]+$/.test(url)) url = `https://github.com/${url}`
    return url
  }
  if (typeof pkg.homepage === 'string' && pkg.homepage) return pkg.homepage
  return `https://www.npmjs.com/package/${name}`
}

/** Read one package's notice data from its root directory. */
export function readPackage(root: string): BundledPackage | null {
  const pj = join(root, 'package.json')
  if (!existsSync(pj)) return null
  let pkg: Record<string, unknown>
  try {
    pkg = JSON.parse(readFileSync(pj, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
  const name = typeof pkg.name === 'string' ? pkg.name : root.split('/').slice(-2).join('/')
  let licenseFile: string | null = null
  let licenseText: string | null = null
  const files = readdirSync(root)
    .filter((f) => LICENSE_FILE.test(f))
    .sort()
  for (const f of files) {
    const p = join(root, f)
    try {
      if (!statSync(p).isFile()) continue
      licenseText = readFileSync(p, 'utf8').trim()
      licenseFile = f
      break
    } catch {
      // unreadable: try the next candidate
    }
  }
  const embedded = embeddedUpstreamNotice(root, name)
  return {
    name,
    version: typeof pkg.version === 'string' ? pkg.version : 'unknown',
    license: licenseField(pkg),
    source: sourceOf(pkg, name),
    licenseText,
    licenseFile,
    ...(embedded.text !== null ? { embeddedNotice: embedded.text } : {}),
    ...(embedded.problem !== null ? { embeddedNoticeProblem: embedded.problem } : {}),
  }
}

/** True when the SPDX expression is satisfied by the allow-list (OR: either; AND: both). */
export function licenseAllowed(expr: string, allow: readonly string[]): boolean {
  const ok = new Set(allow.map((a) => a.toLowerCase()))
  const flat = expr.replace(/[()]/g, ' ').trim()
  if (!flat) return false
  return flat.split(/\s+OR\s+/i).some((alt) =>
    alt
      .split(/\s+AND\s+/i)
      .map((t) => t.trim().replace(/\+$/, '').toLowerCase())
      .every((t) => t !== '' && ok.has(t)),
  )
}

/**
 * True when the expression is allowed only through MPL-2.0, whose terms require the licence
 * notice to travel with the code (a package.json field alone is not enough).
 */
function needsNoticeText(expr: string, allow: readonly string[]): boolean {
  if (!/\bMPL-2\.0\b/i.test(expr)) return false
  return !licenseAllowed(expr, allow.filter((a) => a.toLowerCase() !== 'mpl-2.0'))
}

/** Problems that must fail the build, one line each (empty when the set is acceptable). */
export function licenseProblems(pkgs: readonly BundledPackage[], allow: readonly string[] = DEFAULT_ALLOWED_LICENSES): string[] {
  const out: string[] = []
  for (const p of pkgs) {
    if (p.license === null && p.licenseText === null) out.push(`${p.name}@${p.version}: no licence information (no licence field and no licence file)`)
    else if (p.license === null) out.push(`${p.name}@${p.version}: no SPDX licence field, so the licence cannot be checked against the allow-list`)
    else if (!licenseAllowed(p.license, allow)) out.push(`${p.name}@${p.version}: licence "${p.license}" is not in the allow-list (${allow.join(', ')})`)
    else if (needsNoticeText(p.license, allow) && p.licenseText === null) out.push(`${p.name}@${p.version}: licence "${p.license}" (MPL-2.0) must ship with its notice, but the package has no licence file`)
    if (p.embeddedNoticeProblem) out.push(`${p.name}@${p.version}: ${p.embeddedNoticeProblem}`)
  }
  return out
}

/**
 * The core licence of a build tool whose runtime helpers were injected, without the licences of
 * the third-party code the tool bundles into its own published files. vite's LICENSE.md opens with
 * a "# Vite core license" section and then reproduces the licence of every dependency of its dev
 * server and build tooling under further headings; none of that code is in a browser bundle, which
 * carries only the injected helpers. The text is cut before the second markdown heading; a file
 * with fewer than two headings is returned as is. `cut` is the number of lines removed.
 */
export function helperCoreLicense(text: string): { text: string; cut: number } {
  const lines = text.split('\n')
  const headings = lines.flatMap((l, i) => (/^#{1,6} /.test(l) ? [i] : []))
  const second = headings[1]
  if (second === undefined) return { text, cut: 0 }
  const core = lines.slice(0, second).join('\n').trimEnd()
  if (!/\S/.test(core.replace(/^#{1,6} [^\n]*$/gm, ''))) return { text, cut: 0 }
  return { text: core, cut: lines.length - second }
}

/**
 * The notices file text. Packages are sorted by name, then version. `helpers` names the packages
 * listed only because the bundler injected their runtime helpers (see bundlerHelperRoots): they
 * are counted apart from the dependency closure, and their licence text is cut to its core
 * section (helperCoreLicense).
 */
export function renderNotices(pkgs: readonly BundledPackage[], header = '', helpers: readonly string[] = []): string {
  const sorted = [...pkgs].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  const helperSet = new Set(helpers)
  const helperNames = [...new Set(sorted.filter((p) => helperSet.has(p.name)).map((p) => p.name))].sort()
  const helperEntries = sorted.filter((p) => helperSet.has(p.name)).length
  const closureCount = sorted.length - helperEntries
  const rule = '='.repeat(72)
  const lines: string[] = []
  if (header) lines.push(header.trim(), '')
  lines.push(
    'Third-party software bundled in this build',
    '',
    `This file lists every npm package that the app's code in this build can come from (${closureCount} ${closureCount === 1 ? 'package' : 'packages'}):`,
    'the packages the app imports and everything they depend on, including code that one package ships inside',
    'another\'s prebuilt files. Each entry gives the licence and where the source code can be obtained.',
    '',
  )
  if (helperNames.length > 0) {
    const tools = helperNames.length === 1 ? '1 build tool' : `${helperNames.length} build tools`
    lines.push(
      `It also lists ${tools} whose runtime helpers the bundler injected into this build: ${helperNames.join(', ')}.`,
      `For these, only the core licence is reproduced: their licence files also cover the third-party code they`,
      'bundle into their own dev server and build tooling, which is not part of this build.',
      '',
    )
  }
  for (const p of sorted) {
    lines.push(rule, `${p.name} ${p.version}`, `License: ${p.license ?? 'see the licence text below'}`, `Source: ${p.source}`, rule, '')
    if (p.licenseText !== null && helperSet.has(p.name)) {
      const core = helperCoreLicense(p.licenseText)
      lines.push(core.text, '')
      if (core.cut > 0) {
        lines.push(
          `(${p.licenseFile ?? 'The licence file'} continues with the licences of the third-party code ${p.name} bundles into its own`,
          'dev server and build tooling. That code is not part of this build, so those sections are not reproduced.)',
          '',
        )
      }
    } else {
      lines.push(p.licenseText ?? `No licence file is shipped with this package; its package.json declares "${p.license ?? 'nothing'}".`, '')
    }
    if (p.embeddedNotice) lines.push(p.embeddedNotice, '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/** Package roots behind a set of module ids (deduplicated). */
export function packageRoots(ids: Iterable<string>): string[] {
  const roots = new Set<string>()
  for (const id of ids) {
    const r = packageRootOf(id)
    if (r) roots.add(r)
  }
  return [...roots]
}

/**
 * Packages that own the bundler's injected runtime helpers. Vite and Rolldown add modules such as
 * `\0rolldown/runtime.js` and `\0vite/preload-helper.js` to the output: virtual ids with no
 * node_modules path, whose code is the named package's own (MIT, VoidZero Inc.). Each virtual id
 * that is not a project file and not inside node_modules is mapped to the package its first path
 * segment names, resolved from `fromDir` (and, failing that, from the vite package, which depends
 * on rolldown). An id that no installed package owns is a problem, so an unknown helper fails the
 * build rather than shipping unlisted.
 */
export function bundlerHelperRoots(ids: Iterable<string>, fromDir: string): { roots: string[]; names: string[]; problems: string[] } {
  const roots = new Set<string>()
  const names = new Set<string>()
  const problems: string[] = []
  const viteDir = resolvePackageDir('vite', fromDir)
  for (const id of ids) {
    if (!id.startsWith('\0')) continue
    if (packageRootOf(id)) continue
    const rest = (id.replace(/^\0+/, '').split('?')[0] ?? '')
    if (rest.startsWith('/') || /^[A-Za-z]:[\\/]/.test(rest)) continue // a project file behind a plugin prefix
    const name = packageNameOf(rest)
    const dir = name ? (resolvePackageDir(name, fromDir) ?? (viteDir ? resolvePackageDir(name, viteDir) : null)) : null
    if (!name || !dir) {
      problems.push(`virtual module "${rest}": injected into the bundle, but no installed package owns it`)
      continue
    }
    roots.add(dir)
    names.add(name)
  }
  return { roots: [...roots], names: [...names].sort(), problems }
}

/** Module ids of one output chunk, from whichever field the bundler provides. */
function chunkModuleIds(chunk: unknown): string[] {
  const c = chunk as { type?: string; moduleIds?: unknown; modules?: unknown }
  if (c.type !== 'chunk') return []
  if (Array.isArray(c.moduleIds)) return c.moduleIds.filter((x): x is string => typeof x === 'string')
  if (c.modules && typeof c.modules === 'object') return Object.keys(c.modules)
  return []
}

// ---------------------------------------------------------------------------------------------
// The expected set: what the entry points import, closed over package.json dependencies.
// ---------------------------------------------------------------------------------------------

const BUILTINS = new Set(builtinModules)

/** npm package name of a bare import specifier, or null for relative, absolute, builtin or virtual ones. */
export function packageNameOf(specifier: string): string | null {
  const s = specifier.split('?')[0] ?? ''
  if (!s || s.startsWith('.') || s.startsWith('/') || s.startsWith('\0') || s.startsWith('#')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null // node:, virtual:, data:, https:
  if (BUILTINS.has(s) || BUILTINS.has(s.split('/')[0] ?? '')) return null
  const parts = s.split('/')
  const name = s.startsWith('@') ? (parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : null) : (parts[0] ?? null)
  return name && /^(@[\w.-]+\/)?[\w.-]+$/.test(name) ? name : null
}

/** Source text without comments (strings are kept; good enough to find import statements). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
}

/** True when an import clause names types only (`import type X`, `import { type A, type B }`). */
function typeOnly(clause: string): boolean {
  const c = clause.trim()
  if (/^type\s/.test(c)) return true
  const braces = c.match(/^\{([^}]*)\}$/)
  if (!braces) return false
  const items = (braces[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  return items.length > 0 && items.every((x) => /^type\s/.test(x))
}

export interface ScannedImports {
  /** bare specifiers with the project file that imports each */
  bare: { specifier: string; importer: string }[]
  /** project files visited */
  files: string[]
  /** project imports that could not be resolved to a file */
  unresolved: { specifier: string; importer: string }[]
}

const RESOLVE_SUFFIXES = ['', '.ts', '.js', '.mjs', '.svelte', '.svelte.ts', '.svelte.js', '/index.ts', '/index.js']
const SCANNABLE = /\.(m?[jt]s|svelte|html)$/

function resolveLocal(spec: string, importer: string): string | null {
  const clean = spec.split('?')[0] ?? ''
  if (clean.startsWith('#')) {
    try {
      return createRequire(importer).resolve(clean)
    } catch {
      return null
    }
  }
  const base = isAbsolute(clean) ? clean : resolve(dirname(importer), clean)
  for (const suffix of RESOLVE_SUFFIXES) {
    const p = base + suffix
    try {
      if (statSync(p).isFile()) return p
    } catch {
      // try the next suffix
    }
  }
  return null
}

/**
 * Statically scan entry files and the project files they reach (relative imports, dynamic
 * imports, re-exports, `new URL('./x', import.meta.url)`, literal import.meta.glob patterns,
 * an html file's module scripts) and collect every bare package import. Type-only imports are
 * skipped; files inside node_modules are not entered (packages are walked by dependency).
 */
export function scanEntryImports(entries: readonly string[]): ScannedImports {
  const bare: ScannedImports['bare'] = []
  const unresolved: ScannedImports['unresolved'] = []
  const seen = new Set<string>()
  const queue = entries.map((e) => resolve(e))
  while (queue.length > 0) {
    const file = queue.shift() as string
    if (seen.has(file)) continue
    seen.add(file)
    if (!SCANNABLE.test(file) || file.split(sep).includes('node_modules')) continue
    let src: string
    try {
      src = stripComments(readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    const specs: string[] = []
    if (file.endsWith('.html')) {
      for (const m of src.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) specs.push(m[1] as string)
    } else {
      // .svelte components compile to imports of svelte's runtime
      if (file.endsWith('.svelte') || /\.svelte\.[jt]s$/.test(file)) specs.push('svelte')
      for (const m of src.matchAll(/(?:^|[;\n}])\s*import\s+([^'";]*?)\s+from\s*['"]([^'"]+)['"]/g)) {
        if (!typeOnly(m[1] as string)) specs.push(m[2] as string)
      }
      for (const m of src.matchAll(/(?:^|[;\n}])\s*import\s*['"]([^'"]+)['"]/g)) specs.push(m[1] as string)
      for (const m of src.matchAll(/(?:^|[;\n}])\s*export\s+([^'";]*?)\s+from\s*['"]([^'"]+)['"]/g)) {
        if (!typeOnly(m[1] as string)) specs.push(m[2] as string)
      }
      for (const m of src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*[,)]/g)) specs.push(m[1] as string)
      for (const m of src.matchAll(/new\s+URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g)) specs.push(m[1] as string)
      for (const m of src.matchAll(/import\.meta\.glob(?:<[^>]*>)?\(\s*(\[[^\]]*\]|['"][^'"]+['"])/g)) {
        for (const g of (m[1] as string).matchAll(/['"]([^'"]+)['"]/g)) {
          const pattern = g[1] as string
          if (pattern.startsWith('!')) continue
          if (!/[*?{[]/.test(pattern)) specs.push(pattern)
          else for (const hit of globSync(pattern, { cwd: dirname(file) })) specs.push(`./${hit.split(sep).join('/')}`)
        }
      }
    }
    for (const spec of specs) {
      const name = packageNameOf(spec)
      if (name) {
        bare.push({ specifier: spec, importer: file })
        continue
      }
      if (!spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('#')) continue // builtins, virtual modules
      const target = resolveLocal(spec, file)
      if (target) queue.push(target)
      else unresolved.push({ specifier: spec, importer: file })
    }
  }
  return { bare, files: [...seen], unresolved }
}

/** Directory of package `name` as Node resolves it from `fromDir` (walking up node_modules), or null. */
export function resolvePackageDir(name: string, fromDir: string): string | null {
  let dir = resolve(fromDir)
  for (;;) {
    if (!dir.endsWith(`${sep}node_modules`)) {
      const candidate = join(dir, 'node_modules', name)
      if (existsSync(join(candidate, 'package.json'))) return candidate
    }
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

export interface DependencyClosure {
  /** package root directories, deduplicated */
  roots: string[]
  /** imports or required dependencies that are not installed, one line each */
  missing: string[]
}

/**
 * The package roots reachable from the scanned imports through package.json `dependencies`
 * (and `optionalDependencies` that are installed), resolved as Node does from each owner.
 */
export function dependencyClosure(imports: readonly { specifier: string; importer: string }[]): DependencyClosure {
  const roots = new Set<string>()
  const missing: string[] = []
  const queue: string[] = []
  for (const { specifier, importer } of imports) {
    const name = packageNameOf(specifier)
    if (!name) continue
    const dir = resolvePackageDir(name, dirname(importer))
    if (dir) queue.push(dir)
    else missing.push(`${name}: imported by ${importer} but not installed`)
  }
  while (queue.length > 0) {
    const root = queue.shift() as string
    if (roots.has(root)) continue
    roots.add(root)
    let pkg: { name?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
    try {
      pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as typeof pkg
    } catch {
      missing.push(`${root}: unreadable package.json`)
      continue
    }
    const optional = pkg.optionalDependencies ?? {}
    for (const dep of Object.keys({ ...pkg.dependencies, ...optional })) {
      const dir = resolvePackageDir(dep, root)
      if (dir) queue.push(dir)
      else if (!Object.hasOwn(optional, dep)) missing.push(`${dep}: dependency of ${pkg.name ?? root} but not installed`)
    }
  }
  return { roots: [...roots], missing }
}

/** Entry files of a build input: a string, an array, or a record of names to files. */
export function inputEntries(input: unknown, root: string): string[] {
  const list = typeof input === 'string' ? [input] : Array.isArray(input) ? input : input && typeof input === 'object' ? Object.values(input) : []
  return list.filter((x): x is string => typeof x === 'string').map((x) => resolve(root, x))
}

/** The packages the notices for these entry points must cover (read, deduplicated by name@version). */
export function expectedPackages(entries: readonly string[]): { packages: BundledPackage[]; problems: string[] } {
  const scan = scanEntryImports(entries)
  const closure = dependencyClosure(scan.bare)
  const problems = [
    ...scan.unresolved.map((u) => `${u.specifier}: imported by ${u.importer} but not found`),
    ...closure.missing,
  ]
  const byKey = new Map<string, BundledPackage>()
  for (const root of closure.roots) {
    const p = readPackage(root)
    if (p) byKey.set(`${p.name}@${p.version}`, p)
    else problems.push(`${root}: no readable package.json`)
  }
  return { packages: [...byKey.values()], problems }
}

/** Entries of a rendered notices file: name, version and the licence line, with the section text. */
export function parseNotices(text: string): { name: string; version: string; license: string; body: string }[] {
  const rule = '='.repeat(72)
  const out: { name: string; version: string; license: string; body: string }[] = []
  const re = new RegExp(`^${rule}\\n(\\S+) (\\S+)\\nLicense: ([^\\n]*)\\nSource: [^\\n]*\\n${rule}\\n`, 'gm')
  const heads = [...text.matchAll(re)]
  heads.forEach((m, i) => {
    const end = i + 1 < heads.length ? (heads[i + 1]?.index ?? text.length) : text.length
    out.push({ name: m[1] as string, version: m[2] as string, license: m[3] as string, body: text.slice((m.index ?? 0) + m[0].length, end) })
  })
  return out
}

/**
 * Problems with a rendered notices file against the expected packages, one line each naming
 * the package: a package (name and version) that is missing, a licence that is not in the
 * allow-list, or an MPL-2.0 entry without the licence text. Works on any file in the
 * renderNotices format, whichever generator wrote it.
 */
export function noticesCoverageProblems(
  text: string,
  expected: readonly { name: string; version: string; embeddedNotice?: string }[],
  allow: readonly string[] = DEFAULT_ALLOWED_LICENSES,
): string[] {
  const entries = parseNotices(text)
  const listed = new Set(entries.map((e) => `${e.name}@${e.version}`))
  const out: string[] = []
  for (const p of [...expected].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!listed.has(`${p.name}@${p.version}`)) out.push(`${p.name}@${p.version}: missing from the notices`)
    else if (p.embeddedNotice) {
      const body = entries.find((e) => e.name === p.name && e.version === p.version)?.body ?? ''
      if (!body.includes(p.embeddedNotice)) out.push(`${p.name}@${p.version}: embedded upstream notice missing from the notices`)
    }
  }
  for (const e of entries) {
    if (!licenseAllowed(e.license, allow)) out.push(`${e.name}@${e.version}: licence "${e.license}" is not in the allow-list (${allow.join(', ')})`)
    else if (needsNoticeText(e.license, allow) && !/Mozilla Public License/i.test(e.body)) out.push(`${e.name}@${e.version}: MPL-2.0 without its licence notice`)
  }
  return out
}

export function thirdPartyNotices(opts: ThirdPartyNoticesOptions = {}): Plugin {
  const fileName = opts.fileName ?? 'THIRD_PARTY_NOTICES.txt'
  const allow = opts.allow ?? DEFAULT_ALLOWED_LICENSES
  let root = process.cwd()
  let entries: string[] = opts.entries ? opts.entries.map((e) => resolve(e)) : []
  return {
    name: 'otm-third-party-notices',
    apply: 'build',
    configResolved(config) {
      root = config.root
    },
    buildStart(options) {
      if (!opts.entries) entries = inputEntries(options.input, root)
    },
    generateBundle(_options, bundle) {
      const problems: string[] = []
      let scanFrom = entries
      if (scanFrom.length === 0 && typeof this.getModuleIds === 'function') {
        // hooks run without buildStart (a wrapping plugin): the bundler's own entry modules
        scanFrom = [...this.getModuleIds()].filter((id) => this.getModuleInfo(id)?.isEntry && isAbsolute(id) && existsSync(id))
      }
      const hasChunks = Object.values(bundle).some((c) => (c as { type?: string }).type === 'chunk')
      if (scanFrom.length === 0 && hasChunks) problems.push('no entry points to scan (pass the entries option)')
      const expected = expectedPackages(scanFrom)
      problems.push(...expected.problems)
      const byKey = new Map<string, BundledPackage>()
      for (const p of expected.packages) byKey.set(`${p.name}@${p.version}`, p)
      // packages that emitted modules are listed too, even if the closure somehow misses them
      const ids: string[] = []
      for (const chunk of Object.values(bundle)) ids.push(...chunkModuleIds(chunk))
      const helpers = bundlerHelperRoots(ids, root)
      problems.push(...helpers.problems)
      const helperPkgs: BundledPackage[] = []
      for (const helperRoot of helpers.roots) {
        const p = readPackage(helperRoot)
        if (p) {
          byKey.set(`${p.name}@${p.version}`, p)
          helperPkgs.push(p)
        } else problems.push(`${helperRoot}: no readable package.json`)
      }
      const emitted: BundledPackage[] = []
      for (const pkgRoot of packageRoots(ids)) {
        let found = readPackage(pkgRoot)
        // a directory inside node_modules without its own package.json: walk up to the owner
        let dir = dirname(pkgRoot)
        while (!found && dir.includes('node_modules') && dir !== dirname(dir)) {
          found = readPackage(dir)
          dir = dirname(dir)
        }
        if (found) {
          byKey.set(`${found.name}@${found.version}`, found)
          emitted.push(found)
        } else problems.push(`${pkgRoot}: no readable package.json`)
      }
      const pkgs = [...byKey.values()]
      problems.push(...licenseProblems(pkgs, allow))
      // a helper package that the app also reaches through its imports (or that emitted modules)
      // is part of the dependency closure: counted there, with its whole licence file
      const closureKeys = new Set([...expected.packages, ...emitted].map((p) => `${p.name}@${p.version}`))
      const helperOnly = helperPkgs.filter((p) => !closureKeys.has(`${p.name}@${p.version}`)).map((p) => p.name)
      const source = renderNotices(pkgs, opts.header, helperOnly)
      // the coverage check reads the rendered file, not the list it was rendered from
      problems.push(...noticesCoverageProblems(source, [...expected.packages, ...helperPkgs], allow))
      if (problems.length > 0) {
        this.error(`third-party notices: the build cannot ship these packages:\n  ${[...new Set(problems)].join('\n  ')}`)
      }
      this.emitFile({ type: 'asset', fileName, source })
    },
  }
}
