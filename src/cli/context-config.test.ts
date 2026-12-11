import { describe, expect, it } from 'vitest'
import { buildContextConfig } from './context-config.ts'

const TOKEN = 'thr_pat_test_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'

describe('buildContextConfig refuses credential-shaped values (release-S3)', () => {
  it('refuses a Throne token pasted as the Apple Health export path, without echoing it', () => {
    let message = ''
    try {
      buildContextConfig('applehealth', {}, [`exportPath=${TOKEN}`])
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toMatch(/looks like a Throne API token/)
    expect(message).not.toContain('thr_pat_')
    expect(message).not.toContain('ABCDEFGH')
  })

  it('refuses a token embedded anywhere in a path value', () => {
    expect(() => buildContextConfig('applehealth', {}, [`exportPath=${['', 'Users', 'x', TOKEN, 'export.zip'].join('/')}`])).toThrow(/Throne API token/)
  })

  it('refuses a value equal to a known secret literal passed by the caller', () => {
    const literal = 'test-whoop-secret-ZZZZ9999'
    expect(() => buildContextConfig('applehealth', {}, [`exportPath=/tmp/${literal}`], [literal])).toThrow(/credential/)
    expect(() => buildContextConfig('applehealth', {}, ['exportPath=/tmp/export.zip'], [literal])).not.toThrow()
  })

  it('drops a token-shaped value carried over from an existing config file', () => {
    const next = buildContextConfig('applehealth', { exportPath: TOKEN }, ['since=2024-01-01'])
    expect(next).toEqual({ since: '2024-01-01' })
  })

  it('still accepts ordinary values', () => {
    expect(buildContextConfig('applehealth', {}, ['exportPath=~/Downloads/export.zip'])).toEqual({ exportPath: '~/Downloads/export.zip' })
    expect(buildContextConfig('openmeteo', {}, ['latitude=51.5', 'longitude=-0.1', 'startDate=2025-01-01'])).toMatchObject({ latitude: 51.5 })
  })
})
