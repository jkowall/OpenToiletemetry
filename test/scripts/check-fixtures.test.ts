import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkDemoFlag,
  checkEmails,
  checkFileSize,
  checkHomePaths,
  checkLiveTokens,
  checkSyntheticIds,
  checkTokenPrefixes,
  checkUserIds,
  classifyTokenCandidate,
  PLACEHOLDER_TAILS,
  collectCandidateFiles,
  collectFiles,
  formatReport,
  main,
  parseGitignore,
  runChecks,
} from '../../scripts/check-fixtures.ts'

const GOOD_ID = 'SE-5debf402-4bdf-7d84-60e1-133669f68d5f'
// Built at run time so this test file never contains a token-shaped literal itself.
const P = ['thr', 'pat', ''].join('_')
const bareToken = `${P}${'RealShapeZm9v'}`
const bareToken2 = `${P}${'RealShapeQWxh'}`
const shortToken = `${P}${'REAL'}`
const oddToken = `${P}${'RealShape.k/q+z='}`
const liveToken = `${P}${'live'}_${'RealShapeA1b2'}`
const gmail = `someone@${'gmail'}.com`
const notExample = `x@${'notexample'}.com`
const homePath = `/${'Users'}/${'alice'}/project/file.ts`
const linuxHome = `/${'home'}/${'example'}/notes`
const winHome = `C:\\${'Users'}\\${'alice'}\\notes.txt`
const winHomeSlash = `C:/${'Users'}/${'alice'}/notes.txt`
const dataDirPath = `~/.opentoiletemetry/${'raw'}/blobs/0123abcd.json`

