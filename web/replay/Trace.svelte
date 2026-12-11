<script lang="ts">
  import type { FlushScript } from '../../src/contracts/script.ts'
  import type { ReplayItem } from '#source/ui-core/replay/describe.ts'
  import { fmtClock } from '#source/ui-core/replay/describe.ts'
  import { spokenTitle, traceRows, traceTargets } from './readouts.ts'
  let { items, script, time, seek, compact, disabled }: {
    items: ReplayItem[]; script: FlushScript; time: number; seek: (t: number) => void; compact: boolean; disabled: boolean
  } = $props()
  const uid = $props.id()
  let laneWidth = $state(24)
  const rows = $derived(traceRows(items, script).map(row => ({ ...row, targets: traceTargets(row.segments, laneWidth) })))
  const ordered = $derived(rows.flatMap(row => row.targets.map(target => target.items[0]!)).sort((a, b) => a.t0 - b.t0 || a.index - b.index))
  let selected = $state<number | null>(null)
  const tabStop = $derived(ordered.some(item => item.index === selected) ? selected : ordered[0]?.index)
  let toolbar: HTMLDivElement
  let chooser = $state<HTMLDialogElement>()
  let choices = $state.raw<ReplayItem[]>([])
  const jumpLabel = (item: ReplayItem) => spokenTitle(item) + ' at ' + fmtClock(item.t0, true)

  function navigate(e: KeyboardEvent, index: number) {
    if (disabled || e.ctrlKey || e.metaKey || e.altKey) return
    const at = ordered.findIndex(item => item.index === index)
    let next: number
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': next = (at + 1) % ordered.length; break
      case 'ArrowLeft': case 'ArrowUp': next = (at + ordered.length - 1) % ordered.length; break
      case 'Home': next = 0; break
      case 'End': next = ordered.length - 1; break
      default: return
    }
    e.preventDefault()
    selected = ordered[next]!.index
    toolbar.querySelector<HTMLButtonElement>(`button[data-event="${selected}"]`)?.focus()
  }
</script>

<section class="trace" class:compact aria-hidden={compact || undefined} aria-label="Session trace">
  {#if !compact}<div class="trace-head"><strong>Session trace</strong><span id={uid + '-clock'}>Modeled replay time</span></div>{/if}
  <div class="lanes" bind:this={toolbar} role={compact ? undefined : 'toolbar'} aria-label={compact ? undefined : 'Jump to replay event'}>
    {#each rows as row (row.kind)}
      <div class="row" class:micro={compact}>
        {#if !compact}<span>{row.label}</span>{/if}
        <div class="track" bind:clientWidth={laneWidth}>
          {#each row.segments as segment (segment.item.index)}
            <i aria-hidden="true" class={'segment ' + row.kind}
              class:point={segment.width === 0} style:left={segment.left + '%'} style:width={segment.width + '%'}></i>
          {/each}
          {#if !compact}
            {#each row.targets as target (target.items[0]!.index)}
              {@const item = target.items[0]!}
              {@const cluster = target.items.length > 1}
              <button class="target" data-event={item.index} tabindex={item.index === tabStop ? 0 : -1} {disabled}
                aria-label={(cluster ? 'Choose nearby ' + row.label.toLowerCase() + ' events starting' : 'Jump to ' + spokenTitle(item)) + ' at ' + fmtClock(item.t0,true)}
                aria-describedby={uid + '-clock'}
                title={cluster ? 'Choose nearby events' : jumpLabel(item)}
                style:left={target.start + 'px'} style:width={target.end - target.start + 'px'}
                aria-haspopup={cluster ? 'dialog' : undefined}
                onfocus={() => { selected = item.index }} onkeydown={e => navigate(e, item.index)}
                onclick={() => {
                  if (cluster) { choices = target.items; chooser?.showModal() }
                  else seek(item.t0)
                }}
              ></button>
            {/each}
          {/if}
          <i class="cursor" aria-hidden="true" style:left={Math.min(100, 100*time / Math.max(script.durationS,0.01)) + '%'}></i>
        </div>
      </div>
    {/each}
  </div>
  {#if !compact}
    <dialog class="choices" bind:this={chooser} aria-labelledby={uid + '-choices'}>
      <header><strong id={uid + '-choices'}>Nearby replay events</strong><button onclick={() => chooser?.close()}>Close</button></header>
      {#each choices as item (item.index)}
        <button onclick={() => { seek(item.t0); chooser?.close() }}>
          {spokenTitle(item)} <small>{fmtClock(item.t0,true)} modeled</small>
        </button>
      {/each}
    </dialog>
  {/if}
</section>
<style>
  .trace { margin:0; padding:.9rem 1rem .6rem; border-top:1px solid var(--line); }
  .trace-head { display:flex; gap:1rem; align-items:baseline; justify-content:space-between; margin-bottom:.6rem; }
  .trace-head strong { font-size:.9rem; }
  .trace-head span,.row > span { font:.7rem var(--mono); color:var(--muted); }
  .row { display:grid; grid-template-columns:6.5rem minmax(0,1fr); align-items:center; min-height:26px; }
  .track { position:relative; height:.56rem; background:var(--raised); border-radius:2px; }
  .segment { position:absolute; height:100%; min-width:3px; background:var(--accent); border-radius:2px; pointer-events:none; }
  .urine { background:var(--derived); }
  .stool { background:var(--modeled); }
  .paper,.caption { background:var(--muted); }
  .point { transform:translateX(-50%); }
  .target { position:absolute; top:50%; transform:translateY(-50%); height:24px; min-height:24px; padding:0; background:transparent; border:0; border-radius:3px; cursor:pointer; }
  .target:hover { box-shadow:inset 0 0 0 1px var(--muted); }
  .target:focus-visible { outline-offset:-2px; }
  .cursor { display:block; position:absolute; pointer-events:none; top:-4px; bottom:-4px; width:2px; background:var(--text); }
  .compact { padding:.6rem 1rem 0; }
  .micro { display:block; min-height:4px; }
  .micro .track { height:3px; }
  .micro .cursor { top:0; bottom:0; }
  .choices { padding:.6rem; max-height:min(50vh,24rem); max-width:min(26rem,90vw); border:1px solid var(--line); border-radius:var(--radius); color:var(--text); background:var(--surface); box-shadow:0 10px 30px #0003; }
  .choices header { display:flex; align-items:center; justify-content:space-between; gap:1rem; padding:.25rem .5rem .5rem; font-size:.85rem; }
  .choices button { display:flex; justify-content:space-between; align-items:baseline; gap:1rem; width:100%; min-height:32px; padding:.4rem .5rem; text-align:left; color:var(--text); background:var(--raised); border:1px solid var(--line); cursor:pointer; }
  .choices small { font:.68rem var(--mono); color:var(--muted); }
  .choices header button { width:auto; }
  .choices::backdrop { background:#0a171b88; }
  @media (forced-colors:active) {
    .track { outline:1px solid GrayText; }
    .segment { border:1px solid CanvasText; background:CanvasText; forced-color-adjust:none; }
    .cursor { width:0; border-left:2px dashed Highlight; }
  }
</style>
