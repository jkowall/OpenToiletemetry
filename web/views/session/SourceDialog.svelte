<script lang="ts">
  import { onMount } from 'svelte'
  import type { DerivedSession, MetricDef } from '../../../src/contracts/derived.ts'
  import { plainFormula } from '#source/ui-core/lib/format.ts'
  import type { MetricRow } from '#source/ui-core/lib/shape.ts'
  import DataTable from '../../design/DataTable.svelte'
  import { availableLabel, metricReadout } from '../../lib/readout.ts'
  import Value from '../../design/Value.svelte'
  import { sessionWideNote, sourceGroups } from './records.ts'

  let { session, row, defs, close }: { session: DerivedSession; row: MetricRow; defs: Map<string, MetricDef>; close: () => void } = $props()
  let dialog: HTMLDialogElement
  const sources = $derived(sourceGroups(session, row.def, row.mv, defs))
  const wide = $derived(sources.length ? sessionWideNote(session) : null)

  onMount(() => {
    dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  })
</script>

<dialog bind:this={dialog} onclose={close} aria-labelledby="source-title">
  <header><h2 id="source-title">{availableLabel(row.def?.label ?? row.id, !metricReadout(row.mv, row.def, row.kind).unavailable)}</h2><button type="button" onclick={() => dialog.close()}>Close</button></header>
  <p class="metric-id">{row.id}{row.voidIndex === null ? '' : ` · void ${row.voidIndex + 1}`}</p>
  <Value def={row.def} value={row.mv} kind={row.kind} showSource />
  {#if row.def}
    <p>{row.def.description}</p>
    <dl>
      <dt>Formula</dt><dd><code>{plainFormula(row.def.formula) || 'Not specified'}</code></dd>
      <dt>Inputs</dt><dd>{row.def.inputs.join(', ') || 'Not specified'}</dd>
      <dt>Guard</dt><dd>{plainFormula(row.def.guard) || 'Not specified'}</dd>
      {#if row.def.citation?.text}<dt>Citation</dt><dd>{row.def.citation.text}</dd>{/if}
    </dl>
  {:else}
    <p>No registry definition was supplied for this metric.</p>
  {/if}
  <h3>Raw rows</h3>
  {#if wide}<p class="note" data-testid="session-wide">{wide}</p>{/if}
  {#each sources as group}
    <DataTable caption={group.series} headers={['Timestamp', 'Value as delivered']} rows={group.rows} />
  {:else}
    <p class="note">No raw series rows match this metric's inputs in this session.</p>
  {/each}
</dialog>

<style>
  dialog { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(32rem,100%); max-width: 100%; height: 100%; max-height: 100dvh; box-sizing: border-box; overflow-y: auto; color: var(--text); background: var(--surface); border: 0; border-inline-start: 1px solid var(--line); padding: clamp(1rem,2.5vw,2rem); overflow-wrap: anywhere; }
  dialog::backdrop { background: rgb(0 0 0 / .55); }
  header { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; }
  h2 { margin: 0; }
  .metric-id, code { font-family: var(--mono); font-size: .8rem; }
  .metric-id,dt,.note { color: var(--muted); }
  dl { display: grid; grid-template-columns: 4.5rem 1fr; gap: .8rem; padding-block: 1rem; border-block: 1px solid var(--line); }
  dd { margin: 0; }
</style>
