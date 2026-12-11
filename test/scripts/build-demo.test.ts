import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertPayloadPublishable, assertPublishable, BuildRefused, DEMO_VITE_CONFIG, demoNoticesPlugin, stageData } from '../../scripts/build-demo.ts'
import { buildDemoPayload, demoContextProblems, type DemoPayload } from '../../scripts/demo-data.ts'

const GOOD_ID = 'SE-5debf402-4bdf-7d84-60e1-133669f68d5f'
const repo = fileURLToPath(new URL('../..', import.meta.url))

/** A bundle in the shape a personal Apple Health import produces. Synthetic values. */
const personalContext = {
  schemaVersion: 1,
  files: [
    {
      schemaVersion: 1,
      source: 'applehealth',
      fetchedAt: '2026-12-01T00:00:00Z',
      points: [{ t: '2026-11-30T07:00:00Z', metric: 'health.body_mass', v: 70.1, unit: 'kg' }],
    },
  ],
}

let payload: DemoPayload
beforeAll(() => {
  payload = buildDemoPayload()
})

describe('build-demo guards on the committed fixtures', () => {
  let root: string
  const put = (rel: string, content: string): void => {
    const p = join(root, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'otm-demo-'))
    put('fixtures/demo/derived.json', JSON.stringify({ demo: true, sessions: [{ id: GOOD_ID }] }))
    put('fixtures/demo/sessions.json', JSON.stringify([{ id: GOOD_ID, userId: 'demo-user' }]))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('accepts a clean demo dataset', () => {
    expect(() => assertPublishable(root)).not.toThrow()
  })

  it('accepts the synthetic context bundle', () => {
    put('fixtures/demo/context.json', payload.contextJson)
    expect(() => assertPublishable(root)).not.toThrow()
  })

  it('refuses when derived.json is not a demo dataset', () => {
    put('fixtures/demo/derived.json', JSON.stringify({ demo: false, sessions: [] }))
    expect(() => assertPublishable(root)).toThrow(BuildRefused)
  })

  it('refuses when the privacy guard fails', () => {
    put('fixtures/demo/notes.txt', `someone@${'gmail'}.com`)
    expect(() => assertPublishable(root)).toThrow(/privacy guard failed/)
  })

  it('refuses a personal-format context bundle', () => {
    put('fixtures/demo/context.json', JSON.stringify(personalContext))
    expect(() => assertPublishable(root)).toThrow(/non-synthetic source/)
  })

  it('refuses a context file that is not a ContextBundle', () => {
    put('fixtures/demo/context.json', '{"k":1}')
    expect(() => assertPublishable(root)).toThrow(/not a ContextBundle/)
  })

  it('refuses sessions with a non-synthetic user id', () => {
    put('fixtures/demo/sessions.json', JSON.stringify([{ id: GOOD_ID, userId: 'u_8812' }]))
    expect(() => assertPublishable(root)).toThrow(BuildRefused)
  })

  it('exits non-zero from the command line when it refuses (before any build)', () => {
    put('fixtures/demo/context.json', JSON.stringify(personalContext))
    const r = spawnSync(process.execPath, [join(repo, 'scripts/build-demo.ts'), root], { encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('refusing to publish')
    expect(existsSync(join(root, 'dist'))).toBe(false)
  })

  it('stages generated data, never a file from fixtures/demo', () => {
    put('fixtures/demo/context.json', JSON.stringify(personalContext))
    put('fixtures/demo/derived.json', JSON.stringify({ demo: true, sessions: [{ id: GOOD_ID }], marker: 'from-disk' }))
    const out = join(root, 'dist/demo')
    mkdirSync(out, { recursive: true })
    expect(stageData(root, out, payload)).toEqual(['data/derived.json', 'data/context.json', '.nojekyll'])
    expect(readFileSync(join(out, 'data/context.json'), 'utf8')).toBe(payload.contextJson)
    expect(readFileSync(join(out, 'data/derived.json'), 'utf8')).toBe(payload.derivedJson)
    expect(readFileSync(join(out, 'data/context.json'), 'utf8')).not.toContain('applehealth')
    expect(existsSync(join(out, '.nojekyll'))).toBe(true)
  })
})

describe('validation of the generated payload', () => {
  it('passes for the generator output', () => {
    expect(() => assertPayloadPublishable(payload)).not.toThrow()
    expect(payload.derived.demo).toBe(true)
    expect(payload.sessions.every((s) => s.userId === 'demo-user')).toBe(true)
  })

  it('refuses a payload whose derived data is not demo', () => {
    expect(() => assertPayloadPublishable({ ...payload, derived: { ...payload.derived, demo: false } })).toThrow(/demo === true/)
  })

  it('refuses a payload with a non-synthetic user id', () => {
    const sessions = payload.sessions.map((s, i) => (i === 0 ? { ...s, userId: 'u_8812' } : s))
    expect(() => assertPayloadPublishable({ ...payload, sessions })).toThrow(/non-synthetic user id/)
  })

  it('refuses a payload with a personal context source or extra fields', () => {
    expect(() => assertPayloadPublishable({ ...payload, context: personalContext as DemoPayload['context'] })).toThrow(BuildRefused)
    const extra = { ...payload.context, owner: 'someone' } as unknown
    expect(demoContextProblems(extra)).toContain('context bundle carries fields outside the ContextBundle shape')
  })

  it('stageData refuses when the bytes to be written are not the synthetic demo', () => {
    const out = mkdtempSync(join(tmpdir(), 'otm-stage-'))
    try {
      const bad = { ...payload, contextJson: JSON.stringify(personalContext) }
      expect(() => stageData(out, out, bad)).toThrow(BuildRefused)
      expect(existsSync(join(out, 'data/context.json'))).toBe(false)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe('the public demo is the 3D replay frontend', () => {
  it('builds web/ with vite.web.config.ts', () => {
    expect(DEMO_VITE_CONFIG).toBe('vite.web.config.ts')
    expect(existsSync(join(repo, DEMO_VITE_CONFIG))).toBe(true)
    expect(existsSync(join(repo, 'web', 'index.html'))).toBe(true)
  })

  type Hooks = {
    configResolved: (c: { plugins: { name: string }[] }) => void
    generateBundle: (this: { emitFile: (f: unknown) => void; error: (m: string) => never }, o: unknown, b: Record<string, unknown>) => void
  }
  const run = (plugins: { name: string }[]): unknown[] => {
    const p = demoNoticesPlugin() as unknown as Hooks
    const emitted: unknown[] = []
    p.configResolved({ plugins })
    p.generateBundle.call({ emitFile: (f) => emitted.push(f), error: (m) => { throw new Error(m) } }, {}, {})
    return emitted
  }

  it('emits THIRD_PARTY_NOTICES.txt when the frontend config does not', () => {
    const emitted = run([{ name: 'otm-demo-third-party-notices' }])
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt' })
  })

  it('steps aside when the frontend config already registers the notices plugin', () => {
    expect(run([{ name: 'otm-third-party-notices' }, { name: 'otm-demo-third-party-notices' }])).toHaveLength(0)
  })
})
