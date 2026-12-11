/**
 * I2 and I4: the one acceptance check for a session body (checkSessionBody) and the
 * lexical scan behind it. Covers gate2-05 (duplicate members, escapes) and gate2-18
 * (affirmative ownership). Synthetic data only; tokens use thr_pat_test_.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { bodyHash } from './canonical.ts'
import { MAX_JSON_DEPTH, isLosslessNumber, scanJsonText } from './json-guard.ts'
import { checkSessionBody, decodeUtf8Strict, inspectJsonText, isWellFormedText } from './record-guard.ts'
import { forgetCredentials, registerCredential } from './redact.ts'
import { TEST_TOKEN, TEST_USER, makeSession } from './test-support.ts'

afterEach(() => forgetCredentials())

const S = makeSession(1)
const expectOk = { id: S.id, owner: TEST_USER }

/** JSON text of S with extra raw member text appended before the closing brace. */
function withRaw(extra: string): string {
  return JSON.stringify(S).slice(0, -1) + ',' + extra + '}'
}

/** Spell every character of `s` as a JSON unicode escape. */
function escapeAll(s: string): string {
  return [...s].map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join('')
}

describe('scanJsonText: what JSON.parse hides', () => {
  it('gate2-05: an earlier duplicate member is inspected although the parsed value lost it', () => {
    const escaped = TEST_TOKEN.replace('_', '\\u005f')
    const text = withRaw('"note":"' + escaped + '","note":"clean"')
    // The raw text does not contain the token, and neither does the parsed value.
    expect(text).not.toContain(TEST_TOKEN)
    expect(JSON.stringify(JSON.parse(text))).not.toContain(TEST_TOKEN)
    expect(scanJsonText(text)).toEqual({ hasToken: true, duplicateKey: true, lossyNumber: false })
    expect(inspectJsonText(text, JSON.parse(text))).toMatchObject({ hasToken: true, duplicateKey: true })
  })

  it('finds a token in any string literal: values, keys, nested, fully escaped', () => {
    const esc = escapeAll(TEST_TOKEN)
    for (const text of [
      '{"a":"' + esc + '"}',
      '{"' + esc + '":1}',
      '{"a":[1,{"b":["x","' + esc + '"]}]}',
      '["' + esc + '"]',
      '"' + esc + '"',
      '{"a":"quote \\" then ' + esc + '"}',
      '{"a":"backslash \\\\","b":"' + esc + '"}',
    ]) {
      expect(() => JSON.parse(text)).not.toThrow()
      expect(scanJsonText(text).hasToken, text).toBe(true)
    }
    for (const clean of ['{"a":"thr_pat_"}', '{"a":"\\\\u0074hr_pat_test_x"}', '{}', '[]', '""', 'null', '12', '{"a":"b\\"c","d":"e"}']) {
      expect(scanJsonText(clean), clean).toEqual({ hasToken: false, duplicateKey: false, lossyNumber: false })
    }
  })

  it('finds a registered literal credential and a secret passed in, whatever their shape', () => {
    const opaque = 'opaque-credential-0042'
    const text = '{"a":"x","a":"' + escapeAll(opaque) + '"}'
    expect(scanJsonText(text).hasToken).toBe(false)
    expect(scanJsonText(text, { secret: opaque }).hasToken).toBe(true)
    registerCredential(opaque)
    expect(scanJsonText(text).hasToken).toBe(true)
  })

  it('reports duplicate member names per object, not across objects or arrays', () => {
    expect(scanJsonText('{"a":1,"a":2}').duplicateKey).toBe(true)
    expect(scanJsonText('{"a":{"b":1,"b":2}}').duplicateKey).toBe(true)
    expect(scanJsonText('[{"a":1},{"a":1,"x":[{"a":2}],"a":3}]').duplicateKey).toBe(true)
    // The same name written with and without an escape is the same name.
    expect(scanJsonText('{"a":1,"\\u0061":2}').duplicateKey).toBe(true)
    for (const fine of [
      '{"a":1,"b":{"a":2}}',
      '[{"a":1},{"a":2}]',
      '{"a":"a","b":"a"}',
      '{"a":["a","a"],"b":["a"]}',
      '{"a":{"a":{"a":"a"}}}',
      '{"__proto__":1,"constructor":2,"toString":3}',
    ]) {
      expect(scanJsonText(fine).duplicateKey, fine).toBe(false)
    }
  })

  it('never throws and always terminates, even on text that is not JSON', () => {
    for (const junk of ['', '"', '"\\', '{"a', '}}}]]]', '{"a":"\\u00', '[[[[[[', '\\', '{,,,,}']) {
      expect(() => scanJsonText(junk), JSON.stringify(junk)).not.toThrow()
    }
    expect(() => scanJsonText('['.repeat(200_000) + ']'.repeat(200_000))).not.toThrow()
  })
})