describe('pure checks', () => {
  it('flags a live-looking token but accepts the bare prefix in prose', () => {
    expect(checkLiveTokens('a.md', `key ${liveToken}`)).toHaveLength(1)
    expect(checkLiveTokens('a.md', `a gitleaks rule for \`${P}live_\` matches the prefix`)).toEqual([])
  })

  it('never echoes the whole token in the message', () => {
    const [f] = checkLiveTokens('a.md', liveToken)
    expect(f?.message).not.toContain(liveToken)
    const [g] = checkTokenPrefixes('a.md', bareToken)
    expect(g?.message).not.toContain(bareToken)
  })

  it('requires every token to carry the test prefix, with the strict contract rule', () => {
    expect(checkTokenPrefixes('a.ts', `${P}test_demo and ${P}test_abcdef123 and ${P}test_a.b/c+d=e`)).toEqual([])
    expect(checkTokenPrefixes('a.ts', bareToken)).toHaveLength(1)
    // Short and odd-alphabet tokens are secrets too (the contract detects any non-whitespace tail).
    expect(checkTokenPrefixes('a.ts', shortToken)).toHaveLength(1)
    expect(checkTokenPrefixes('a.ts', oddToken)).toHaveLength(1)
  })

  it('accepts the documented placeholders only', () => {
    for (const ok of [
      `${P}`,
      `${P}[REDACTED]`,
      `${P}[A-Za-z0-9_-]+`,
      `${P}(?!\\[REDACTED\\])`,
      `${P}...`,
      `${P}\${x}`,
      `${P}live_`,
      `${P}live_...`,
      `${P}test`,
      `${P}test_`,
    ]) {
      expect(classifyTokenCandidate(ok), ok).toBeNull()
    }
    expect(classifyTokenCandidate(bareToken)).toBe('token-prefix')
    expect(classifyTokenCandidate(liveToken)).toBe('live-token')
    expect(classifyTokenCandidate(`${P}testingRealShape`)).toBe('token-prefix')
    // a truncated test prefix is not exempt: negative controls are built at run time
    for (const t of [`${P}t`, `${P}te`, `${P}tes`]) expect(classifyTokenCandidate(t), t).toBe('token-prefix')
  })

  it('treats a tail that starts with -, _ or + as a token, as the redaction contract does', () => {
    for (const t of [`${P}-RealShapeDEF1`, `${P}_RealShape1234`, `${P}+RealShapeDEF1`, `${P}-`]) {
      expect(classifyTokenCandidate(t), t).toBe('token-prefix')
    }
    for (const t of [`${P}live_-RealShapeDEF1`, `${P}live__RealShapeDEF1`]) {
      expect(classifyTokenCandidate(t), t).toBe('live-token')
    }
    expect(checkTokenPrefixes('a.ts', `const t = '${P}-RealShapeDEF1'`)).toHaveLength(1)
    expect(checkLiveTokens('a.ts', `const t = '${P}live_-RealShapeDEF1'`)).toHaveLength(1)
  })

  it('treats 8 or more characters of any other kind after the prefix as a token, as the redaction contract does', () => {
    // base64 `/` and `=`, and any other non-quote character, can open a real token tail
    for (const t of [`${P}/RealShape1234`, `${P}=RealShape1234`, `${P}.RealShape1234`, `${P}~RealShape123`, `${P}%2FRealShape1`]) {
      expect(classifyTokenCandidate(t), t).toBe('token-prefix')
    }
    expect(classifyTokenCandidate(`${P}live_.RealShape1234`)).toBe('live-token')
    expect(classifyTokenCandidate(`${P}live_/RealShape1234`)).toBe('live-token')
    expect(checkTokenPrefixes('a.ts', `const t = "${P}/RealShape1234=="`)).toHaveLength(1)
    // short punctuation runs stay prose
    for (const ok of [`${P}/)`, `${P}/`, `${P}:`, `${P}=x`]) expect(classifyTokenCandidate(ok), ok).toBeNull()
  })

  it('accepts every documented placeholder start, also after live_, and nothing that merely resembles one', () => {
    for (const p of PLACEHOLDER_TAILS) {
      expect(classifyTokenCandidate(`${P}${p}RealShapeTail`), p).toBeNull()
      expect(classifyTokenCandidate(`${P}live_${p}RealShapeTail`), p).toBeNull()
    }
    for (const t of [`${P}[RealShape1234`, `${P}(RealShape1234`, `${P}$RealShape1234`, `${P}..RealShape123`, `${P}/RealShape.test(`]) {
      expect(classifyTokenCandidate(t), t).toBe('token-prefix')
    }
  })

  it('still accepts the regex and prose spellings the repository uses', () => {
    for (const ok of [`${P}|user-/.test(line),`, `${P}/.test(text)).toBe(false)`, `${P}:`, `${P}[REDACTED]).`, `${P}(?...`]) {
      expect(classifyTokenCandidate(ok), ok).toBeNull()
    }
  })

  it('checks user ids in any JSON document, and ignores text that is not JSON', () => {
    expect(checkUserIds('test/x.json', JSON.stringify({ a: [{ userId: 'demo-user' }] }))).toEqual([])
    expect(checkUserIds('test/x.json', JSON.stringify({ a: [{ user_id: 'u-48151623' }] }))).toHaveLength(1)
    expect(checkUserIds('test/x.ts', 'userId: real')).toEqual([])
  })

  it('checks every user id key spelling, not only userId and user_id', () => {
    for (const key of ['UserID', 'ownerUserId', 'user-id', 'owner_user_id', 'USER_ID']) {
      expect(checkUserIds('test/x.json', JSON.stringify({ a: { [key]: 'u-RealShape' } })), key).toHaveLength(1)
      expect(checkUserIds('test/x.json', JSON.stringify({ a: { [key]: 'demo-user' } })), key).toEqual([])
    }
    expect(checkUserIds('test/x.json', JSON.stringify({ userIdea: 'x', username: 'x' }))).toEqual([])
  })

  it('allows example and noreply addresses only', () => {
    expect(checkEmails('a.md', 'a@example.com, b@mail.example.org, c@example.net, d@host.test, e@x.example')).toEqual([])
    expect(checkEmails('a.md', `noreply@${'anthropic'}.com, no-reply@${'github'}.com, 1+bot@users.noreply.github.com`)).toEqual([])
    expect(checkEmails('a.md', gmail)).toHaveLength(1)
    expect(checkEmails('a.md', notExample)).toHaveLength(1)
    expect(checkEmails('a.md', `jane@${'example'}.com.evil.io`)).toHaveLength(1)
  })

  it('enforces the size limit', () => {
    expect(checkFileSize('f', 10, 10)).toEqual([])
    expect(checkFileSize('f', 11, 10)).toHaveLength(1)
  })

  it('requires demo === true', () => {
    expect(checkDemoFlag('d.json', '{"demo":true}')).toEqual([])
    expect(checkDemoFlag('d.json', '{"demo":false}')).toHaveLength(1)
    expect(checkDemoFlag('d.json', '{}')).toHaveLength(1)
    expect(checkDemoFlag('d.json', 'nope')).toHaveLength(1)
  })

  it('accepts synthetic ids and rejects anything else', () => {
    const ok = JSON.stringify([{ id: GOOD_ID, userId: 'demo-user', note: `${GOOD_ID}#v0` }])
    expect(checkSyntheticIds('s.json', ok)).toEqual([])
    const badSession = JSON.stringify([{ id: 'SE-123', userId: 'demo-user' }])
    expect(checkSyntheticIds('s.json', badSession).length).toBeGreaterThan(0)
    const badUser = JSON.stringify([{ id: GOOD_ID, userId: 'u_8812' }])
    expect(checkSyntheticIds('s.json', badUser).some((f) => f.message.includes('user id'))).toBe(true)
    const noId = JSON.stringify({ sessions: [{ id: 'abc' }] })
    expect(checkSyntheticIds('d.json', noId).some((f) => f.message.includes('session entries'))).toBe(true)
  })

  it('flags home paths on macOS, Linux and Windows, ordinary children included', () => {
    expect(checkHomePaths('a.md', homePath)).toHaveLength(1)
    expect(checkHomePaths('a.md', linuxHome)).toHaveLength(1)
    expect(checkHomePaths('a.md', `/${'home'}/${'example'}/.config`)).toHaveLength(1)
    expect(checkHomePaths('a.md', `cd /${'home'}/${'example'}`)).toHaveLength(1)
    expect(checkHomePaths('a.md', winHome)).toHaveLength(1)
    expect(checkHomePaths('a.md', winHomeSlash)).toHaveLength(1)
    expect(checkHomePaths('a.json', JSON.stringify({ p: winHome }))).toHaveLength(1)
  })

  it('ignores relative, tilde and non-home absolute paths', () => {
    expect(checkHomePaths('a.md', 'see ~/notes and ./src/foo.ts and /usr/local/bin and https://example.com/home/page')).toEqual([])
  })

  it('formats a report, including skipped files', () => {
    expect(formatReport({ findings: [], filesScanned: 3 })).toContain('PASS')
    const text = formatReport({ findings: [{ check: 'email', file: 'x', message: 'm' }], filesScanned: 1, skipped: [{ file: 'b.png', reason: 'binary' }] })
    expect(text).toContain('FAIL')
    expect(text).toContain('[email] x: m')
    expect(text).toContain('b.png (binary)')
  })

  it('parses .gitignore rules: anchoring, directories, negation, globs', () => {
    const rules = parseGitignore('# c\nnode_modules/\n/data/\n*.log\n.env.*\n!keep.log\ndocs/**/tmp\n')
    expect(rules).toHaveLength(6)
  })
})

