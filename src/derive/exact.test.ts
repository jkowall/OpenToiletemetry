/**
 * Exact arithmetic (exact.ts) and the midpoint (stats.ts), checked against oracles that do
 * not share code with them: IEEE 754 addition and division are themselves correctly
 * rounded, so `a + b` and `a / b` are the reference for a sum of two terms and for a
 * quotient; ECMAScript's Number(bigint) is the reference for longer sums.
 */
import { describe, expect, it } from 'vitest'
import { ExactSum, MIN_EXP2, ratioToNumber, toScaledBig } from './exact.ts'
import { median, midpoint } from './stats.ts'
import { rng } from './testing.ts'

const F64 = new Float64Array(1)
const U64 = new BigUint64Array(F64.buffer)

/** A random finite double drawn over the whole range of bit patterns (all exponents, both signs). */
function randomDouble(r: () => number): number {
  for (;;) {
    const hi = BigInt(Math.floor(r() * 0x100000000))
    const lo = BigInt(Math.floor(r() * 0x100000000))
    U64[0] = (hi << 32n) | lo
    const x = F64[0] as number
    if (Number.isFinite(x)) return x
  }
}

/** A random double of moderate size, where sums of many terms stay well inside the range. */
function moderate(r: () => number): number {
  return (r() - 0.5) * 10 ** Math.floor(r() * 12 - 4)
}

const EDGES = [
  0,
  5e-324,
  -5e-324,
  1e-323,
  2.2250738585072014e-308,
  2.225073858507201e-308,
  1,
  -1,
  1 + Number.EPSILON,
  1 - Number.EPSILON / 2,
  0.1,
  1e-321,
  1e308,
  -1e308,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.MAX_VALUE / 2,
  Number.MIN_VALUE * 3,
]

describe('toScaledBig and ratioToNumber', () => {
  it('every finite double converts to an integer count of 2^-1074 and back unchanged', () => {
    const r = rng(11)
    const samples = [...EDGES]
    for (let k = 0; k < 20_000; k++) samples.push(randomDouble(r))
    for (const x of samples) {
      const back = ratioToNumber(toScaledBig(x), 1n, MIN_EXP2)
      expect(Object.is(back, x === 0 ? 0 : x), String(x)).toBe(true)
    }
  })

  it('every power of two from 2^-1074 to 2^1023 is produced exactly', () => {
    for (let e = MIN_EXP2; e <= 1023; e++) {
      // the reference is built from the bit pattern, not from Math.pow
      U64[0] = e >= -1022 ? BigInt(e + 1023) << 52n : 1n << BigInt(e + 1074)
      expect(ratioToNumber(1n, 1n, e), `2^${e}`).toBe(F64[0])
    }
    expect(ratioToNumber(1n, 1n, 1024)).toBe(Number.POSITIVE_INFINITY)
    expect(ratioToNumber(-1n, 1n, 5000)).toBe(Number.NEGATIVE_INFINITY)
    // below half of the smallest double: 0; exactly half is a tie and goes to the even 0
    expect(ratioToNumber(1n, 1n, -1076)).toBe(0)
    expect(ratioToNumber(1n, 1n, -1075)).toBe(0)
    expect(ratioToNumber(3n, 1n, -1076)).toBe(5e-324)
    expect(ratioToNumber(3n, 1n, -1075)).toBe(1e-323) // 1.5 units: tie, to the even 2
  })

  it('a quotient of two doubles equals IEEE division, which is correctly rounded', () => {
    const r = rng(12)
    const pool = [...EDGES.filter((x) => x !== 0)]
    for (let k = 0; k < 4000; k++) pool.push(randomDouble(r), moderate(r))
    let checked = 0
    for (let k = 0; k < 20_000; k++) {
      const a = pool[Math.floor(r() * pool.length)] as number
      const b = pool[Math.floor(r() * pool.length)] as number
      if (b === 0) continue
      const got = ratioToNumber(toScaledBig(a), toScaledBig(b))
      const want = a / b
      expect(Object.is(got, want === 0 ? 0 : want), `${a} / ${b}: ${got} vs ${want}`).toBe(true)
      checked++
    }
    expect(checked).toBeGreaterThan(15_000)
  })

  it('ties go to the even neighbour, and a sticky remainder breaks the tie upward', () => {
    const two53 = 2n ** 53n
    // 2^53 + 1 lies exactly between 2^53 and 2^53 + 2: the even one is 2^53
    expect(ratioToNumber(two53 + 1n, 1n)).toBe(9007199254740992)
    // 2^53 + 3 lies between 2^53 + 2 and 2^53 + 4: the even one is 2^53 + 4
    expect(ratioToNumber(two53 + 3n, 1n)).toBe(9007199254740996)
    // just above the tie
    expect(ratioToNumber((two53 + 1n) * 1000n + 1n, 1000n)).toBe(9007199254740994)
    expect(ratioToNumber(1n, 3n)).toBe(1 / 3)
    expect(ratioToNumber(-2n, 3n)).toBe(-2 / 3)
    expect(ratioToNumber(2n, -3n)).toBe(-2 / 3)
    expect(ratioToNumber(0n, 7n)).toBe(0)
    expect(Number.isNaN(ratioToNumber(1n, 0n))).toBe(true)
  })
})

