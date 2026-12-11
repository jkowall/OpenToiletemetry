import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PLACEHOLDER_TAILS } from '../../scripts/check-fixtures.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const toml = readFileSync(join(root, '.gitleaks.toml'), 'utf8')
const P = ['thr', 'pat', ''].join('_')

describe('.gitleaks.toml', () => {
  const rule = /^regex = '''(.+)'''$/m.exec(toml)?.[1] ?? ''
  const allow = [...toml.matchAll(/^regexes = \[(.+)\]$/gm)].flatMap((m) => [...(m[1] ?? '').matchAll(/'''(.+?)'''/g)].map((r) => r[1] ?? ''))
  const re = new RegExp(rule)
  const allowRe = allow.map((a) => new RegExp(a))
  const flagged = (s: string): boolean => {
    const m = re.exec(s)
    return m !== null && !allowRe.some((a) => a.test(m[0]))
  }

  it('flags any non-test Throne token, not only the live_ form', () => {
    expect(rule).not.toBe('')
    expect(flagged(`${P}live_${'RealShapeA1b2'}`)).toBe(true)
    expect(flagged(`${P}${'RealShapeZm9v'}`)).toBe(true)
    expect(flagged(`${P}${'RealShape.k/q+z='}`)).toBe(true)
  })

  it('flags tokens whose tail starts with -, _ or +, as the redaction contract and the privacy guard do', () => {
    expect(allow.length).toBeGreaterThan(0)
    expect(flagged(`${P}-${'RealShapeDEF1'}`)).toBe(true)
    expect(flagged(`${P}_${'RealShape1234'}`)).toBe(true)
    expect(flagged(`${P}live_-${'RealShapeDEF1'}`)).toBe(true)
    expect(flagged(`${P}+${'RealShapeDEF1'}`)).toBe(true)
    // a test token appearing later on the line does not excuse a real one
    expect(flagged(`${P}-${'RealShapeDEF1'}${P}test_x`)).toBe(true)
  })

  it('flags tails that start with any other character, as the redaction contract and the privacy guard do', () => {
    for (const t of [`${P}/RealShape1234`, `${P}=RealShape1234`, `${P}.RealShape1234`, `${P}~RealShape123`, `${P}%2FRealShape1`, `${P}live_.RealShape1234`]) {
      expect(flagged(t), t).toBe(true)
    }
  })

  it('allowlists exactly the placeholder starts the privacy guard accepts', () => {
    for (const p of PLACEHOLDER_TAILS) {
      expect(flagged(`${P}${p}RealShapeTail`), p).toBe(false)
      expect(flagged(`${P}live_${p}RealShapeTail`), p).toBe(false)
    }
    for (const t of [`${P}[RealShape1234`, `${P}(RealShape1234`, `${P}$RealShape1234`, `${P}..RealShape123`, `${P}/RealShape.test(`]) {
      expect(flagged(t), t).toBe(true)
    }
  })

  it('uses only RE2 syntax (no lookaround), since gitleaks is written in Go', () => {
    for (const r of [rule, ...allow]) expect(r).not.toMatch(/\(\?[=!<]/)
  })

  it('exempts no file by path, so the default detectors stay active everywhere', () => {
    expect(toml).not.toMatch(/^\s*paths\s*=/m)
  })

  it('leaves no Throne-rule match in the files that spell the patterns, outside the allowlists', () => {
    for (const f of ['.gitleaks.toml', 'scripts/check-fixtures.ts', 'test/scripts/check-fixtures.test.ts']) {
      const text = readFileSync(join(root, f), 'utf8')
      for (const m of text.matchAll(new RegExp(rule, 'g'))) expect(flagged(m[0]), `${f}: ${m[0].slice(0, 12)}`).toBe(false)
    }
  })

  it('does not flag test tokens or documented placeholders', () => {
    for (const s of [`${P}test_${'Abc123_xyz'}`, `${P}[REDACTED]`, `\`${P}live_\` prefix`, `${P}[A-Za-z0-9_-]+`, `${P}...`]) {
      expect(flagged(s), s).toBe(false)
    }
  })
})