describe('checkSessionBody: the one acceptance check (I2, I4)', () => {
  it('accepts an owned, clean body and returns its content hash', () => {
    const text = JSON.stringify(S, null, 2)
    const r = checkSessionBody(text, expectOk)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.hash).toBe(bodyHash(S))
      expect(r.body).toEqual(S)
    }
  })

  it('gate2-18: ownership must be affirmative: a missing, empty or non-string userId is refused', () => {
    for (const userId of [undefined, null, '', 42, true, [TEST_USER], { id: TEST_USER }]) {
      const body: Record<string, unknown> = { ...S, userId }
      if (userId === undefined) delete body.userId
      expect(checkSessionBody(JSON.stringify(body), expectOk), JSON.stringify(userId)).toEqual({
        ok: false,
        problem: 'no_owner',
      })
    }
    expect(checkSessionBody(JSON.stringify({ ...S, userId: 'user-OTHER-B' }), expectOk)).toEqual({
      ok: false,
      problem: 'foreign_owner',
    })
    // A store without a recorded owner accepts nothing.
    expect(checkSessionBody(JSON.stringify(S), { id: S.id, owner: null })).toEqual({ ok: false, problem: 'no_owner' })
  })

  it('refuses the wrong session, non-objects and non-JSON', () => {
    expect(checkSessionBody(JSON.stringify(S), { id: 'sess-other', owner: TEST_USER })).toEqual({ ok: false, problem: 'wrong_id' })
    for (const text of ['[]', '"x"', '12', 'null', JSON.stringify([S])]) {
      expect(checkSessionBody(text, expectOk), text).toEqual({ ok: false, problem: 'wrong_id' })
    }
    for (const text of ['', 'nope', '{"id":', JSON.stringify(S) + 'x']) {
      expect(checkSessionBody(text, expectOk), text).toEqual({ ok: false, problem: 'not_json' })
    }
    for (const notText of [undefined, null, 42, {}, Buffer.from(JSON.stringify(S))]) {
      expect(checkSessionBody(notText, expectOk)).toEqual({ ok: false, problem: 'not_text' })
    }
  })

  it('gate2-05: refuses a token wherever it hides, and a duplicate member even without one', () => {
    const escaped = TEST_TOKEN.replace('_', '\\u005f')
    const hidden = [
      withRaw('"note":"' + TEST_TOKEN + '"'),
      withRaw('"note":"' + escaped + '"'),
      withRaw('"note":"' + escaped + '","note":"clean"'),
      withRaw('"' + escaped + '":1,"other":2'),
      withRaw('"deep":{"a":[{"b":"' + escapeAll(TEST_TOKEN) + '"}]}'),
    ]
    for (const text of hidden) {
      expect(() => JSON.parse(text)).not.toThrow()
      expect(checkSessionBody(text, expectOk), text.slice(-80)).toEqual({ ok: false, problem: 'token' })
    }
    expect(checkSessionBody(withRaw('"note":"a","note":"b"'), expectOk)).toEqual({ ok: false, problem: 'duplicate_key' })
    // The dangerous kind of duplicate: two owners. Which one counts depends on the parser.
    const twoOwners = '{"userId":"user-OTHER-B",' + JSON.stringify(S).slice(1)
    expect(JSON.parse(twoOwners).userId).toBe(TEST_USER)
    expect(checkSessionBody(twoOwners, expectOk)).toEqual({ ok: false, problem: 'duplicate_key' })
  })

  it('refuses the active secret and a registered credential of any shape', () => {
    const opaque = 'opaque-credential-0042'
    const text = JSON.stringify({ ...S, note: 'auth=' + opaque })
    expect(checkSessionBody(text, expectOk).ok).toBe(true)
    expect(checkSessionBody(text, { ...expectOk, secret: opaque })).toEqual({ ok: false, problem: 'token' })
    registerCredential(opaque)
    expect(checkSessionBody(text, expectOk)).toEqual({ ok: false, problem: 'token' })
  })

  it('refuses nesting beyond the limit without overflowing the stack', () => {
    const deep = JSON.stringify(S).slice(0, -1) + ',"x":' + '['.repeat(MAX_JSON_DEPTH + 5) + ']'.repeat(MAX_JSON_DEPTH + 5) + '}'
    expect(checkSessionBody(deep, expectOk)).toEqual({ ok: false, problem: 'too_deep' })
    const veryDeep = '['.repeat(300_000) + ']'.repeat(300_000)
    expect(checkSessionBody(veryDeep, expectOk)).toEqual({ ok: false, problem: 'too_deep' })
  })

  it('I4: refuses text that would not be written as the same bytes (a lone surrogate)', () => {
    const lone = String.fromCharCode(0xd83d)
    const text = JSON.stringify(S).replace('COMPLETE', 'COMPLETE' + lone)
    expect(() => JSON.parse(text)).not.toThrow()
    expect(isWellFormedText(text)).toBe(false)
    expect(checkSessionBody(text, expectOk)).toEqual({ ok: false, problem: 'not_text' })
    // A proper pair, and an ESCAPED lone surrogate (plain ASCII in the text), are fine.
    const pair = String.fromCodePoint(0x1f600)
    expect(checkSessionBody(JSON.stringify({ ...S, note: pair }), expectOk).ok).toBe(true)
    expect(checkSessionBody(withRaw('"note":"\\ud83d"'), expectOk).ok).toBe(true)
  })
})

