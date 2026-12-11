<script lang="ts">
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { sessionHref } from '#source/ui-core/lib/route.ts'
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { sessionStamp } from '../session/records.ts'
  import DataTable from '../../design/DataTable.svelte'
  import Panel from '../../design/Panel.svelte'
  import Value from '../../design/Value.svelte'
  import type { Ledger } from './ledger.ts'

  let { dataset, ledger }: { dataset: DerivedDataset; ledger: Ledger } = $props()
  let selection = $state('')
  const sessions = $derived(ledger.records.map(r => r.session).reverse())
  const session = $derived(sessions.find(s => s.id === selection) ?? sessions[0])
  const estimates = [
    { id: M.stoolMassBand, label: 'Mass band by volume class', unit: 'g' },
    { id: M.stoolLength, label: 'Length', unit: 'cm' },
    { id: M.stoolExtrusionSpeed, label: 'Extrusion speed', unit: 'cm/s' },
  ]
</script>

<div class="inventory">
  <section aria-label="Reported classes"><h2>Reported classes</h2>
    <DataTable caption="Recorded sessions per reported class" headers={['Measurement','Class or missing reason','Recorded sessions (derived)']} rows={ledger.classes} />
  </section>

  <Panel title="Single-session estimates">
    <p>Mass, length and extrusion speed use assumed constants. Select one session to inspect its estimates and ranges.</p>
    {#if session}
      <label>Stool session<select value={session.id} onchange={e => selection = e.currentTarget.value}>
        {#each sessions as s}<option value={s.id}>{sessionStamp(s,dataset.settings.timezone)}</option>{/each}
      </select></label>
      <dl>{#each estimates as item}
        {@const metric = session.metrics[item.id]}
        <div><dt>{item.label}</dt><dd><Value value={metric} kind="modeled" unit={item.unit} /></dd></div>
      {/each}</dl>
      <a href={sessionHref(session.id)}>Open session ↗</a>
    {/if}
  </Panel>
</div>
<style>
  .inventory { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); align-items: start; gap: var(--space); }
  .inventory > section { min-width: 0; }
  p,dt,label { color: var(--muted); font-size: .83rem; }
  label { display: grid; margin: 1rem 0; gap: .3rem; } select { width: fit-content; max-width: 100%; color: var(--text); }
  dl { margin: .5rem 0 .8rem; } dl div { border-top: 1px solid var(--line); padding: .7rem 0; }
  dd { margin: .2rem 0 0; } dd :global(.amount) { font-size: 1.2rem; } a { font-size: .83rem; }
  @media(max-width: 1000px) { .inventory { grid-template-columns: minmax(0,1fr); } }
</style>
