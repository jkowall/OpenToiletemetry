/**
 * Thin, never-throwing wrappers around the flush-script compiler for the two places the
 * UI replays: a real session from the dataset, and the what-if playground.
 */
import type { DerivedDataset, DerivedSession, MetricDef } from '../../contracts/derived.ts'
import type { FlushScript } from '../../contracts/script.ts'
import { compile } from '../../script/index.ts'
import { buildPlaygroundSession, playgroundSettings, sanitizeInputs } from './playground.ts'
import type { PlaygroundInputs } from './playground.ts'

export type CompileOutcome = { ok: true; script: FlushScript } | { ok: false; error: string }

function attempt(run: () => FlushScript): CompileOutcome {
  try {
    return { ok: true, script: run() }
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.message ? err.message : 'unknown error' }
  }
}

/** Compile one dataset session with the dataset's own settings, registry and demo flag. */
export function compileForDataset(
  session: DerivedSession,
  dataset: Pick<DerivedDataset, 'settings' | 'registry' | 'demo'>,
): CompileOutcome {
  return attempt(() =>
    compile(session, { settings: dataset.settings, registry: dataset.registry, demo: dataset.demo === true }),
  )
}

/**
 * Compile the playground's synthetic session. Always demo: every exported frame then
 * carries the DEMO watermark, because none of it is anyone's data. Only the registry
 * (metric labels and units, no values) comes from the loaded dataset. The result carries
 * inputSource 'made-up'.
 */
export function compilePlayground(inputs: Partial<PlaygroundInputs>, registry: MetricDef[]): CompileOutcome {
  return attempt(() => {
    const session = buildPlaygroundSession(inputs)
    const script = compile(session, {
      settings: playgroundSettings(sanitizeInputs(inputs)),
      registry,
      demo: true,
    })
    // CompileContext has no input source: the caller marks made-up inputs on the result,
    // so skins label measured-kind readouts as made-up inputs.
    return { ...script, inputSource: 'made-up' }
  })
}
