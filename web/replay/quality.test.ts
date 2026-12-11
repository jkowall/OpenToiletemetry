import { expect, it } from 'vitest'
import type { StageQuality } from '../../src/contracts/stage3d.ts'
import { qualityMonitor } from './quality.ts'

it('lowers one tier on sustained slow frames and recovers only after a longer uninterrupted fast run', () => {
  const monitor = qualityMonitor()
  let quality: StageQuality = 'high'
  function frames(count: number, interval: number) {
    for (let i = 0; i < count; i++) quality = monitor.sample(interval, quality)
    return quality
  }
  expect(frames(8, 32)).toBe('medium')
  expect(frames(8, 35)).toBe('low')
  expect(frames(119, 16)).toBe('low')
  expect(frames(1, 23)).toBe('low')
  expect(frames(119, 16)).toBe('low')
  expect(frames(1, 16)).toBe('medium')
  expect(frames(120, 16)).toBe('high')
  expect(frames(7, 35)).toBe('high')
  monitor.reset()
  expect(frames(7, 35)).toBe('high')
})
