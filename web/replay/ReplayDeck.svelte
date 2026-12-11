<script lang="ts">
  import { cutawayRange, presetCutaway } from './cutaway.ts'
  import { type Snippet, untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { FlushScript } from '../../src/contracts/script.ts'
  import { TICKS_PER_SECOND, tickForTime, totalTicks } from '../../src/contracts/emission.ts'
  import { scriptFlushS } from '../../src/audio/index.ts'
  import type { CameraPreset, StageQuality } from '../../src/contracts/stage3d.ts'
  import { inputsAreMadeUp, realClockMeasured } from '../../src/skins/shared/scene-info.ts'
  import { describeReadouts, emptyReason, fmtClock, isReplayable, realTimeAt, type ReplayItem } from '#source/ui-core/replay/describe.ts'
  import { solverOptions, type SolverKind } from '#source/ui-core/replay/solvers.ts'
  import Badge from '../design/Badge.svelte'
  import { stagePieceReadouts } from '../stage/piece-readouts.ts'
  import { replayHud } from '../lib/hud.ts'
  import { activeCaptions, emittingAt, GAP_CAPTION_TEXT } from '../lib/narrative.ts'
  import { currentEvent, spokenTitle, heldClock, hudWindows } from './readouts.ts'
  import type { QualitySetting, ReplayRuntime } from './runtime.ts'
  import ReplayStage from './ReplayStage.svelte'
  import Events from './Events.svelte'
  import ExportMenu from './ExportMenu.svelte'
  import Facts from './Facts.svelte'
  import Trace from './Trace.svelte'

  let { script, items, canvas = $bindable(), runtime, renderer, camera = $bindable(), actualQuality,
    playing, time, pending, ready, status, notice, canExperiment, kind, solver = $bindable(),
    compact = false, preview = false, headingLevel, presentation, extraSettings, inputs }: {
    script: FlushScript; items: ReplayItem[]; canvas?: HTMLCanvasElement; runtime?: ReplayRuntime | null
    renderer?: '2d' | '3d'; camera: CameraPreset | 'custom'; actualQuality: StageQuality
    playing: boolean; time: number; pending: number | null; ready: boolean; status: string; notice?: string
    canExperiment: boolean; kind: SolverKind; solver: SolverKind; compact?: boolean; preview?: boolean
    headingLevel?: 2 | 3; presentation?: string; extraSettings?: Snippet; inputs?: Snippet
  } = $props()
  let activated = $state(false)
  const poster = $derived(preview && !activated)
  function explore() {
    activated = true
    canvas?.focus({ preventScroll: true })
  }

  const uid = $props.id()
  const phone = new MediaQuery('(max-width: 650px)')
  const madeUp = $derived(inputsAreMadeUp(script))
  const replayable = $derived(isReplayable(script))
  const level = $derived(headingLevel ?? (compact ? 3 : 2))
  const flushSpan = $derived(scriptFlushS(script))
  const pieceReadouts = $derived(renderer === '3d' ? stagePieceReadouts(script) : undefined)
  const displayScript = $derived(pieceReadouts?.script ?? script)
  const displayItems = $derived(pieceReadouts?.eventItems(items) ?? items)
  const active = $derived(currentEvent(displayItems, time, flushSpan))
  const captions = $derived(activeCaptions(script, time))
  const flowPause = $derived(captions.find(c => c.text === GAP_CAPTION_TEXT))
  const activeTitle = $derived(flowPause && active?.kind === 'urine'
    ? spokenTitle(active) + '. ' + flowPause.text + ' (modeled)' : active ? spokenTitle(active) : 'Between events')
  const finished = $derived(tickForTime(time, script.durationS) >= totalTicks(script.durationS))
  const summary = $derived(finished ? 'Replay ended.' : 'Now: ' + activeTitle +
    (active ? '. Event starts at ' + fmtClock(active.t0,true) + ' on the modeled replay clock.' : '.'))
  let announcement = $state('')
  let wasPlaying = false, wasFinished = false, previousTitle = ''
  $effect(() => {
    if (!ready) { wasPlaying = wasFinished = false; previousTitle = ''; return }
    if (finished && !wasFinished) announcement = 'Replay ended'
    else if (playing !== wasPlaying) announcement = playing ? 'Playing. ' + activeTitle : 'Paused at ' + fmtClock(untrack(() => time),true) + ' modeled time'
    else if (playing && activeTitle !== previousTitle) announcement = activeTitle
    wasPlaying = playing
    wasFinished = finished
    previousTitle = activeTitle
  })
  const throughout = $derived(describeReadouts(displayScript))
  const factsAt = $derived(hudWindows(replayHud(displayScript)))
  const hudFacts = $derived(factsAt(time))
  const now = $derived(pending ?? time)
  const clockKnown = $derived(realClockMeasured(script))
  const realLabel = $derived(clockKnown ? fmtClock(realTimeAt(script,time)) : 'not measured')
  const held = $derived(heldClock(script,time))
  let cut = $state(1), quality = $state<QualitySetting>('auto'), sound = $state(false)
  let hud = $state(true), speed = $state(1)
  let visual = $state<HTMLDivElement>()
  let fullscreen = $state(false)
  let idle = $state(false)
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  function reveal() {
    clearTimeout(hideTimer)
    idle = false
    if (playing) hideTimer = setTimeout(() => { idle = true }, 2400)
  }
  $effect(() => {
    // Entering or leaving fullscreen starts a fresh interaction interval.
    void fullscreen
    reveal()
    return () => clearTimeout(hideTimer)
  })
  let fixedScreen = $state(false)
  const popoverOpen = (el: HTMLElement) => typeof el.showPopover === 'function' && el.matches(':popover-open')
  $effect(() => {
    const host = visual
    if (!host) return
    const sync = () => {
      const expanded = popoverOpen(host)
      fullscreen = document.fullscreenElement === host || expanded || fixedScreen
      if (!expanded) host.removeAttribute('popover')
    }
    // Native fullscreen handles focus itself. In the embedded fallback the
    // visible controls are the only available tab stops until the viewer exits.
    const confine = (event: KeyboardEvent) => {
      if (!fixedScreen && !popoverOpen(host)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        void toggleFullscreen()
      } else if (event.key === 'Tab') {
        const visible = Array.from(host.querySelectorAll<HTMLElement>('button,select,input,summary,[tabindex="0"]'))
          .filter(el => !el.matches(':disabled') && el.getClientRects().length)
        const first = visible[0], last = visible.at(-1)
        if (first && last && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault()
          const destination = event.shiftKey ? last : first
          destination.focus()
        }
      }
    }
    document.addEventListener('fullscreenchange', sync)
    document.addEventListener('keydown', confine)
    host.addEventListener('toggle', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      document.removeEventListener('keydown', confine)
      host.removeEventListener('toggle', sync)
    }
  })
  async function toggleFullscreen() {
    const host = visual
    if (!host) return
    if (fixedScreen) { fixedScreen = fullscreen = false; return }
    if (document.fullscreenElement === host) { await document.exitFullscreen(); return }
    if (popoverOpen(host)) { host.hidePopover(); host.removeAttribute('popover'); return }
    if (document.fullscreenEnabled) {
      try { await host.requestFullscreen(); return } catch { /* Embedded browsers may deny native fullscreen. */ }
    }
    if (host.isConnected) {
      if (typeof host.showPopover === 'function') {
        host.setAttribute('popover','manual')
        host.showPopover()
      } else fixedScreen = fullscreen = true
      canvas?.focus({ preventScroll:true })
    }
  }
  function chooseCamera(preset: CameraPreset) {
    cut = presetCutaway(preset, camera === 'top' || preset === 'trap' ? 1 : cut)
    camera = preset
    runtime?.setCamera(preset)
    runtime?.setCutaway(cut)
  }
  $effect(() => {
    const node = canvas
    if (!node) return
    function resetCamera(event: Event) {
      camera = (event as CustomEvent<CameraPreset>).detail
      cut = presetCutaway(camera, cut)
      runtime?.setCutaway(cut)
    }
    node.addEventListener('camerapresetreset', resetCamera)
    return () => node.removeEventListener('camerapresetreset', resetCamera)
  })
  // Replacing the session solver opens a new player. Restore the settings displayed here.
  $effect(() => {
    const host = runtime
    if (host) untrack(() => {
      host.setRate(speed)
      if (quality !== 'auto') host.setQuality(quality)
      if (cut !== 1) host.setCutaway(cut)
      if (sound) host.setSound(sound)
    })
  })

  function seek(t: number) {
    if (ready) void runtime?.seek(Math.min(script.durationS, Math.max(t,0)))
  }
  let scrubPointer: number | null = null
  let resumeScrub = false
  let lastSeek: Promise<void> | undefined
  function beginScrub(e: PointerEvent) {
    if (scrubPointer !== null || !ready) return
    scrubPointer = e.pointerId
    resumeScrub = playing
    runtime?.pause()
    const slider = e.currentTarget as HTMLInputElement
    slider.setPointerCapture(e.pointerId)
  }
  async function endScrub(e: PointerEvent) {
    if (scrubPointer !== e.pointerId) return
    scrubPointer = null
    const shouldPlay = resumeScrub, host = runtime, pendingSeek = lastSeek
    resumeScrub = false
    await pendingSeek
    if (shouldPlay && scrubPointer === null && lastSeek === pendingSeek && host === runtime && ready) host?.play()
  }
  function seekEvent(t: number) {
    // The nearest tick may precede a fractional start and show the previous event.
    seek(Math.ceil(t * TICKS_PER_SECOND - 1e-9) / TICKS_PER_SECOND)
  }
  function transportKey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const target = e.target as HTMLElement
    if (e.key.toLowerCase() === 'f' && !e.repeat && visual?.contains(target) && !target.closest('select,textarea,[contenteditable="true"],input:not([type="range"])')) {
      void toggleFullscreen(); e.preventDefault(); return
    }
    if (!runtime || !ready) return
    if (target !== canvas && target.getAttribute('aria-label') !== 'Replay time') return
    const step = e.shiftKey ? 5 : 1
    switch (e.key) {
      case ' ': runtime.toggle(); break
      case 'Home': seek(0); break
      case 'End': seek(script.durationS); break
      case 'ArrowRight': case 'ArrowUp': seek(now + step); break
      case 'ArrowLeft': case 'ArrowDown': seek(now - step); break
      case 'PageUp': seek(now + 10); break
      case 'PageDown': seek(now - 10); break
      default: return
    }
    activated = true
    e.preventDefault()
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="deck" class:compact role="region" aria-label={poster ? 'Replay preview' : 'Session replay'} onkeydown={transportKey}>
  <div class="workbench" class:lab={!!inputs}>
    <div class="player" class:fixed-screen={fixedScreen}>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="visual" bind:this={visual} class:idle onpointermove={reveal} onpointerdown={reveal} onfocusin={reveal} onkeydown={reveal} class:expanded={fullscreen} class:rail={!fullscreen && hud && !compact && !inputs && replayable}>
        <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
        <p class="sr-only" id={uid + '-summary'}>{summary}</p>
        {#if replayable || inputs}
          <ReplayStage bind:canvas {renderer} {camera} setCamera={chooseCamera}
            {script} {captions} emitting={emittingAt(script, time)} {idle} {compact} {poster} {madeUp} {status} {fullscreen} {toggleFullscreen} summaryId={uid + '-summary'}>
            {#snippet viewSettings()}
              <div class="view-settings">
                <label>Cutaway <input type="range" aria-label="Cutaway" min={cutawayRange(camera)[0]} max={cutawayRange(camera)[1]} step=".01" value={cut} oninput={e => { cut = presetCutaway(camera, +e.currentTarget.value); runtime?.setCutaway(cut) }}/></label>
                <label>Quality <select aria-label="Quality" value={quality} onchange={e => { quality = e.currentTarget.value as QualitySetting; runtime?.setQuality(quality) }}>
                  <option value="auto">{phone.current ? 'Auto' : 'Auto (' + actualQuality + ')'}</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
                </select></label>
              </div>
            {/snippet}
          </ReplayStage>
        {:else}
          <div class="empty"><svelte:element this={'h' + level}>Nothing to replay</svelte:element><p>{emptyReason(script)}</p></div>
        {/if}
        {#if replayable || inputs}
          <div class="transport" role="group" aria-label="Playback">
            <button class="play" disabled={!ready} aria-label={playing ? 'Pause' : 'Play'} onclick={() => { activated = true; runtime?.toggle() }}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d={playing ? 'M3 2h4v12H3zM9 2h4v12H9z' : 'M4 2l9 6-9 6z'}/></svg>
              {playing ? 'Pause' : 'Play'}
            </button>
            {#if poster}
              <button class="explore" disabled={!ready} onclick={explore}>Explore replay</button>
            {:else}
              <button class="restart" aria-label="Restart" title="Restart" disabled={!ready} onclick={() => runtime?.restart()}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 11a8 8 0 1 1 1.5 6M4 4v7h7"/></svg>
              </button>
              <div class="read-clock" aria-label="Playback clocks">
                <span>Replay</span> <b>{fmtClock(time,true)} <span>/ {fmtClock(script.durationS,true)}</span> <Badge kind="modeled"/></b>
                <span>Session clock</span> <b>{realLabel}{#if clockKnown} <Badge kind="modeled"/>{#if held} <small>({held})</small>{/if}{/if}</b>
              </div>
              <select class="speed" aria-label="Playback speed" value={speed} onchange={e => { speed = +e.currentTarget.value; runtime?.setRate(speed) }}>
                {#each [0.5,1,1.5,2] as rate}<option value={rate}>{rate}×</option>{/each}
              </select>
              {#if !compact && runtime}
                {#if ready}
                  {#key script}{#key presentation}{#key runtime}<ExportMenu {runtime} {kind} {script} {hud} {sound} {time}/>{/key}{/key}{/key}
                {:else}<button disabled>Export</button>{/if}
              {/if}
            {/if}
            <input class="scrub" aria-label="Replay time" aria-valuetext={'Modeled replay ' + fmtClock(now,true) + ', mapped session time ' + realLabel}
              type="range" min="0" max={script.durationS} step="0.01" value={now} disabled={!ready} onpointerdown={beginScrub} onpointerup={endScrub} onlostpointercapture={endScrub} onpointercancel={endScrub}
              oninput={e => { activated = true; lastSeek = runtime?.seek(+e.currentTarget.value) }}/>
          </div>
        {/if}
        {#if hud && !poster}
          <section class="hud" aria-label="Replay HUD">
            <details open={!fullscreen && !compact && !phone.current}>
              <summary>Session readouts</summary>
              {#if hudFacts.length}<Facts facts={hudFacts} {madeUp}/>{:else}<p class="hint">No readouts at this replay time.</p>{/if}
            </details>
          </section>
        {/if}
        {#if fullscreen}<p class="full-disclaimer">{script.disclaimer}</p>{/if}
      </div>
      {#if pending !== null}<p class="notice" role="status">Computing frame at {fmtClock(pending,true)} <Badge kind="modeled"/></p>{/if}
      {#if notice}<p role="status" class="notice">{notice}</p>{/if}
      <p class="disclaimer"><Badge kind="modeled"/><span>{script.disclaimer}
        {#if !madeUp}Driven by the measured values of this session.{/if}</span></p>
      {#if replayable || inputs}
        <details class="settings"><summary>Replay controls</summary>
          <div class="tools" role="group" aria-label="Replay options">
            {@render extraSettings?.()}
            <label><input type="checkbox" checked={sound} disabled={!runtime} onchange={e => { sound = e.currentTarget.checked; runtime?.setSound(sound) }}/> Sound</label>
            <label><input type="checkbox" bind:checked={hud}/> HUD</label>
            {#if canExperiment}<label>Solver <select aria-label="Solver" bind:value={solver}>
              {#each solverOptions(true) as s}<option value={s.kind}>{s.label}</option>{/each}
            </select></label>{/if}
          </div>
          <p class="hint">Focus the stage. Space plays or pauses, arrows seek, Home and End jump, F toggles fullscreen.
            {#if renderer === '3d'}Drag or use WASD to orbit. Shift pans. Scroll, pinch, or use + and − to zoom. Two fingers pan. Double-click or press R to restore the camera preset.{/if}</p>
        </details>
      {/if}
    </div>
    {#if inputs}<aside aria-label="Made-up input controls">{@render inputs()}</aside>{/if}
  </div>

  {#if replayable && !poster}<Trace {items} {script} {time} seek={seekEvent} {compact} disabled={!ready}/>{/if}
  {#snippet eventList()}
    <Events id={uid + '-events'} items={displayItems} {throughout} {madeUp} {active} seek={seekEvent} headingLevel={level} disabled={!ready}/>
  {/snippet}
  {#if !poster}
  {#if compact}<details class="transcript"><summary>Event transcript</summary>{@render eventList()}</details>
  {:else}{@render eventList()}{/if}
  {/if}
</div>

<style>
  .deck { min-width:0; position:relative; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); }
  .player { min-width:0; container-type:inline-size; }
  .workbench.lab { display:grid; grid-template-columns:minmax(0,1fr) minmax(16.25rem,29%); gap:.65rem; }
  aside { min-width:0; }
  @media (min-width:931px) { aside { position:sticky; top:1rem; align-self:start; max-height:calc(100dvh - 2rem); overflow:auto; } }
  .visual { display:grid; grid-template-areas:'stage' 'transport' 'hud'; }
  .visual :global(.stage),.empty { grid-area:stage; }
  .transport { grid-area:transport; }
  .hud { grid-area:hud; }
  .transport { display:flex;align-items:center;flex-wrap:wrap;gap:.5rem;padding:.8rem 1rem .45rem; }
  .play,.restart { display:inline-flex;align-items:center;justify-content:center; gap:.4rem; min-height:2.15rem; border:1px solid var(--line);border-radius:4px; }
  .play { padding:.35rem .85rem; min-width:4.8rem; background:var(--accent); color:var(--bg);font-weight:750; }
  .restart { width:2.15rem; padding:0; color:var(--text);background:var(--raised); }
  .explore { padding:.32rem .7rem; border:1px solid var(--line); border-radius:4px; background:var(--raised); color:var(--text); white-space:nowrap; }
  .view-settings { display:flex; gap:.6rem; align-items:center; pointer-events:auto; }
  .view-settings label { display:flex; align-items:center; gap:.3rem; color:var(--text); font:550 .74rem/1.15 var(--sans); }
  .view-settings input { accent-color:var(--accent); width:clamp(3rem,6cqi,6rem); margin:0; min-height:2.15rem; }
  .view-settings select { max-width:7rem; min-height:2.15rem; border:1px solid var(--line); border-radius:4px; padding-inline:.25rem; background:var(--surface); color:var(--text); font:inherit; }
  @container (max-width:52rem) {
    .view-settings { gap:.45rem; }
    .view-settings label { display:grid; gap:.08rem; color:var(--muted); font-size:.68rem; }
    .view-settings input,.view-settings select { min-height:1.45rem; }
  }
  .speed {margin-left:auto;}
  .speed,.tools select { min-height:2.15rem;max-width:100%;border:1px solid var(--line);border-radius:4px;background:var(--raised);color:var(--text); padding:.2rem .35rem; font:.8rem var(--mono) }
  .read-clock { display:grid;grid-template-columns:auto auto;gap:.05rem .45rem;align-items:baseline;font:.74rem/1.35 var(--mono); font-variant-numeric:tabular-nums; }
  .read-clock b {font-weight:550;}
  .read-clock small {font-size:.67rem;color:var(--muted)}
  .read-clock span { color:var(--muted); }
  .scrub { flex-basis:100%; width:100%;margin:0;min-height:1.4rem;accent-color:var(--accent); }
  .disclaimer { display:flex;gap:.6rem;align-items:baseline; margin:0; padding:.8rem 1rem; color:var(--muted);font-size:.78rem;line-height:1.48; }
  .notice,.hint,.empty { margin:.5rem 1rem;color:var(--muted);font-size:.84rem }
  details.settings,.hud,details.transcript { border-top:1px solid var(--line); padding:0 1rem; }
  summary { width:fit-content; padding:.65rem 0; cursor:pointer; font-size:.84rem; font-weight:600; }
  .hud details[open] { padding-bottom:1rem; }
  .tools { display:flex;flex-wrap:wrap;align-items:center;gap:.6rem 1.2rem; }
  .tools label { display:flex;align-items:center;max-width:100%;min-width:0;gap:.4rem;font-size:.85rem; }
  .tools input { accent-color:var(--accent); max-width:100%; }
  .hint { margin:.5rem 0 .8rem; }
  .compact .disclaimer {padding:.65rem .9rem;}
  @container (min-width:46rem) {
    :global(.replay-page) .visual:not(.expanded) .transport { padding:.25rem .7rem; flex-wrap:nowrap; }
    /* Keep the track stationary when either clock gains a held-time annotation. */
    :global(.replay-page) .visual:not(.expanded) .read-clock { flex:0 0 19.5rem; }
    :global(.replay-page) .visual:not(.expanded) .scrub { flex:1 1 8rem; min-width:4rem; }
    :global(.replay-page) .visual:not(.expanded) .speed { margin-left:0; }
  }

  .read-clock b { display:flex; align-items:baseline; gap:.28rem; flex-wrap:wrap; }
  @container (min-width:48rem) {
    .visual.rail { grid-template-areas:'stage hud' 'transport transport'; grid-template-columns:minmax(0,1fr) clamp(13rem,25cqi,18rem); }
    .rail .hud { contain:size; min-height:0; overflow:auto; overscroll-behavior:contain; padding:0 .7rem .6rem; border:0; border-left:1px solid var(--line); }
    .rail .hud summary { position:sticky; top:0; width:100%; background:var(--surface); z-index:1; }
    .rail .hud :global(.facts) { grid-template-columns:minmax(0,1fr); border-inline:0; }
  }
  @media(max-width:930px) { .workbench.lab { grid-template-columns:1fr; } }
  @container (max-width:40.625rem) {
    .transport { padding:.6rem .65rem; gap:.35rem; }
    .read-clock { font-size:.72rem; order:2; flex-basis:100%; grid-template-columns:max-content auto; }
    .scrub { order:3; }
    .disclaimer { flex-wrap:wrap; }
    .tools label { flex-wrap:wrap; }
  }
  .player.fixed-screen { container-type:normal; }
  .fixed-screen .visual { position:fixed; z-index:1000; }
  .visual.expanded {
    background:var(--surface); color:var(--text); inset:0; margin:0; border:0; padding:0;
    width:100vw; height:100dvh; max-width:none; max-height:none; overflow:hidden;
    position:fixed; isolation:isolate;
    display:grid; grid-template-columns:minmax(0,1fr);
    grid-template-areas:'tools' 'space' 'captions' 'transport' 'disclaimer'; grid-template-rows:auto minmax(0,1fr) auto auto auto;
    --bar:color-mix(in srgb,var(--surface) 86%,transparent);
  }
  .visual.expanded :global(.stage) { display:contents; }
  .visual.expanded :global(.viewport) { grid-area:space; position:relative; width:100%; height:100%; min-width:0; aspect-ratio:auto; min-height:0; max-height:none; border-radius:0; }
  .visual.expanded :global(.live-tools) { grid-area:tools; }
  .visual.expanded :global(.captions) { grid-area:captions; background:var(--bar); }
  .visual.expanded .transport { background:var(--bar); }
  .visual.expanded .hud { position:absolute; top:3.4rem; right:.55rem; width:min(17rem,90%); max-height:37vh; overflow:auto; background:var(--bar); border-radius:4px; }
  .visual.expanded .hud:not(:has(details[open])) { width:auto; }
  .visual.expanded.idle:not(:has(:focus-visible:not(canvas))) .transport,
  .visual.expanded.idle:not(:has(:focus-visible:not(canvas))) :global(.captions),
  .visual.expanded.idle:not(:has(:focus-visible:not(canvas))) .hud:not(:has(details[open])) { opacity:0; pointer-events:none; }
  .full-disclaimer { grid-area:disclaimer; padding:.22rem .6rem; margin:0; font-size:.72rem; color:var(--text);
    background:var(--bar); white-space:normal; overflow-wrap:anywhere; }
  @media (min-width:781px) {
    .visual.expanded .transport { flex-wrap:nowrap; }
    .visual.expanded .scrub { flex:1 1 8rem; min-width:4rem; }
  }
  @media (orientation:portrait) {
    /* Fit the named camera to the clear rectangle. ResizeObserver also
       refits when the viewer opens the HUD or the legal text wraps. */
    .visual.expanded {
      grid-template-areas:'tools' 'hud' 'space' 'captions' 'transport' 'disclaimer';
      grid-template-rows:auto auto minmax(0,1fr) auto auto auto;
      padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    }
    .visual.expanded .hud { grid-area:hud; position:static; width:auto; max-height:22dvh; }
  }
</style>
