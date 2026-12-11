import type { CameraPreset } from '../../src/contracts/stage3d.ts'

export function cutawayRange(view: CameraPreset | 'custom' | null): readonly [number, number] {
  if (view === 'top') return [0, 0]
  if (view === 'section' || view === 'trap') return [.85, 1]
  if (view === 'low') return [.9, 1]
  return [0, 1]
}

export function presetCutaway(view: CameraPreset | 'custom' | null, requested: number): number {
  const [min, max] = cutawayRange(view)
  return Math.max(min, Math.min(max, requested))
}
