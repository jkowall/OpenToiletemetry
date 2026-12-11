/**
 * Order-sensitive 64-bit hash (two independent FNV-1a style lanes) over integers,
 * quantised floats and strings. Used by Solver.hash().
 */
export class StateHasher {
  #a = 0x811c9dc5
  #b = 0x01000193 ^ 0x5bd1e995

  #mix(word: number): void {
    // feed 4 bytes of a 32-bit word into both lanes
    for (let i = 0; i < 4; i++) {
      const byte = (word >>> (i * 8)) & 0xff
      this.#a = Math.imul(this.#a ^ byte, 0x01000193)
      this.#b = Math.imul(this.#b ^ byte, 0x5bd1e995)
      this.#b ^= this.#b >>> 15
    }
  }

  int(v: number): this {
    this.#mix(v | 0)
    return this
  }

  /** float quantised to 1e-3; NaN and infinities hash to fixed sentinels */
  num(v: number): this {
    if (Number.isNaN(v)) return this.int(0x7fc00000).int(1)
    if (!Number.isFinite(v)) return this.int(v > 0 ? 0x7f800000 : 0xff800000).int(2)
    const q = Math.round(v * 1000)
    // split into two 32-bit halves so large values do not overflow
    const hi = Math.floor(q / 4294967296)
    const lo = q - hi * 4294967296
    return this.int(hi).int(lo >>> 0)
  }

  bool(v: boolean): this {
    return this.int(v ? 1 : 0)
  }

  str(s: string): this {
    this.int(s.length)
    for (let i = 0; i < s.length; i++) this.int(s.charCodeAt(i))
    return this
  }

  digest(): string {
    const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
    return hex(this.#a) + hex(this.#b)
  }
}
