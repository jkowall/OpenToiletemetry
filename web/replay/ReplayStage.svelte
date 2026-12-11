<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { FlushScript } from '../../src/contracts/script.ts'
  import type { CameraPreset } from '../../src/contracts/stage3d.ts'
  import type { activeCaptions } from '../lib/narrative.ts'
  import Caption from './Caption.svelte'

  let { canvas = $bindable(), renderer, camera, setCamera, script, captions, compact, madeUp, status,
    emitting, idle, poster = false, viewSettings, summaryId, fullscreen, toggleFullscreen }: {
    emitting: boolean; idle: boolean; poster?: boolean; viewSettings: Snippet; canvas?: HTMLCanvasElement; renderer?: '2d' | '3d'; camera: CameraPreset | 'custom'
    setCamera: (preset: CameraPreset) => void; script: FlushScript; captions: ReturnType<typeof activeCaptions>
    compact: boolean; madeUp: boolean; status: string; summaryId: string; fullscreen: boolean; toggleFullscreen: () => void
  } = $props()
  const presets = ['hero','section','top','low','trap'] as const
</script>

<div class="stage" class:compact class:poster>
  <div class="viewport">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_interactive_element_to_noninteractive_role -->
    <canvas bind:this={canvas} role="img" tabindex={poster ? -1 : 0} data-renderer={renderer}
      aria-label={madeUp ? 'Modeled reconstruction from made-up inputs' : 'Modeled session reconstruction. Space plays or pauses. Left and right seek.'}
      aria-describedby={summaryId}></canvas>
  </div>
    <div class="live-tools">
    <div class="status-strip">
      {#if script.demo}<b class="stamp" title="Synthetic demo data">DEMO</b>{/if}
      <span class="context">{madeUp ? 'Made-up inputs' : 'Session reconstruction'}</span>
    </div>
    <div class="stage-actions">
      {#if renderer === '3d'}
        {@render viewSettings()}
        <span class="origin-key" class:inactive={!emitting}>Modeled origin</span>
        <label class="camera stage-tools" class:idle title="Camera preset">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/></svg>
          <select aria-label="Camera preset" value={camera} onchange={e => {
            const preset = e.currentTarget.value as CameraPreset
            if (presets.includes(preset)) setCamera(preset)
          }}>
            {#each presets as p}<option value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>{/each}
            {#if camera === 'custom'}<option value="custom">Custom</option>{/if}
          </select>
        </label>
      {/if}
      {#if !poster}<button class="fullscreen" title={fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'} aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
        aria-keyshortcuts="F" onclick={toggleFullscreen}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <path d={fullscreen ? 'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6'}/>
        </svg>
      </button>{/if}
    </div>
    </div>
    {#if status}<p class="overlay" role="status">{status}</p>{/if}
  <div class="captions">
    {#each captions as caption}<Caption {caption}/>{/each}
  </div>
</div>

<style>
  .stage { position:relative; min-width:0; display:flex; flex-direction:column; }
  .live-tools { order:-1; display:flex; align-items:center; gap:.4rem; padding:.35rem .55rem; background:var(--raised); }
  .viewport { aspect-ratio:1.72; min-height:19rem; max-height:72dvh; position:relative; background:var(--stage); border-radius:var(--radius) var(--radius) 0 0; overflow:hidden; }
  .compact .viewport { aspect-ratio:1.74; min-height:15rem; }
  canvas { display:block; position:absolute; inset:0; width:100%; height:100%; touch-action:none; cursor:grab; }
  canvas:active { cursor:grabbing; }
  canvas:focus-visible { outline:3px solid #b6ecd7; outline-offset:-4px; }
  .overlay { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); color:#eaf3ef; font:.8rem/1.4 var(--mono); background:#16272bee; padding:.5rem .8rem; border-radius:4px; }
  .stage-actions,.status-strip { display:flex; align-items:center; }
  .stage-actions { margin-inline-start:auto; gap:.25rem; pointer-events:none; }
  .stage-tools,.fullscreen { pointer-events:auto; }
  .stage-tools,.status-strip,button.fullscreen { border-radius:5px; background:#112024ec; border:1px solid #a1cbbe47; color:#e3f1ea; }
  .stage-tools { transition:opacity .18s; }
  .stage-tools.idle:not(:focus-within) { opacity:0; pointer-events:none; }
  .status-strip { gap:.45rem; padding:.32rem .48rem; font:500 .68rem/1.2 var(--sans); pointer-events:none; }
  .stamp { padding:.13rem .29rem; color:#acf3d8; border:1px solid #789d92; border-radius:2px; font:650 .62rem/1 var(--mono); letter-spacing:.055em; }
  .camera { display:flex; align-items:center; gap:.35rem; padding-left:.55rem; position:relative; }
  .camera select,.fullscreen { min-height:2.15rem; color:inherit; border:0; border-radius:4px; background:transparent; }
  .camera select { padding:.15rem .35rem .15rem 0; font:550 .75rem/1.25 var(--sans); }
  .camera option { color:#f2f7f4; background:#1f3032; }
  .fullscreen { display:grid; place-items:center; width:2.2rem; padding:0; cursor:pointer; }
  .camera:focus-within,.fullscreen:focus-visible { outline:2px solid #b6ecd7; outline-offset:-2px; }
  .captions { display:flex; flex-wrap:wrap; align-items:baseline; gap:.2rem 1rem; min-width:0; padding:.45rem .8rem; color:var(--text); background:var(--raised); border-bottom:1px solid var(--line); font:.76rem/1.4 var(--mono); }
  .captions :global(.caption) { padding:.16rem .5rem; border:1px solid var(--line); border-radius:.3rem; background:var(--surface); }
  .captions :global(.caption + .caption) { position:relative; }
  .captions :global(.caption + .caption)::before { content:''; position:absolute; left:-.54rem; height:1em; top:.35rem; border-left:1px solid var(--muted); }
  /* Keep the transport at the same coordinate through empty and overlapping captions. */
  .captions { block-size:3.3rem; flex:none; overflow-y:auto; align-content:center; align-content:safe center; }
  @container (max-width:40.625rem) { .captions { block-size:4.5rem; } }
  .origin-key { flex:none; white-space:nowrap; color:var(--text); border:1px solid var(--line); padding:.24rem .34rem; border-radius:4px; font:.68rem/1.2 var(--sans); }
  .origin-key.inactive { visibility:hidden; }
  @container (min-width:48rem) { :global(.rail) .viewport { aspect-ratio:1.5; border-top-right-radius:0; } }
  @container (min-width:46rem) {
    :global(.replay-page .visual:not(.expanded)) .stage {
      display:grid; grid-template-columns:auto minmax(0,1fr) auto;
      grid-template-areas:'viewport viewport viewport' 'status captions actions';
      align-items:center; background:var(--raised);
    }
    :global(.replay-page .visual:not(.expanded)) .viewport { grid-area:viewport; }
    :global(.replay-page .visual:not(.expanded)) .live-tools { display:contents; }
    :global(.replay-page .visual:not(.expanded)) .status-strip { grid-area:status; margin-inline-start:.55rem; }
    :global(.replay-page .visual:not(.expanded)) .stage-actions { grid-area:actions; margin-inline-end:.55rem; }
    :global(.replay-page .visual:not(.expanded)) .captions { grid-area:captions; border:0; block-size:2.65rem; padding-block:.1rem; }
  }
  @container (min-width:46rem) and (max-width:68rem) {
    :global(.replay-page) .status-strip { flex-direction:column; gap:.12rem; padding:.2rem .3rem; }
    :global(.replay-page) .stage :global(.view-settings label) { display:grid; gap:0; font-size:.68rem; }
    :global(.replay-page) .stage :global(.view-settings input),
    :global(.replay-page) .stage :global(.view-settings select) { min-height:1.5rem; }
  }
  @container (max-width:40.625rem) {
    .context { display:none; }
    .camera { place-items:center; display:grid; padding:0; width:2.45rem; height:2.45rem; }
    .camera select { position:absolute; inset:0; width:100%; height:100%; opacity:0; }
    .fullscreen { width:2.45rem; height:2.45rem; }
    .status-strip:not(:has(.stamp)) { display:none; }
  }
  @media (max-width:650px) {
    .viewport,.compact .viewport { aspect-ratio:1.12; min-height:0; max-height:62dvh; }
    .overlay { position:static; }
    .overlay { transform:none; margin:0; }
  }
  @container (max-width:26rem) {
    .live-tools { gap:.2rem; padding:.25rem .18rem; }
    .stage-actions { gap:.16rem; }
    .status-strip { padding:.23rem .18rem; }
    .origin-key { padding:.22rem .15rem; font-size:.63rem; }
    .camera,.fullscreen { width:2rem; }
    .stage :global(.view-settings) { gap:.24rem; }
    .stage :global(.view-settings select) { font-size:.68rem; max-width:4.75rem; }
  }
  @media (pointer:coarse) { .stage-tools.idle:not(:focus-within) { opacity:1; pointer-events:auto; } }
  @media (forced-colors:active) {
    canvas:focus-visible,.camera:focus-within,.fullscreen:focus-visible { outline-color:Highlight; }
  }
  @media (prefers-reduced-motion:reduce) { .stage-tools { transition:none; } }
</style>