describe('ExactSum', () => {
  it('a sum of two terms equals IEEE addition, which is correctly rounded', () => {
    const r = rng(13)
    const pool = [...EDGES]
    for (let k = 0; k < 4000; k++) pool.push(randomDouble(r), moderate(r))
    for (let k = 0; k < 20_000; k++) {
      const a = pool[Math.floor(r() * pool.length)] as number
      const b = pool[Math.floor(r() * pool.length)] as number
      const s = new ExactSum()
      s.add(a)
      s.add(b)
      const want = a + b
      expect(Object.is(s.value, want === 0 ? 0 : want), `${a} + ${b}: ${s.value} vs ${want}`).toBe(true)
    }
  })

  it('a long sum equals the exact integer sum rounded once by Number(bigint), in any order', () => {
    const r = rng(14)
    for (let round = 0; round < 50; round++) {
      // multiples of 2^-40 below 2^20: x * 2^40 is an exact integer
      const terms: number[] = []
      for (let k = 0; k < 500; k++) terms.push(Math.round((r() - 0.3) * 2 ** 50) / 2 ** 40)
      let big = 0n
      for (const t of terms) big += BigInt(t * 2 ** 40)
      const want = Number(big) / 2 ** 40
      const forward = new ExactSum()
      const backward = new ExactSum()
      for (const t of terms) forward.add(t)
      for (const t of [...terms].reverse()) backward.add(t)
      expect(forward.value).toBe(want)
      expect(backward.value).toBe(want)
    }
  })

  it('ten times 0.1 is exactly 1, and a large term does not swallow a small one', () => {
    const tenth = new ExactSum()
    let naive = 0
    for (let k = 0; k < 10; k++) {
      tenth.add(0.1)
      naive += 0.1
    }
    expect(naive).not.toBe(1) // 0.9999999999999999
    expect(tenth.value).toBe(1)
    const s = new ExactSum()
    for (const x of [1e100, 1, -1e100]) s.add(x)
    expect(s.value).toBe(1)
    expect(s.isNonZero).toBe(true)
    const zero = new ExactSum()
    for (const x of [1e100, -1e100, 0]) zero.add(x)
    expect(zero.value).toBe(0)
    expect(zero.isNonZero).toBe(false)
  })

  it('the unit conversion happens once, at the end: no overflow and no lost term', () => {
    const big = new ExactSum()
    big.add(1e308)
    big.add(1e308)
    expect(big.value).toBe(Number.POSITIVE_INFINITY) // 2e308 is not a double
    expect(big.dividedBy(1000)).toBe(2e305) // but 2e305 is
    const tiny = new ExactSum()
    for (let k = 0; k < 10; k++) tiny.add(1e-321)
    expect(1e-321 / 1000).toBe(0) // each term on its own underflows
    expect(tiny.dividedBy(1000)).toBe(1e-323)
    // a quotient that is exactly representable is returned exactly
    const s = new ExactSum()
    for (const x of [1800, 1800.5, 0.25]) s.add(x)
    expect(s.dividedBy(3600)).toBe(3600.75 / 3600)
  })

  it('a non-finite term or a bad divisor gives NaN, never a number', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const s = new ExactSum()
      s.add(1)
      s.add(bad)
      expect(Number.isNaN(s.value)).toBe(true)
    }
    const s = new ExactSum()
    s.add(1)
    for (const divisor of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(Number.isNaN(s.dividedBy(divisor)), String(divisor)).toBe(true)
    }
  })
})

