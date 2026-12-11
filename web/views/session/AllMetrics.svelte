<script lang="ts">
  import type { DerivedSession, MetricDef, MetricKind } from '../../../src/contracts/derived.ts'
  import { groupSessionMetrics } from '#source/ui-core/lib/shape.ts'
  import type { MetricRow } from '#source/ui-core/lib/shape.ts'
  import { availableLabel, metricReadout } from '../../lib/readout.ts'
  import Value from '../../design/Value.svelte'
  import SourceDialog from './SourceDialog.svelte'

  let { session, defs }: { session: DerivedSession; defs: Map<string, MetricDef> } = $props()
  const groups = $derived(groupSessionMetrics(session, defs))
  const kinds: MetricKind[] = ['measured', 'derived', 'modeled']
  let selected = $state<MetricRow | null>(null)
</script>

<section class="metrics card" aria-labelledby="metric-values">
  <h2 id="metric-values">All metric values</h2>
  <details class="all-metrics">
    <summary>Inspect values and provenance</summary>
    <div class="scroll">
      <table>
        <caption>Session and individual void metrics</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col">Value and provenance</th><th scope="col">Source</th></tr></thead>
        <tbody>
          {#each kinds as kind}
            {#each groups[kind] as row}
              {@const label = availableLabel(row.def?.label ?? row.id, !metricReadout(row.mv, row.def, row.kind).unavailable)}
              <tr>
                <th scope="row">{label}
                  {#if row.voidIndex !== null}<span class="scope">Void {row.voidIndex + 1}</span>{/if}
                  <span class="id">{row.id}</span>
                </th>
                <td><Value value={row.mv} def={row.def} kind={row.kind} /></td>
                <td><button type="button" aria-label={`Show provenance for ${label}`} onclick={() => selected = row}>Provenance</button></td>
              </tr>
            {/each}
          {/each}
        </tbody>
      </table>
      {#if kinds.every(kind => groups[kind].length === 0)}<p>No metric values supplied for this session.</p>{/if}
    </div>
  </details>
</section>

{#if selected}<SourceDialog {session} {defs} row={selected} close={() => selected = null} />{/if}

<style>
  .metrics { min-width: 0; }
  h2 { margin: 0 0 .6rem; }
  summary { cursor: pointer; padding: .85rem .2rem; color: var(--accent); font-weight: 600; }
  details { border-block: 1px solid var(--line); }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: .85rem; }
  th,td { padding: .7rem .65rem; text-align: left; border-top: 1px solid var(--line); overflow-wrap: anywhere; vertical-align: top; }
  th:first-child { padding-inline-start: .2rem; }
  caption { text-align: left; color: var(--muted); padding: .7rem .2rem; font-size: .8rem; }
  th[scope='row'] { font-weight: 500; }
  .id,.scope { display: block; color: var(--muted); font: .73rem/1.5 var(--mono); }
  button { font-size: .76rem; }
  @media(max-width: 599px) { th,td { padding: .55rem .25rem; } }
</style>
