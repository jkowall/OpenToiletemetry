<script lang="ts">
  import type { ReplayFact, ReplayItem } from '#source/ui-core/replay/describe.ts'
  import { distinctReadouts } from '../lib/hud.ts'
  import EventRow from './EventRow.svelte'
  import { transcriptRows } from './readouts.ts'
  import Facts from './Facts.svelte'
  let { id, items, throughout, madeUp, seek, disabled, active, headingLevel = 2 }: {
    id: string; items: ReplayItem[]; throughout: ReplayFact[]; madeUp: boolean; seek: (t: number) => void
    disabled: boolean; active?: ReplayItem; headingLevel?: 2 | 3
  } = $props()
  const rows = $derived(transcriptRows(items))
</script>

<section class="events" {id} aria-labelledby={id + '-title'}>
  <svelte:element this={'h' + headingLevel} id={id + '-title'} class="heading">What you are seeing</svelte:element>
  <p>{#if madeUp}The inputs are made up. The replay uses them to calculate derived and modeled values.
    {:else}Device readings are measured, calculations are derived, and reconstructed events are modeled.{/if}
    Event placement follows the modeled replay clock. Select an event to jump to its start and inspect its inputs.</p>
  {#if throughout.length}
    <details><summary>Throughout the replay</summary><Facts facts={distinctReadouts(throughout)} {madeUp} /></details>
  {/if}
  <ol>
    {#each rows as { item, captions } (item.index)}
      <EventRow {item} {captions} active={active === item || (!!active && captions.includes(active))} {madeUp} {seek} {disabled}/>
    {/each}
  </ol>
</section>
<style>
  .events { padding:1.2rem clamp(.85rem,2vw,1.5rem); min-width:0; container-type:inline-size; }
  .heading { font-size:1.1rem; margin:0; }
  p { color:var(--muted); font-size:.83rem; margin:.5rem 0 .9rem; }
  summary { cursor:pointer; padding:.55rem 0; font-weight:550; }
  ol { margin:.3rem 0 0; padding:0; list-style:none; border-bottom:1px solid var(--line); }
  details[open] { padding-bottom:.55rem; }
</style>
