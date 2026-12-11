import { fileURLToPath } from 'node:url'
import { loadContextBundleFile } from '../src/cli/context-bundle.ts'
import { createStaticServer, listenLoopback, type StaticServerOptions } from '../src/cli/serve.ts'

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))
export const fixtureOptions = {
  access: { kind: 'open-demo' },
  uiRoot: local('../dist/web'),
  derivedFile: local('../fixtures/demo/derived.json'),
  loadContext: () => loadContextBundleFile(local('../fixtures/demo/context.json')),
} satisfies StaticServerOptions

if (import.meta.main) {
  await listenLoopback(createStaticServer(fixtureOptions), Number(process.env.OTM_E2E_PORT ?? 5283))
}
