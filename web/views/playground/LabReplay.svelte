<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { FlushScript } from '../../../src/contracts/script.ts'
  import type { CameraPreset, StageQuality } from '../../../src/contracts/stage3d.ts'
  import { isReplayable } from '#source/ui-core/replay/describe.ts'
  import { experimentalEnabled, type SolverKind } from '#source/ui-core/replay/solvers.ts'
  import { SKINS } from '#source/ui-core/replay/skins.ts'
  import ReplayDeck from '../../replay/ReplayDeck.svelte'
  import { openStudio, type Studio } from './studio.ts'
  import { labEvents } from './lab.ts'

  let { script, start, editedIds, editing, query, controls }: {
    script: FlushScript; start: number; editedIds: ReadonlySet<string>; editing: boolean
    query: Record<string,string>; controls: Snippet
  } = $props()
  let canvas = $state<HTMLCanvasElement>()
  let studio = $state.raw<Studio>()
  let loaded = $state.raw<FlushScript>()
  let presentation = $state('stage3d')
  const renderer = $derived(studio ? (studio.renderer === '3d' && presentation === 'stage3d' ? '3d' : '2d') : undefined)
  let time = $state(0), playing = $state(false), lost = $state(false)
  let pending = $state<number | null>(null), error = $state('')
  let tier = $state<StageQuality>('high'), camera = $state<CameraPreset | 'custom'>('hero')
  let solver = $state<SolverKind>('kinematic')
  const experimental = $derived(experimentalEnabled(query, null) || new URLSearchParams(location.search).get('experimental') === '1')
  const kind = $derived(experimental ? solver : 'kinematic')
  const items = $derived(labEvents(script, editedIds))
  const canPlay = $derived(isReplayable(script))
  const ready = $derived(loaded === script && !editing && !error && !lost && canPlay)
  const status = $derived(error || (lost ? 'The graphics context was lost. Playback is paused while it recovers.'
    : !canPlay ? 'Add urine or stool to preview a release.' : !loaded ? 'Preparing the stage…' : ''))

  $effect(() => {
    const node = canvas
    if (!node) return
    const life = new AbortController()
    void openStudio(node, {
      frame: (t, play) => { time = t; playing = play },
      manualCamera: () => { camera = 'custom' }, context: v => { lost = v },
      pending: v => { pending = v }, quality: q => { tier = q },
      error: msg => { error = msg },
    }, life.signal).then(value => { if (!life.signal.aborted) { studio = value; presentation = value.renderer === '3d' ? 'stage3d' : 'cutaway' } },
      () => { if (!life.signal.aborted) error = 'The drawing surface could not be opened.' })
    return () => life.abort()
  })
  $effect(() => {
    const host = studio, next = script, mode = kind, at = start
    if (!host) return
    let active = true
    loaded = undefined
    error = ''
    if (!isReplayable(next)) host.pause()
    void host.load(next, mode, at).then(() => { if (active) loaded = next },
      () => { if (active) error = 'The replay could not load these inputs.' })
    return () => { active = false }
  })
</script>

<ReplayDeck {script} {items} bind:canvas runtime={studio} {renderer} bind:camera actualQuality={tier}
  {playing} {time} {pending} {ready} {status} {presentation} inputs={controls} canExperiment={experimental} {kind} bind:solver
  notice={studio?.renderer === '2d' ? 'WebGL2 is unavailable. Showing a 2D replay.' : ''}>
  {#snippet extraSettings()}
    <label>Presentation
      <select aria-label="Presentation" disabled={!studio} value={presentation} onchange={e => {
        presentation = e.currentTarget.value; studio?.setPresentation(presentation)
      }}>
        {#if studio?.renderer === '3d'}<option value="stage3d">Porcelain studio · 3D</option>{/if}
        {#each SKINS as skin}<option value={skin.id}>{skin.name} · 2D</option>{/each}
      </select>
    </label>
  {/snippet}
</ReplayDeck>
