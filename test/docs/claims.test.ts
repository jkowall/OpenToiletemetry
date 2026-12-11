/**
 * Sentences in the docs that must stay true to the code. Each test names the finding it guards.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NON_AFFILIATION, RECONSTRUCTION_NOTE, WELLNESS_NOTE } from '../../src/contracts/legal.ts'
import { REGISTRY } from '../../src/derive/index.ts'
import { BRISTOL_UNKNOWN_LENGTH_REASON } from '../../src/derive/metrics/session.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8')
const flat = (rel: string): string => read(rel).replace(/\s+/g, ' ')
const EM_DASH = String.fromCharCode(0x2014)

describe('shared legal wording', () => {
  it('README states the disclaimer with the shared wording', () => {
    expect(flat('README.md')).toContain(NON_AFFILIATION)
    expect(flat('README.md')).toContain(WELLNESS_NOTE)
  })
  it('the FAQ describes the replay with the shared reconstruction note', () => {
    expect(flat('docs/FAQ.md')).toContain(RECONSTRUCTION_NOTE)
    expect(read('docs/FAQ.md')).not.toContain('not a reconstruction')
  })
})

describe('privacy claims (WORD-04)', () => {
  it('README never says derived data never leaves the machine, and names every opt-in path', () => {
    const t = flat('README.md')
    expect(t).not.toMatch(/never leaves the machine: [^.]*derived/i)
    const para = /Derived data leaves the machine only through[^\n]*/.exec(read('README.md'))?.[0] ?? ''
    for (const path of ['OTLP', 'MCP', 'connectors', 'exports']) expect(para, path).toContain(path)
  })
  it('PRIVACY.md names the opt-in paths in its data-flow summary', () => {
    const t = flat('docs/PRIVACY.md')
    expect(t).toContain('Derived data leaves only through a path you open yourself')
  })
})

// Release gates from the docs lane (serve-01/SEC-2, S4, C6, C7, M3, C8, S10, S3, F7, P1, P5, C4).
describe('serve access key (serve-01, SEC-2)', () => {
  it.each(['README.md', 'docs/PRIVACY.md', 'SECURITY.md'])('%s documents the fragment key, its header, the history caveat and the keyless demo', (f) => {
    const t = flat(f)
    expect(t).toContain('#k=')
    expect(t).toContain('X-OTM-Key')
    expect(t).not.toContain('?k=')
    expect(t).not.toMatch(/HttpOnly|SameSite/)
    expect(t).toMatch(/browser may keep (the printed )?(the )?address in its history|may stay in browser history/)
    expect(t).toMatch(/serve --demo`? (serves the synthetic demo[^.]*and )?needs no key/)
  })
})

describe('token kept out of shell history (S4)', () => {
  it.each(['README.md', 'SECURITY.md', 'docs/PRIVACY.md'])('%s shows only a no-echo way to set THRONE_TOKEN', (f) => {
    const t = flat(f)
    expect(t).toMatch(/read -rs/)
    expect(t).not.toMatch(/THRONE_TOKEN=[^"$\s`]/)
  })
  it('SECURITY.md no longer promises the token cannot land in shell history', () => {
    expect(flat('SECURITY.md')).not.toContain('cannot land in shell history')
  })
})

describe('modeled-value sourcing and bands (C6, C7)', () => {
  it('README calls the mass and speed ranges project assumptions, not literature ranges', () => {
    const t = flat('README.md')
    expect(t).not.toMatch(/literature range/i)
    expect(t).toContain('project assumptions')
    expect(t).toContain('scaled heuristically from about 2 cm/s at types 3 to 4')
  })
  it('the band promise is scoped to registry metrics and the replay exception is stated', () => {
    expect(flat('README.md')).not.toContain('Modeled values are never trended and always carry a band')
    expect(flat('README.md')).toContain('no band available')
    expect(flat('docs/FAQ.md')).not.toContain('Every modeled value shows')
    expect(flat('docs/ARCHITECTURE.md')).toContain('no band available')
  })
  it('the peak-flow fit is not called a band for the fitted mean (M3)', () => {
    for (const f of ['README.md', 'docs/FAQ.md', 'docs/METRIC_SPEC.md']) expect(flat(f), f).not.toMatch(/fitted mean|fitted-mean/)
  })
})

describe('probe report wording (C8)', () => {
  it('README states what the report discloses and does not call it safe', () => {
    const t = flat('README.md')
    expect(t).not.toContain('safe to paste')
    expect(t).not.toContain('counts and formats only')
    expect(t).toContain('quartiles of a flow and timing ratio')
    expect(flat('docs/BUILD_PLAN.md')).not.toContain('counts and formats only')
  })
})

