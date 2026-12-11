<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import type { FlushScript } from '../../src/contracts/script.ts'
  import type { ExportFormat } from '../../src/contracts/export.ts'
  import { runExport } from '#source/ui-core/replay/export-run.ts'
  import { estimateGifBytes, exportChoices, fmtBytes, loadExporter, supportedFormatsOf,
    type ExportModule } from '#source/ui-core/replay/exporting.ts'
  import { createSolver, type SolverKind } from '#source/ui-core/replay/solvers.ts'
  import { narrativeSolver, narrativeSkin } from '../lib/narrative-playback.ts'
  import { clipRange, type ClipLength } from './clip.ts'
  import { fontsReady } from '../design/local-font.ts'
  import { cardCanvas, shareCardSkin } from './export-skins.ts'
  import type { ReplayRuntime } from './runtime.ts'

  let { script, runtime, kind, hud, sound, time }: {
    script: FlushScript; runtime: ReplayRuntime; kind: SolverKind; hud: boolean; sound: boolean; time: number
  } = $props()
  const uid = $props.id()
  let open = $state(false)
  let mod = $state.raw<ExportModule | null>(null)
  let supported = $state<ExportFormat[]>([])
  let loaded = $state(false)
  let scope = $state<ClipLength>(10)
  let gifWidth = $state(640)
  let audio = $state(false)
  let busy = $state(false)
  let progress = $state(0)
  let message = $state('')
  let url = $state('')
  let name = $state('')
  const life = new AbortController()
  let run: AbortController | null = null
  let anchor = $state<HTMLAnchorElement>()
  let trigger = $state<HTMLButtonElement>()

  function forget() { if (url) URL.revokeObjectURL(url); url = '' }
  onDestroy(() => { life.abort(); run?.abort(); forget() })
  async function toggle() {
    open = !open
    if (open && !loaded) {
      audio = sound
      const exporter = await loadExporter()
      const list = await supportedFormatsOf(exporter)
      if (life.signal.aborted) return
      mod = exporter
      supported = list
      loaded = true
    }
  }
  async function start(format: ExportFormat, card = false) {
    if (busy || !mod) return
    const at = time
    runtime.pause()
    busy = true
    message = card ? 'Rendering share card' : 'Rendering ' + format.toUpperCase()
    progress = 0
    const job = new AbortController()
    run = job
    forget()
    let released: (() => void) | undefined
    try {
      await fontsReady
      job.signal.throwIfAborted()
      const surface = runtime.exportSkin()
      released = surface.dispose
      const exporting = script
      const range = format === 'png' ? undefined : clipRange(scope, at, script.durationS, script.events)
      const gif = format === 'gif' ? await import('./gif.ts') : undefined
      const createCanvas = gif ? (w: number, h: number) => gif.createGifCanvas(gifWidth, Math.round(h * gifWidth / w))
        : card ? cardCanvas : undefined
      const result = await runExport({
        mod: gif ? { ...mod, exportReplay: gif.exportStudioGif } : mod,
        script: exporting, skin: narrativeSkin(card ? shareCardSkin(surface.skin) : surface.skin), solverKind: kind, hud, format, at, withSound: audio,
        deps: { ...(createCanvas ? { createCanvas } : {}),
          createSolver: async choice => narrativeSolver(await createSolver(choice), exporting) },
        ...(range ? { range } : {}),
        signal: job.signal, onProgress: (done, total) => { if (!job.signal.aborted) progress = done / Math.max(total, 1) },
      })
      job.signal.throwIfAborted()
      const blob = result.blob
      name = card ? 'opentoiletemetry-share-card.png' : result.fileName
      url = URL.createObjectURL(blob)
      message = ['File ready · ' + fmtBytes(blob.size), range?.note].filter(Boolean).join('. ')
      await tick()
      if (!life.signal.aborted) anchor?.click()
    } catch (err) {
      if (!life.signal.aborted) message = job.signal.aborted ? 'Export cancelled.' : err instanceof Error ? err.message : 'Export failed.'
    } finally {
      released?.()
      busy = false
      run = null
    }
  }
  function keyboard(event: KeyboardEvent) {
    if (event.key === 'Escape' && open && !busy) {
      open = false
      trigger?.focus()
    }
  }