describe('g3r-011: the median midpoint is the correctly rounded mean of the two middle values', () => {
  /** (a + b) / 2 from exact integers, rounded once: the reference. */
  const exactMid = (a: number, b: number): number => ratioToNumber(toScaledBig(a) + toScaledBig(b), 2n, MIN_EXP2)

  it('median([-1, 1 + 2^-52]) is 2^-53, not 0', () => {
    // the exact midpoint is (2^-52) / 2; the old a + (b - a) / 2 rounded b - a to 2 first
    expect(median([-1, 1 + Number.EPSILON])).toBe(Number.EPSILON / 2)
    expect(Number.EPSILON / 2).toBe(1.1102230246251565e-16)
    expect(median([1 + Number.EPSILON, -1])).toBe(Number.EPSILON / 2)
    expect(midpoint(-1, 1 + Number.EPSILON)).toBe(exactMid(-1, 1 + Number.EPSILON))
  })

  it('never overflows: opposite and equal signs at the top of the range', () => {
    expect(median([-1e308, 1e308])).toBe(0)
    expect(median([1e308, 1.5e308])).toBe(1.25e308)
    expect(median([-Number.MAX_VALUE, Number.MAX_VALUE])).toBe(0)
    expect(median([Number.MAX_VALUE, Number.MAX_VALUE])).toBe(Number.MAX_VALUE)
    expect(median([-Number.MAX_VALUE, -Number.MAX_VALUE])).toBe(-Number.MAX_VALUE)
    expect(median([Number.MAX_VALUE, 5e-324])).toBe(Number.MAX_VALUE / 2)
    expect(Object.is(median([-0, 0]), 0)).toBe(true)
  })

  it('subnormal results round once', () => {
    expect(median([5e-324, 1e-323])).toBe(exactMid(5e-324, 1e-323)) // 1.5 units: tie to the even 2
    expect(median([5e-324, 1e-323])).toBe(1e-323)
    expect(median([0, 5e-324])).toBe(0) // half a unit: tie to the even 0
    expect(median([5e-324, 1.5e-323])).toBe(1e-323) // 2 units exactly
  })

  it('agrees with the exact midpoint for random pairs over the whole double range', () => {
    const r = rng(15)
    const pool = [...EDGES]
    for (let k = 0; k < 4000; k++) pool.push(randomDouble(r), moderate(r))
    for (let k = 0; k < 40_000; k++) {
      const a = pool[Math.floor(r() * pool.length)] as number
      const b = pool[Math.floor(r() * pool.length)] as number
      const want = exactMid(a, b)
      expect(Object.is(midpoint(a, b), want), `mid(${a}, ${b}): ${midpoint(a, b)} vs ${want}`).toBe(true)
      expect(Object.is(median([a, b]), want)).toBe(true)
      // and it lies between the two values
      expect(want >= Math.min(a, b) && want <= Math.max(a, b)).toBe(true)
    }
  })
})
