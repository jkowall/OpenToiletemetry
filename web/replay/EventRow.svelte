<script lang="ts">
  import { fmtClock, type ReplayItem } from '#source/ui-core/replay/describe.ts'
  import { distinctReadouts } from '../lib/hud.ts'
  import { captionParts } from '../lib/narrative.ts'
  import Badge from '../design/Badge.svelte'
  import { eventTitle } from './readouts.ts'
  import Caption from './Caption.svelte'
  import Facts from './Facts.svelte'

  let { item, captions, active, madeUp, seek, disabled }: {
    item: ReplayItem; captions: ReplayItem[]; active: boolean; madeUp: boolean; seek: (t: number) => void; disabled: boolean
  } = $props()
  let expanded = $state(false)
  const descriptions = { urine: 'Urination, modeled timing', stool: 'Passing stool, modeled timing',
    flush: 'Flushing the bowl, modeled timing', paper: 'Paper enters the bowl, modeled timing', caption: 'Reconstructed interval' }
  const title = $derived(eventTitle(item))
  const caption = $derived(item.kind === 'caption' && item.note ? captionParts(item.note) : null)
  function attachedCaption(row: ReplayItem) {
    const c = captionParts(row.note ?? '')
    return item.kind === 'urine' ? { ...c, text: c.text.replace(/^Urination (?=\d)/, '') } : c
  }
  const facts = $derived(distinctReadouts([...item.facts, ...captions.flatMap(c => c.facts)]))
</script>

<li class:active aria-current={active ? 'true' : undefined}>
  <details bind:open={expanded}>
    <!-- The native summary role varies by platform. Keep one named button with its native keyboard behavior. -->
    <!-- svelte-ignore a11y_no_redundant_roles -->
    <summary role="button" aria-expanded={expanded} onclick={() => { if (!disabled && !expanded) seek(item.t0) }}>
      <span class="start">{fmtClock(item.t0,true)} <Badge kind="modeled"/></span>
      <span class="name">
        {#if caption}<Caption caption={{text:title, kind:caption.kind}}/>{:else}{title}{/if}
        {#if !caption}<small>{descriptions[item.kind]}</small>{/if}
        {#each captions as attached}
          {#if attached.note}<Caption caption={attachedCaption(attached)}/>{/if}
        {/each}
        {#if active}<b class="now">Now</b>{/if}
      </span>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 5 3 3 3-3"/></svg>
    </summary>
    <div class="body">
      {#if caption}
        {#if caption.text !== title}<p><Caption {caption}/></p>{/if}
        <p>Replay placement {fmtClock(item.t0,true)} to {fmtClock(item.t1,true)} <Badge kind="modeled"/>. Timing follows the reconstructed timeline.</p>
      {:else if item.note}<p>{item.note}</p>{/if}
      {#if facts.length}<Facts {facts} {madeUp}/>{/if}
    </div>
  </details>
</li>

<style>
  li { border-top:1px solid var(--line); }
  summary { display:grid; width:100%; grid-template-columns:minmax(4rem,max-content) minmax(0,1fr) auto; gap:.8rem; align-items:center; min-height:2.85rem; padding:.4rem .3rem; list-style:none; cursor:pointer; }
  summary::-webkit-details-marker { display:none; }
  summary:hover { background:var(--raised); }
  summary svg { color:var(--muted); margin-right:.4rem; }
  details[open] summary svg { transform:rotate(180deg); }
  .start { display:flex; gap:.42rem; align-items:baseline; font:.75rem var(--mono); font-variant-numeric:tabular-nums; }
  .name { display:flex; flex-wrap:wrap; align-items:baseline; gap:.45rem; font-size:.88rem; }
  .name small { color:var(--muted); font-weight:400; }
  .active .name { font-weight:650; }
  .now { color:var(--accent); font:.68rem var(--mono); }
  .body { padding:0 .3rem .9rem; }
  p { margin:.2rem 0 .55rem; color:var(--muted); font-size:.8rem; }
  @container (max-width:34rem) { .start { display:grid; gap:.15rem; } }
</style>
