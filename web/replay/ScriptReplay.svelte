<script lang="ts">
  import { untrack } from 'svelte'
  import type { DerivedSession } from '../../src/contracts/derived.ts'
  import type { FlushScript } from '../../src/contracts/script.ts'
  import type { CameraPreset, StageQuality } from '../../src/contracts/stage3d.ts'
  import { isReplayable, posterTime } from '#source/ui-core/replay/describe.ts'
  import { route } from '#source/ui-core/lib/stores.ts'
  import { experimentalEnabled, type SolverKind } from '#source/ui-core/replay/solvers.ts'
  import { eventDescriptions } from '../lib/replay-description.ts'
  import ReplayDeck from './ReplayDeck.svelte'
  import { openReplay, type ReplayRuntime } from './runtime.ts'

  let { script, session = null, compact = false, preview = false, headingLevel }: {
    script: FlushScript; session?: DerivedSession | null; compact?: boolean; preview?: boolean; headingLevel?: 2 | 3
  } = $props()
  const events = $derived(eventDescriptions(script, session))
  const canExperiment = $derived(experimentalEnabled($route.query, null) || new URLSearchParams(location.search).get('experimental') === '1')
  let solver = $state<SolverKind>('kinematic')
  const kind = $derived(canExperiment ? solver : 'kinematic')
  let canvas = $state<HTMLCanvasElement>()
  let runtime = $state.raw<ReplayRuntime | null>(null)
  let time = $state(0), playing = $state(false), pending = $state<number | null>(null)
  let message = $state(''), contextLost = $state(false), failed = $state(false)
  let camera = $state<CameraPreset | 'custom'>('hero'), actualQuality = $state<StageQuality>('high')
  let last: FlushScript | null = null
  const notice = $derived(contextLost ? 'The graphics context was lost. Playback is paused while it recovers.'
    : message || (runtime?.renderer === '2d' ? 'WebGL2 is unavailable. Showing the 2D cutaway.' : ''))

  $effect(() => {
    const node = canvas, current = script, choice = kind
    if (!node || !isReplayable(current)) return
    const job = new AbortController()
    const first = last !== current
    const strongest = preview && current.events.flatMap(e => e.kind === 'urine' ? e.curve : [])
      .reduce<{ t: number; q: number } | undefined>((best, point) => !best || point.q > best.q ? point : best, undefined)
    const start = first ? (strongest ? strongest.t : posterTime(current)) : untrack(() => time)
    last = current
    runtime = null
    failed = contextLost = playing = false
    camera = 'hero'
    actualQuality = 'high'
    const onFailure = (why: string) => {
      if (job.signal.aborted) return
      if (choice === 'mpm') {
        message = why + ' Using the kinematic solver.'
        solver = 'kinematic'
      } else {
        message = why + ' The event list describes this reconstruction.'
        failed = true
      }
    }
    void openReplay({
      canvas:node, script:current, kind:choice, signal:job.signal, initialTime:start, autoplay:first && !preview,
      onFrame: (t, play) => { time = t; playing = play },
      onPending: t => { pending = t }, onQuality: q => { actualQuality = q },
      onManualCamera: () => { camera = 'custom' },
      onContext: lost => { contextLost = lost }, onFailure,
    }).then(ready => { if (!job.signal.aborted) runtime = ready }, () => {
      onFailure('The replay could not start.')
      job.abort()
    })
    return () => { job.abort(); runtime = null }
  })
</script>

<ReplayDeck {script} items={events} bind:canvas {runtime} renderer={runtime?.renderer} bind:camera {actualQuality}
  {playing} {time} {pending} ready={!!runtime && !failed && !contextLost}
  status={failed ? 'Drawing unavailable' : !runtime ? 'Preparing replay…' : ''} {notice}
  {canExperiment} {kind} bind:solver {compact} {preview} {headingLevel}/>