describe('release-S8: a number the content hash cannot tell apart is refused', () => {
  it('bodies that differ only in such a number never share a hash: each is refused', () => {
    for (const [a, b] of [
      ['9007199254740992', '9007199254740993'],
      ['1e400', 'null'],
      ['0.1', '0.10000000000000001'],
      ['1', '1e-400'],
    ] as const) {
      const ca = checkSessionBody(withRaw('"n":' + a), expectOk)
      const cb = checkSessionBody(withRaw('"n":' + b), expectOk)
      if (ca.ok && cb.ok) expect(ca.hash, a + ' vs ' + b).not.toBe(cb.hash)
    }
    for (const lossy of ['9007199254740993', '1e400', '-1e400', '0.10000000000000001', '1e-400', '123456789012345678901']) {
      expect(checkSessionBody(withRaw('"n":' + lossy), expectOk), lossy).toEqual({ ok: false, problem: 'lossy_number' })
      // Also inside arrays and nested objects.
      expect(checkSessionBody(withRaw('"n":{"m":[1,' + lossy + ']}'), expectOk), lossy).toEqual({
        ok: false,
        problem: 'lossy_number',
      })
    }
  })

  it('reverify-sync-2: the rule is the shortest round-trip form, not exactness', () => {
    // 2^64 is exactly representable, yet refused: its shortest form is 18446744073709552000.
    expect(isLosslessNumber('18446744073709551616')).toBe(false)
    // Neither of these is the exact value of its double, yet each is its shortest form.
    expect(isLosslessNumber('18446744073709552000')).toBe(true)
    expect(isLosslessNumber('100000000000000000000000')).toBe(true)
    expect(isLosslessNumber('0.1')).toBe(true)
    // So of two spellings of one double, at most one is accepted and no hash is shared.
    expect(checkSessionBody(withRaw('"n":18446744073709551616'), expectOk)).toEqual({ ok: false, problem: 'lossy_number' })
    expect(checkSessionBody(withRaw('"n":18446744073709552000'), expectOk).ok).toBe(true)
  })

  it('numbers written in the shortest round-trip form of their double are accepted, in any spelling', () => {
    for (const ok of ['0', '-0', '1', '1.0', '1.50', '1e3', '1E+3', '0.1', '-2.5e-3', '9007199254740992', '1e21', '5e-324', '1.7976931348623157e308']) {
      expect(checkSessionBody(withRaw('"n":' + ok), expectOk).ok, ok).toBe(true)
    }
    // Digits inside strings are text, not numbers.
    expect(checkSessionBody(withRaw('"n":"9007199254740993"'), expectOk).ok).toBe(true)
    expect(checkSessionBody(withRaw('"n\\"x":"1e400"'), expectOk).ok).toBe(true)
  })
})

describe('decodeUtf8Strict (I4)', () => {
  it('round-trips valid UTF-8 exactly and refuses invalid bytes', () => {
    const text = JSON.stringify({ ...S, note: 'grüße ' + String.fromCodePoint(0x1f600) })
    const bytes = Buffer.from(text, 'utf8')
    const decoded = decodeUtf8Strict(bytes)
    expect(decoded).toBe(text)
    expect(Buffer.from(decoded!, 'utf8').equals(bytes)).toBe(true)
    const bad = Buffer.from(bytes)
    bad[10] = 0xff
    expect(decodeUtf8Strict(bad)).toBeNull()
    expect(decodeUtf8Strict(Buffer.from([0xc3]))).toBeNull()
    expect(decodeUtf8Strict(Buffer.from([0xed, 0xa0, 0x80]))).toBeNull()
  })

  it('keeps a byte order mark, so the text is never silently three bytes shorter', () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')])
    const decoded = decodeUtf8Strict(bytes)!
    expect(decoded).toHaveLength(3)
    expect(Buffer.from(decoded, 'utf8').equals(bytes)).toBe(true)
    expect(() => JSON.parse(decoded)).toThrow()
  })
})