describe('runChecks over a temp repository', () => {
  let root: string
  const put = (rel: string, content: string | Buffer): void => {
    const p = join(root, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  const goodDerived = JSON.stringify({ demo: true, sessions: [{ id: GOOD_ID }] })
  const goodSessions = JSON.stringify([{ id: GOOD_ID, userId: 'demo-user' }])
  const report = () => runChecks(root).findings
  const hits = (check: string) => report().filter((f) => f.check === check).map((f) => f.file).sort()

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'otm-fixtures-'))
    put('fixtures/demo/derived.json', goodDerived)
    put('fixtures/demo/sessions.json', goodSessions)
    put('docs/notes.md', `Mention \`${P}live_\` as a prefix, contact a@example.com.`)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('passes on clean data', () => {
    const r = runChecks(root)
    expect(r.findings).toEqual([])
    expect(r.filesScanned).toBe(3)
    expect(main([root], () => {})).toBe(0)
  })

  it('fails on a live token in docs', () => {
    put('docs/leak.md', `token: ${liveToken}`)
    expect(hits('live-token')).toEqual(['docs/leak.md'])
    expect(main([root], () => {})).toBe(1)
  })

  it('scans every committed file: ordinary source, README, workflows, any extension', () => {
    put('src/client.ts', `const t = '${bareToken}'`)
    put('.github/workflows/ci.yml', `env:\n  T: ${bareToken2}\n`)
    put('README.md', `reach me at ${gmail}`)
    put('bin/tool', `#!/bin/sh\necho ${shortToken}\n`)
    put('notes.weird-ext', `x ${oddToken}`)
    expect(hits('token-prefix')).toEqual(['.github/workflows/ci.yml', 'bin/tool', 'notes.weird-ext', 'src/client.ts'])
    expect(hits('email')).toEqual(['README.md'])
    expect(collectFiles(root).some((f) => f.endsWith('client.ts'))).toBe(true)
  })

  it('honours .gitignore, including nested ones and negation, and never enters .git', () => {
    put('.gitignore', 'node_modules/\ndist/\n*.log\n/data/\n!keep.log\n')
    put('node_modules/x/index.js', bareToken)
    put('dist/a.js', bareToken)
    put('data/raw.json', bareToken)
    put('debug.log', bareToken)
    put('keep.log', bareToken)
    put('pkg/.gitignore', 'secret.txt\n')
    put('pkg/secret.txt', bareToken)
    put('pkg/public.txt', bareToken)
    put('.git/config', bareToken)
    expect(hits('token-prefix')).toEqual(['keep.log', 'pkg/public.txt'])
    const { files } = collectCandidateFiles(root)
    expect(files).toContain('.gitignore')
    expect(files).toContain('pkg/.gitignore')
    expect(files.some((f) => f.startsWith('.git/'))).toBe(false)
  })

  it('skips binary files and names them in the report', () => {
    put('img/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, ...Buffer.from(bareToken)]))
    const r = runChecks(root)
    expect(r.findings).toEqual([])
    expect(r.skipped).toEqual([{ file: 'img/logo.png', reason: 'binary' }])
    expect(formatReport(r)).toContain('img/logo.png (binary)')
  })

  it('scans a text file with a binary-looking extension', () => {
    put('assets/fake.png', `not really an image ${bareToken}`)
    expect(hits('token-prefix')).toEqual(['assets/fake.png'])
  })

  it('reports symbolic links without following them', () => {
    put('outside/leak.md', gmail)
    put('.gitignore', 'outside/\n')
    symlinkSync(join(root, 'outside'), join(root, 'link'))
    const r = runChecks(root)
    expect(r.findings).toEqual([])
    expect(r.skipped).toEqual([{ file: 'link', reason: 'symbolic link, not followed' }])
  })

  it('fails when derived.json is not a demo dataset', () => {
    put('fixtures/demo/derived.json', JSON.stringify({ demo: false, sessions: [] }))
    expect(hits('demo-flag')).toEqual(['fixtures/demo/derived.json'])
  })

  it('fails when derived.json is missing', () => {
    rmSync(join(root, 'fixtures/demo/derived.json'))
    expect(hits('demo-flag')).toEqual(['fixtures/demo/derived.json'])
  })

  it('fails on a real-looking session or user id in fixtures', () => {
    put('fixtures/demo/sessions.json', JSON.stringify([{ id: 'SE-9f3c1a-real', userId: 'a1b2c3' }]))
    expect(hits('synthetic-id').length).toBeGreaterThan(0)
  })

  it('checks session and user ids in every JSON file under fixtures/, not only fixtures/demo', () => {
    put('fixtures/other/nested/sessions.json', JSON.stringify({ sessions: [{ id: 'SE-not-generated', userId: 'u-48151623' }] }))
    const found = report().filter((f) => f.check === 'synthetic-id' && f.file === 'fixtures/other/nested/sessions.json')
    expect(found.some((f) => f.message.includes('user id'))).toBe(true)
    expect(found.some((f) => f.message.includes('session'))).toBe(true)
  })

  it('checks user ids in JSON files outside fixtures/ too', () => {
    put('test/data/sample.json', JSON.stringify({ rows: [{ userId: 'u-48151623' }] }))
    put('e2e-web/data/ok.json', JSON.stringify({ rows: [{ userId: 'demo-user' }] }))
    expect(hits('synthetic-id')).toEqual(['test/data/sample.json'])
  })

  it('fails on a real email address anywhere', () => {
    put('fixtures/demo/README.md', `reach me at ${gmail}`)
    put('CODE_OF_CONDUCT.md', `contact ${notExample}`)
    expect(hits('email')).toEqual(['CODE_OF_CONDUCT.md', 'fixtures/demo/README.md'])
  })

  it('flags a home path on any platform anywhere in the repository', () => {
    put('src/foo/plain.ts', `const p = '${homePath}'`)
    put('README.md', `see ${linuxHome}`)
    put('docs/win.md', `see ${winHome}`)
    expect(hits('home-path')).toEqual(['README.md', 'docs/win.md', 'src/foo/plain.ts'])
  })

  it('flags a path into the real data directory contents but not the bare directory name', () => {
    put('docs/a.md', `copied from ${dataDirPath}`)
    put('docs/b.md', 'data lives in ~/.opentoiletemetry and /data/ is ignored')
    expect(hits('home-path')).toEqual(['docs/a.md'])
  })

  it('fails on an oversized fixture', () => {
    put('fixtures/big.txt', 'x'.repeat(16 * 1024 * 1024))
    const sizes = report().filter((f) => f.check === 'size')
    expect(sizes).toHaveLength(1)
    expect(sizes[0]?.file).toBe('fixtures/big.txt')
  })
})

describe('the real repository', () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url))

  it('walks exactly the files git would commit (git ls-files -co --exclude-standard)', () => {
    let listed: string
    try {
      listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    } catch {
      return // git is not available: nothing to compare against
    }
    const fromGit = listed.split('\n').filter((l) => l !== '').sort()
    const { files, links } = collectCandidateFiles(repo)
    expect([...files, ...links].sort()).toEqual(fromGit)
  })
})
