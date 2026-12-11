/**
 * Redaction and the credential registry (gate2-06). Synthetic values only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { redactThroneTokens } from '../contracts/throne.ts'
import { SyncError } from './errors.ts'
import {
  MIN_CREDENTIAL_LENGTH,
  REDACTED_SECRET,
  containsCredential,
  containsKnownCredential,
  containsToken,
  createScrubber,
  forgetCredentials,
  registerCredential,
  sanitizeMessage,
} from './redact.ts'

afterEach(() => forgetCredentials())

describe('the pattern used here is the contract pattern', () => {
  it('sanitizeMessage redacts exactly what redactThroneTokens redacts when no literal is registered', () => {
    const samples = [
      'plain text',
      'x thr_pat_test_Ab.TAIL/END+z=1 y',
      '"thr_pat_test_abc" and \'thr_pat_test_def\' and `thr_pat_test_ghi`',
      'thr_pat_ alone, thr_pat_[REDACTED] already, thr_pat_[REDACTED]tail',
      'two: thr_pat_test_one thr_pat_test_two.',
      // Built at run time: a nested prefix is not a committed token literal.
      ['thr', 'pat', ''].join('_') + 'thr_pat_test_nested',
      '',
    ]
    for (const text of samples) {
      expect(sanitizeMessage(text), text).toBe(redactThroneTokens(text))
      expect(sanitizeMessage(sanitizeMessage(text))).toBe(sanitizeMessage(text))
    }
  })
})

describe('literal credentials (gate2-06)', () => {
  it('a registered credential of any shape is found and scrubbed everywhere', () => {
    const opaque = 'OpaqueTok123'
    expect(containsCredential('skin ' + opaque)).toBe(false)
    expect(registerCredential(opaque)).toBe(true)
    expect(containsKnownCredential('skin ' + opaque)).toBe(true)
    expect(containsCredential(opaque)).toBe(true)
    // The pattern-only check is unchanged.
    expect(containsToken(opaque)).toBe(false)
    expect(sanitizeMessage('Skin: ' + opaque + '!')).toBe('Skin: ' + REDACTED_SECRET + '!')
    expect(new SyncError('http_error', 'failed for ' + opaque).message).not.toContain(opaque)
    expect(createScrubber(undefined)('a ' + opaque + ' b')).toBe('a ' + REDACTED_SECRET + ' b')
  })

  it('accepted and scrubbed lengths are the same set: shorter values are never tracked', () => {
    expect(MIN_CREDENTIAL_LENGTH).toBe(8)
    for (const short of ['', 'a', 'abc1234', '       ', undefined, null]) {
      expect(registerCredential(short as string | undefined)).toBe(false)
    }
    expect(sanitizeMessage('abc1234 stays')).toBe('abc1234 stays')
    expect(registerCredential('abc12345')).toBe(true)
    expect(sanitizeMessage('abc12345 goes')).toBe(REDACTED_SECRET + ' goes')
  })

  it('a registered credential that is a prefix of a longer token does not leave that token a tail', () => {
    registerCredential(['thr', 'pat', 'tes'].join('_'))
    for (const text of ['[thr_pat_test_Ab.TAIL.END]', 'x thr_pat_test_Ab/TAIL y', 'thr_pat_test_TAIL']) {
      expect(sanitizeMessage(text), text).not.toContain('TAIL')
      expect(createScrubber(undefined)(text), text).not.toContain('TAIL')
    }
  })

  it('a literal that the pattern would cut in two (it holds a quote) is still removed whole', () => {
    const odd = 'thr_pat_test_Zk9q"TAIL-after-quote'
    expect(redactThroneTokens('got ' + odd)).toContain('TAIL-after-quote')
    expect(createScrubber(odd)('got ' + odd + ' end')).not.toContain('TAIL-after-quote')
    registerCredential(odd)
    expect(sanitizeMessage('got ' + odd + ' end')).not.toContain('TAIL-after-quote')
    expect(sanitizeMessage('got ' + odd + ' end')).toContain(' end')
  })

  it('overlapping and adjacent matches are each replaced once, and the rest of the text survives', () => {
    registerCredential('opaque-AAAA-0001')
    registerCredential('AAAA-0001-opaque')
    const out = sanitizeMessage('a opaque-AAAA-0001-opaque b opaque-AAAA-0001 c')
    expect(out).toBe('a ' + REDACTED_SECRET + ' b ' + REDACTED_SECRET + ' c')
  })
})
