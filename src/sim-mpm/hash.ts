/**
 * Order-sensitive 64-bit state hash: two independent 32-bit multiplicative lanes fed
 * one word at a time. Floats are quantised to 1e-3 as the Solver contract requires.
 * Not cryptographic; it only has to tell two simulation states apart.
 */
export class StateHasher {
  private a = 0x811c9dc5 | 0
  private b = 0x9747b28c | 0

  int(v: number): this {
    const w = v | 0
    let a = Math.imul(this.a ^ w, 0x01000193)
    a ^= a >>> 15
    this.a = a
    let b = Math.imul(this.b ^ w, 0x5bd1e995)
    b ^= b >>> 13
    this.b = Math.imul(b, 0x2545f491)
    return this
  }

  /** float quantised to 1e-3; non-finite values hash to distinct sentinels */
  num(v: number): this {
    if (v !== v) return this.int(0x7fc00000).int(1)
    if (v === Number.POSITIVE_INFINITY) return this.int(0x7f800000).int(2)
    if (v === Number.NEGATIVE_INFINITY) return this.int(0xff800000 | 0).int(3)
    const q = Math.round(v * 1000)
    if (q >= -2147483648 && q <= 2147483647) return this.int(q)
    // very large magnitudes: hash both halves so nothing is silently truncated
    const hi = Math.floor(q / 4294967296)
    return this.int(hi).int(q - hi * 4294967296)
  }

  bool(v: boolean): this {
    return this.int(v ? 1 : 0)
  }

  floats(arr: Float32Array, count: number): this {
    for (let i = 0; i < count; i++) this.num(arr[i]!)
    return this
  }

  ints(arr: Uint8Array | Int16Array | Int32Array, count: number): this {
    for (let i = 0; i < count; i++) this.int(arr[i]!)
    return this
  }

  digest(): string {
    const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
    return hex(this.a) + hex(this.b)
  }
}
