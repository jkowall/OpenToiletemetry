import { describe, expect, it } from 'vitest'
import { audioFeedLength, evenSize } from './video.ts'

describe('evenSize', () => {
  it('keeps even sizes and rounds odd ones down, as H.264 4:2:0 requires', () => {
    expect(evenSize(960, 540)).toEqual({ width: 960, height: 540 })
    expect(evenSize(481, 271)).toEqual({ width: 480, height: 270 })
    expect(evenSize(1, 0)).toEqual({ width: 0, height: 0 })
  })
})

describe('audioFeedLength', () => {
  it('feeds whole AAC frames minus one so the audio never outlasts the video', () => {
    // 2.533 s at 48 kHz (76 frames at 30 fps): 121600 samples
    expect(audioFeedLength('aac', 121600)).toBe(117 * 1024)
    expect(audioFeedLength('aac', 121600) % 1024).toBe(0)
    expect(121600 - audioFeedLength('aac', 121600)).toBeLessThanOrEqual(2048)
    expect(audioFeedLength('aac', 4096)).toBe(3072)
  })
  it('leaves opus and very short tracks alone', () => {
    expect(audioFeedLength('opus', 121600)).toBe(121600)
    expect(audioFeedLength(null, 5)).toBe(5)
    expect(audioFeedLength('aac', 1500)).toBe(1500)
  })
})
