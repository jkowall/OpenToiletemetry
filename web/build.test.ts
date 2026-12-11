import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { expect, it } from 'vitest'
import { productionDependencyRoots } from '../vite.web.config.ts'
import { packageRoots } from '../scripts/vite-third-party-notices.ts'
import { CONTENT_SECURITY_POLICY } from '../src/cli/serve.ts'
import { NON_AFFILIATION } from '../src/contracts/legal.ts'

it('ships notices for the emitted modules, a static CSP, and lazy replay dependencies', async () => {
  const result = await build({
    configFile: fileURLToPath(new URL('../vite.web.config.ts', import.meta.url)),
    logLevel: 'silent',
    build: { write: false },
  })
  if (Array.isArray(result) || !('output' in result)) throw new Error('Expected one web build')
  const { output } = result
  const chunks = output.filter(file => file.type === 'chunk')
  function assetText(name: string) {
    const asset = output.find(file => file.type === 'asset' && file.fileName === name)
    if (asset?.type !== 'asset') throw new Error('Missing build output ' + name)
    return String(asset.source)
  }
  const notices = assetText('THIRD_PARTY_NOTICES.txt')
  expect(notices).toContain(NON_AFFILIATION)
  const packages = productionDependencyRoots(packageRoots(chunks.flatMap(chunk => Object.keys(chunk.modules)))).map(root => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    expect(notices).toContain('\n' + pkg.name + ' ' + pkg.version + '\nLicense: ')
    return pkg.name
  })
  expect(packages).toEqual(expect.arrayContaining(['three', 'mediabunny', 'gifenc', 'svelte', 'clsx', '@observablehq/plot', 'd3-scale',
    'internmap', 'isoformat', 'interval-tree-1d', 'binary-search-bounds']))

  const html = assetText('index.html')
  const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)
  expect(meta?.[1]?.replaceAll('&#39;', "'")).toBe(
    CONTENT_SECURITY_POLICY.split('; ').filter(dir => !dir.startsWith('frame-ancestors ')).join('; '),
  )
  expect(meta!.index).toBeLessThan(html.indexOf('<script'))

  // Follow only the static import edges the browser takes when opening Overview.
  const initial = new Set(chunks.filter(c => c.isEntry || c.facadeModuleId?.endsWith('/web/views/overview/index.svelte')))
  expect(initial.size).toBe(2)
  for (const chunk of initial) {
    expect(chunk.moduleIds.filter(id => /\/node_modules\/(three|gifenc|mediabunny)\//.test(id)), chunk.fileName).toEqual([])
    for (const dep of chunks) if (chunk.imports.includes(dep.fileName)) initial.add(dep)
  }
}, 60_000)