</script>

<div class="export" onkeydown={keyboard} role="presentation">
  <button bind:this={trigger} aria-expanded={open} aria-controls={uid + '-export'} onclick={toggle}>Export</button>
  {#if open}
    <section class="menu" id={uid + '-export'} role="group" aria-label="Export the replay">
      <h4>Export replay</h4>
      {#if !loaded}<p role="status">Checking what this browser can export</p>
      {:else if !supported.length}<p role="status">Export is unavailable in this browser.</p>
      {:else}
        {#if supported.some(f => f !== 'png')}
          <fieldset disabled={busy}>
            <legend>GIF and video length</legend>
            {#each [3, 10] as seconds}
              <label><input type="radio" name={uid + '-length'} value={seconds} bind:group={scope} /> {seconds} seconds</label>
            {/each}
            <label><input type="radio" name={uid + '-length'} value="whole" bind:group={scope} /> Whole replay</label>
          </fieldset>
        {/if}
        {#each exportChoices(supported) as choice (choice.id)}
          {#if choice.id === 'gif' && choice.format}
            <label>GIF width
              <select bind:value={gifWidth} disabled={busy}>
                <option value={640}>640 px</option>
                <option value={960}>960 px</option>
              </select>
            </label>
          {/if}
          <button class="choice" disabled={busy || !choice.format} onclick={() => choice.format && start(choice.format)}>
            {choice.id === 'gif' ? 'GIF' : choice.id === 'video' ? 'Video' + (choice.format ? ' (' + choice.format.toUpperCase() + ')' : '') : choice.label}
            {#if !choice.format} (unavailable){/if}
          </button>
          {#if choice.id === 'gif' && scope === 'whole'}<p role="note">Estimated GIF size {fmtBytes(estimateGifBytes(script.durationS) * (gifWidth / 640) ** 2)}.</p>{/if}
        {/each}
        {#if supported.includes('mp4') || supported.includes('webm')}
          <label><input type="checkbox" bind:checked={audio} disabled={busy} /> Include sound in video</label>
        {/if}
        <button class="choice" disabled={busy || !supported.includes('png')} onclick={() => start('png', true)}>Share card (PNG)</button>
      {/if}
      {#if busy}<progress value={progress} max="1" aria-label="Export progress"></progress> <button onclick={() => run?.abort()}>Cancel</button>{/if}
      {#if message}<p role="status">{message}</p>{/if}
      {#if url}<a bind:this={anchor} href={url} download={name}>Download {name}</a>{/if}
      <p class="fine">Files are created on this device and include the reconstruction labels.</p>
    </section>
  {/if}
</div>
<style>
  .export { position:relative; }
  button { background:var(--raised); color:var(--text); border:1px solid var(--line); border-radius:4px; font-weight:600; min-height:2.15rem; padding:.3rem .75rem; }
  .menu { z-index:5; position:absolute; top:calc(100% + .4rem); right:0; width:min(19rem,76vw); padding:1rem; border:1px solid var(--line); background:var(--surface); color:var(--text); border-radius:var(--radius); box-shadow:0 10px 32px #0004; display:grid; gap:.5rem; }
  .menu h4 { margin:0 0 .25rem; }
  .choice { width:100%; text-align:left; font-size:.86rem; }
  label,.fine,p,legend { font-size:.8rem; }
  fieldset { border:0; display:grid; padding:.2rem .4rem; margin:0; }
  legend { color:var(--muted); }
  p { margin:0; overflow-wrap:anywhere; }
  .fine { color:var(--muted); }
  a { overflow-wrap:anywhere; }
  @media(max-width:670px){ .menu {position:fixed;top:auto;bottom:.65rem;left:.65rem;right:.65rem;width:auto;max-height:72dvh;overflow:auto} }
</style>
