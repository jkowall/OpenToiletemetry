import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { checkDir, checkSource, formatProblem } from '../../scripts/check-svelte.ts'

describe('check-svelte', () => {
  it('reports compiler warnings and errors', () => {
    const warn = checkSource('<img src="a.png">', 'Warn.svelte')
    expect(warn.map((p) => p.severity)).toEqual(['warning'])
    expect(warn[0]!.code).toMatch(/a11y/)
    const err = checkSource('<div>{#if x}</div>', 'Broken.svelte')
    expect(err[0]!.severity).toBe('error')
    expect(formatProblem(err[0]!, '.')).toMatch(/^Broken\.svelte:\d+:\d+ error /)
  })

  it('accepts TypeScript in script blocks', () => {
    expect(checkSource('<script lang="ts">let n: number = 1</script>{n}', 'Ok.svelte')).toEqual([])
  })

  it('every .svelte file in web/ compiles without warnings or errors', () => {
    const { files, problems } = checkDir(fileURLToPath(new URL('../../web/', import.meta.url)))
    expect(files).toBeGreaterThan(10)
    expect(problems.map((p) => formatProblem(p, process.cwd()))).toEqual([])
  })
})
