/**
 * Fixed-capacity particle store as parallel typed arrays. Particles stay in creation
 * order (removal compacts in place), so index 0 is always the oldest live particle and
 * consecutive particles from the same source are neighbours along the stream.
 */
import { FluidKind } from '../contracts/sim.ts'

/** Hard cap on live particles; beyond it the oldest are absorbed into the bowl. */
export const MAX_PARTICLES = 6000

/** particle is resting on the rim top and sliding inward */
export const FLAG_ON_RIM = 1
/** particle has touched porcelain (used for friction and skins that care) */
export const FLAG_ON_WALL = 2
/** marked for removal at the next compaction */
export const FLAG_DEAD = 4

export interface ParticleStore {
  count: number
  x: Float32Array
  y: Float32Array
  vx: Float32Array
  vy: Float32Array
  r: Float32Array
  kind: Uint8Array
  src: Int16Array
  /** volume carried in mL (urine and liquid stool only; 0 otherwise) */
  vol: Float64Array
  /** age in ticks */
  age: Uint16Array
  flags: Uint8Array
}

export function createParticleStore(capacity = MAX_PARTICLES): ParticleStore {
  return {
    count: 0,
    x: new Float32Array(capacity),
    y: new Float32Array(capacity),
    vx: new Float32Array(capacity),
    vy: new Float32Array(capacity),
    r: new Float32Array(capacity),
    kind: new Uint8Array(capacity),
    src: new Int16Array(capacity),
    vol: new Float64Array(capacity),
    age: new Uint16Array(capacity),
    flags: new Uint8Array(capacity),
  }
}

export const PARTICLE_FIELDS = ['x', 'y', 'vx', 'vy', 'r', 'kind', 'src', 'vol', 'age', 'flags'] as const
type Field = (typeof PARTICLE_FIELDS)[number]

export interface SpawnSpec {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  kind: number
  src: number
  vol: number
}

/** Append a particle. The caller must guarantee room (see makeRoom). Returns its index. */
export function pushParticle(p: ParticleStore, s: SpawnSpec): number {
  const i = p.count
  p.x[i] = s.x
  p.y[i] = s.y
  p.vx[i] = s.vx
  p.vy[i] = s.vy
  p.r[i] = s.r
  p.kind[i] = s.kind
  p.src[i] = s.src
  p.vol[i] = s.vol
  p.age[i] = 0
  p.flags[i] = 0
  p.count = i + 1
  return i
}

/** Remove every particle flagged FLAG_DEAD, preserving the order of the rest. */
export function compact(p: ParticleStore): void {
  let w = 0
  const n = p.count
  for (let i = 0; i < n; i++) {
    if (p.flags[i]! & FLAG_DEAD) continue
    if (w !== i) {
      // one line per field of PARTICLE_FIELDS: a loop over the field names is several
      // times slower here, because every array has a different element type
      p.x[w] = p.x[i]!
      p.y[w] = p.y[i]!
      p.vx[w] = p.vx[i]!
      p.vy[w] = p.vy[i]!
      p.r[w] = p.r[i]!
      p.kind[w] = p.kind[i]!
      p.src[w] = p.src[i]!
      p.vol[w] = p.vol[i]!
      p.age[w] = p.age[i]!
      p.flags[w] = p.flags[i]!
    }
    w++
  }
  p.count = w
}

/** A copy holding only the live prefix; never aliased with the store. */
export interface SavedParticles {
  count: number
  fields: Record<Field, Float32Array | Float64Array | Uint8Array | Int16Array | Uint16Array>
}

export function saveParticles(p: ParticleStore): SavedParticles {
  const fields = {} as SavedParticles['fields']
  for (const f of PARTICLE_FIELDS) fields[f] = p[f].slice(0, p.count)
  return { count: p.count, fields }
}

export function restoreParticles(p: ParticleStore, saved: SavedParticles): void {
  for (const f of PARTICLE_FIELDS) {
    const target = p[f]
    target.fill(0)
    target.set(saved.fields[f] as never)
  }
  p.count = saved.count
}

export function isVolumeKind(kind: number): boolean {
  return kind === FluidKind.urine || kind === FluidKind.liquidStool
}
