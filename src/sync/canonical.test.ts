import { describe, expect, it } from 'vitest'
import { bodyHash, canonicalJson, sha256Hex } from './canonical.ts'

describe('canonicalJson', () => {
  it('is independent of key order, at every depth', () => {
    const a = { b: 1, a: { y: [1, 2], x: 'q' }, c: null }
    const b = { c: null, a: { x: 'q', y: [1, 2] }, b: 1 }
    expect(canonicalJson(a)).toBe(canonicalJson(b))
    expect(canonicalJson(a)).toBe('{"a":{"x":"q","y":[1,2]},"b":1,"c":null}')
  })

  it('sorts integer-like keys as strings ("10" before "2")', () => {
    // A plain object would enumerate "2" before "10"; the spec sorts by string comparison.
    const value = { '2': 'two', '10': 'ten', b: true, '1': 'one' }
    expect(canonicalJson(value)).toBe('{"1":"one","10":"ten","2":"two","b":true}')
    expect(canonicalJson(JSON.parse('{"10":0,"2":0}'))).toBe(canonicalJson({ '2': 0, '10': 0 }))
  })

  it('keeps arrays in order, including nested arrays of objects', () => {
    const value = { m: [[3, 1], [{ z: 1, a: 2 }], []] }
    expect(canonicalJson(value)).toBe('{"m":[[3,1],[{"a":2,"z":1}],[]]}')
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]))
  })

  it('sorts by UTF-16 code units, not locale', () => {
    // 'Z' (0x5a) < 'a' (0x61) < 'é' (0xe9); localeCompare would put 'é' near 'e'.
    expect(canonicalJson({ é: 1, a: 2, Z: 3, f: 4 })).toBe('{"Z":3,"a":2,"f":4,"é":1}')
  })

  it('serialises strings and numbers exactly as JSON.stringify does', () => {
    expect(canonicalJson({ s: 'line\n"q" ', n: 1e21, f: 0.1, neg: -0 })).toBe(
      '{"f":0.1,"n":1e+21,"neg":0,"s":"line\\n\\"q\\" "}',
    )
  })

  it('treats the same body with different whitespace and order as the same content', () => {
    const t1 = '{"id":"s1","metrics":[{"series":"a","value":"1"}],"updated":"x"}'
    const t2 = '{\n  "updated": "x",\n  "metrics": [ { "value": "1", "series": "a" } ],\n  "id": "s1"\n}'
    expect(bodyHash(JSON.parse(t1))).toBe(bodyHash(JSON.parse(t2)))
  })
})

describe('sha256Hex', () => {
  it('returns full lowercase hex of the UTF-8 bytes', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('é')).toMatch(/^[0-9a-f]{64}$/)
    expect(sha256Hex('é')).not.toBe(sha256Hex('e'))
  })
})
