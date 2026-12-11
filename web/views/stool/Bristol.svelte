<script lang="ts">
  import ChartFrame from '../../design/ChartFrame.svelte'
  import Segmented from '../../design/Segmented.svelte'
  import type { Ledger } from './ledger.ts'
  import { bristolPlot, bristolWindow } from './plots.ts'

  let { ledger }: { ledger: Ledger } = $props()
  let mode = $state('distribution')
  let windowIndex = $state(0)
  const window = $derived(bristolWindow(ledger, windowIndex))
  const distribution = $derived(mode === 'distribution')
</script>

<div class="controls">
  <Segmented label="Bristol view" options={[{value:'distribution',label:'Distribution'},{value:'calendar',label:'Calendar'}]} bind:value={mode} />
  <label>Recording window<select bind:value={windowIndex}>
    {#each window.labels as label, i}<option value={i}>{label}</option>{/each}
  </select></label>
</div>
<div class="bristol-plot"><ChartFrame title={distribution ? 'Bristol distribution' : 'Bristol calendar'} kind={distribution ? 'derived' : undefined}
  summary={distribution ? 'Read down a week to see its recorded session count in each Bristol category. A cross marks a week without classified observations.' :
    'Each cell shows the last classified stool on that local day. A cross marks a day without a classified observation.'}
  build={frame => bristolPlot(frame, window, distribution)} rows={distribution ? window.countsTable : window.calendarTable} headers={distribution ? ['Window start', 'Window end', 'Bristol type', 'Recorded sessions (derived)'] : ['Local day', 'Last classified type and provenance', 'Recorded stool sessions (derived)']} /></div>
<style>
  .bristol-plot :global(.plot) { min-height: 236px; }
  .controls { display: flex; justify-content: space-between; align-items: end; gap: .65rem; flex-wrap: wrap; margin-bottom: .8rem; }
  label { color: var(--muted); font-size: .8rem; display: grid; gap: .25rem; min-width: 0; } select { color: var(--text); max-width: 100%; }
</style>