describe('sync and API base (S10, S3)', () => {
  it.each(['README.md', 'PLAN.md', 'docs/BUILD_PLAN.md'])('%s states the 5 minute Retry-After limit', (f) => {
    expect(flat(f)).toMatch(/Retry-After` in full (for waits )?up to 5 minutes/)
  })
  it('README does not claim credential-shaped values are recognised in general', () => {
    expect(flat('README.md')).not.toContain('anything shaped like a credential')
    expect(flat('README.md')).toContain('any value that contains a Throne API token')
  })
  it.each(['README.md', 'SECURITY.md', 'docs/PRIVACY.md'])('%s says the Throne base has no path', (f) => {
    expect(flat(f)).toMatch(/exactly `https:\/\/api\.thronescience\.com`,? with no path/)
  })
})

describe('stool length withholding (r3-new-1)', () => {
  it('README names both cases where the modeled length is withheld, matching derive', () => {
    const row = /^\| Stool length \|.*$/m.exec(read('README.md'))?.[0] ?? ''
    expect(row).toContain('**modeled**')
    expect(row).toContain('not modeled for loose stool (Bristol 6 to 7)')
    expect(row).toContain('without a Bristol type')
    expect(BRISTOL_UNKNOWN_LENGTH_REASON).toContain('without a Bristol type')
  })
})

describe('OTLP naming and timestamps (F7)', () => {
  it('README names the Bristol day counts and warns about historical timestamps', () => {
    const t = flat('README.md')
    expect(t).toContain('otm.stool.day.bristol.session_count')
    expect(t).toContain('out_of_order_time_window')
  })
  it('METRIC_SPEC uses the renamed ids and specific count units', () => {
    const t = read('docs/METRIC_SPEC.md')
    expect(t).not.toContain('{count}')
    expect(t).not.toMatch(/stool\.(day|lifetime)\.count\b/)
  })
})

describe('fixture guard and test tokens (P1, P5)', () => {
  it('the documented exceptions match the guard', () => {
    expect(flat('docs/CONVENTIONS.md')).toContain('negative-control tokens')
    expect(flat('CONTRIBUTING.md')).toContain('Negative-control tokens')
    expect(flat('SECURITY.md')).toContain('negative-control tokens')
    expect(flat('docs/PRIVACY.md')).toContain('shape-only')
    expect(flat('SECURITY.md')).not.toContain('non-synthetic demo data')
    expect(flat('docs/PRIVACY.md')).not.toContain('any demo fixture that is not synthetic')
  })
  it('PRIVACY.md names every file the home-path check exempts', () => {
    const decl = /const HOME_PATH_EXEMPT = new Set\(\[([^\]]*)\]\)/.exec(read('scripts/check-fixtures.ts'))
    expect(decl).not.toBeNull()
    const exempt = [...(decl?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1] as string)
    expect(exempt.length).toBeGreaterThan(0)
    for (const f of exempt) expect(flat('docs/PRIVACY.md')).toContain(`\`${f}\``)
  })
  it('CONVENTIONS.md does not make the negative-control marker a hard rule (detection tests may omit it)', () => {
    expect(flat('docs/CONVENTIONS.md')).not.toContain('must carry an obvious marker')
  })
})

describe('first-run token steps (docs-reverify-1)', () => {
  it('the README headless block only sets the token, so step 3 runs sync with it still set', () => {
    const readme = read('README.md')
    const blocks = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1] as string)
    const headless = blocks.filter((b) => b.includes('read -rs THRONE_TOKEN'))
    expect(headless).toHaveLength(1)
    expect(headless[0]).not.toMatch(/\bsync\b/)
    expect(headless[0]).not.toMatch(/unset THRONE_TOKEN/)
    expect(flat('README.md')).toMatch(/Keep this shell open for step 3, run the sync there, then remove the token with `unset THRONE_TOKEN`/)
  })
})

describe('serve host wording (docs-reverify-2)', () => {
  it('PLAN.md does not say the real-data bundle is served on localhost, which serve refuses', () => {
    expect(flat('PLAN.md')).not.toMatch(/serves localhost/)
    expect(flat('PLAN.md')).toContain('serves 127.0.0.1 (real data, per-run key)')
  })
})

describe('settings lock needs hard links', () => {
  it.each(['SECURITY.md', 'docs/PRIVACY.md'])('%s says exclude and settings refuse to run without hard links', (f) => {
    const t = flat(f)
    expect(t).toMatch(/Both (locks )?need a filesystem with hard links/)
    expect(t).toMatch(/without them `sync`(, | refuses to run, and so do )`exclude` and `settings <key> <value>`/)
  })
  it('the code behind the claim: settings.lock is taken through the same link(2) publisher as sync.lock', () => {
    const settingsLock = read('src/sync/settings-lock.ts')
    expect(settingsLock).toMatch(/import \{[^}]*\btryAcquireLock\b[^}]*\} from '\.\/lock\.ts'/)
    expect(read('src/sync/lock.ts')).toMatch(/if \(code !== undefined && LINK_UNSUPPORTED\.has\(code\)\) throw new RawStoreError\(NO_HARD_LINKS_MESSAGE\)/)
  })
})

describe('coverage wording (C4)', () => {
  it('METRIC_SPEC says coverageOk is temporal only and not "complete"', () => {
    expect(flat('docs/METRIC_SPEC.md')).toContain('`coverageOk` is a temporal check only.')
  })
})

