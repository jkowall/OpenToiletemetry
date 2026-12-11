import type { StageQuality } from '../../src/contracts/stage3d.ts'

/** Frame pacing belongs to the interactive host. An export keeps its chosen tier. */
export function qualityMonitor() {
  let fast = 0
  let slow = 0
  const reset = () => { fast = 0; slow = 0 }
  return {
    reset,
    sample(elapsed: number | undefined, quality: StageQuality): StageQuality {
      if (elapsed === undefined) return quality
      slow = elapsed > 28 ? slow + 1 : 0
      fast = elapsed > 0 && elapsed < 18 ? fast + 1 : 0
      if (quality !== 'low' && slow >= 8) {
        reset()
        return quality === 'high' ? 'medium' : 'low'
      }
      if (quality !== 'high' && fast >= 120) {
        reset()
        return quality === 'low' ? 'medium' : 'high'
      }
      return quality
    },
  }
}