describe('accuracy of feature claims', () => {
  const readme = flat('README.md')

  it('late updates are described as late updates, not confirmed re-scores (WORD-05)', () => {
    expect(readme).not.toMatch(/were re-scored/)
    expect(readme).toContain('updated more than an hour after they were created')
    expect(flat('docs/FAQ.md')).toContain('Throne appears to update older sessions')
  })

  it('the provenance dialog is described by its real controls (DOC-02)', () => {
    expect(readme).not.toContain('Click any number')
    expect(readme).toContain('**Inspect values and provenance**')
    expect(readme).toContain('**Provenance** button')
  })

  it('no unsupported rate-limit figure (HON-04)', () => {
    for (const f of ['README.md', 'docs/FAQ.md', 'docs/BUILD_PLAN.md']) expect(flat(f), f).not.toMatch(/100 req(uests)? ?(\/|per) ?min/)
    expect(flat('PLAN.md')).toMatch(/100 req\/min was noted while planning but is not recorded/)
  })

  it('day totals: no "true 0" for empty days, and observed gaps are null (DOC-01)', () => {
    const faq = flat('docs/FAQ.md')
    expect(faq).not.toContain('has a true 0')
    expect(faq).toContain('no sessions recorded (observed gap)')
    expect(readme).not.toContain("A day's total is shown only when the day was covered")
  })

  it('the honesty table matches the registry trendable rule (HON-05)', () => {
    const row = (kind: string): string[] =>
      (new RegExp(`^\\| \\*\\*${kind}\\*\\* \\|(.*)\\|$`, 'm').exec(read('README.md'))?.[1] ?? '').split('|').map((c) => c.trim())
    for (const kind of ['measured', 'derived'] as const) {
      const numeric = REGISTRY.filter((d) => d.kind === kind && d.valueType === 'number')
      const trended = row(kind)[1] ?? ''
      if (numeric.some((d) => !d.trendable)) expect(trended, kind).toMatch(/^Most/)
      else expect(trended, kind).toMatch(/^(Yes|If numeric)$/)
    }
    expect(row('modeled')[1]).toBe('Never')
    expect(REGISTRY.filter((d) => d.kind === 'modeled').every((d) => !d.trendable)).toBe(true)
  })
})

describe('research notes (WORD-03)', () => {
  const notes = readdirSync(join(root, 'docs/research')).filter((f) => f.endsWith('.md'))
  it.each(notes)('%s opens with the contributor banner', (f) => {
    const lines = read(`docs/research/${f}`).split('\n')
    expect(lines[0]).toMatch(/^# /)
    expect(lines[2]).toMatch(/^> \*\*Research notes for contributors\.\*\*/)
    expect(lines[2]).toContain('not product claims')
    expect(lines[2]).toContain('makes no diagnostic statements')
    expect(lines[2]).toContain(WELLNESS_NOTE)
    expect(read(`docs/research/${f}`)).not.toContain(EM_DASH)
  })
  it('README, FAQ, PRIVACY, ARCHITECTURE and METRIC_SPEC name no condition', () => {
    const words = /constipat|diarrh|polyuria|nocturia|prostat|\bBPH\b|\bUTI\b|\bIBS\b|cancer|diabet|dehydrat|disease|disorder|syndrome/i
    for (const f of ['README.md', 'docs/FAQ.md', 'docs/PRIVACY.md', 'docs/ARCHITECTURE.md', 'docs/METRIC_SPEC.md']) expect(read(f), f).not.toMatch(words)
  })
})

describe('no personal tooling or machine details (DOC-03)', () => {
  it.each(['docs/BUILD_PLAN.md', 'PLAN.md', 'src/sim-mpm/README.md', 'docs/ARCHITECTURE.md', 'CONTRIBUTING.md'])('%s', (f) => {
    const t = read(f)
    expect(t).not.toMatch(/\b(Codex|Claude|Opus|Sonnet|Haiku|Fable|GPT|OpenAI|Anthropic)\b/)
    expect(t).not.toMatch(/-alpha\.\d|subagent|\bM\d (Max|Pro)\b|Node v\d+\.\d+\.\d+/i)
    // no machine details: home directories, local hostnames or machine model names
    expect(t).not.toMatch(/\/(Users|home)\/[A-Za-z0-9_.-]+/)
    expect(t).not.toMatch(/[A-Za-z0-9-]+\.local\b|\b(MacBook|iMac|Mac mini|Mac Studio|Mac Pro)\b/i)
    expect(t).not.toContain(EM_DASH)
  })
})

describe('probe rules in PRIVACY.md match src/probe', () => {
  const t = flat('docs/PRIVACY.md')
  it('states every rule the probe applies', () => {
    for (const needle of [
      'Tags are never named',
      'at least 5 contributing sessions',
      'without counts or shares',
      'month range',
      'coarse band',
      'excludes them from every placement and ordering statistic',
      'at least 8 values',
    ]) {
      expect(t).toContain(needle)
    }
  })
})
