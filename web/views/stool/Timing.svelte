<script lang="ts">
  import { fmtDuration, fmtHour } from '#source/ui-core/lib/format.ts'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import type { Ledger } from './ledger.ts'
  import { hourPlot, paperPlot, phasePlot, timingSeries } from './plots.ts'

  let { ledger }: { ledger: Ledger } = $props()
  const series = $derived(timingSeries(ledger))
</script>

<div class="charts">
  <div class="pair">
    <ChartFrame title="Time of day" kind="derived" build={frame => hourPlot(frame, series.hours)} headers={['Local start hour', 'Recorded sessions (derived)']}
      rows={series.hourRows} summary={series.peak.count ? 'The busiest recorded hour begins at ' + fmtHour(series.peak.hour) + ' (derived).' : 'No session start times were available.'} />
    {#if series.papers.length}
      <ChartFrame title="Paper use by Bristol type" kind="derived" build={frame => paperPlot(frame, series.papers)}
        headers={['Recorded Bristol type', 'Reported paper uses', 'Recorded sessions (derived)']} rows={series.paperRows}
        summary="Circle area represents the number of sessions with both observations." />
    {:else}<EmptyState title="Paper use by Bristol type" detail="No session contains both a recorded Bristol type and a paper count." />{/if}
  </div>
  {#if series.captured.size}
    <div class="phase-plot" style:--plot-height={series.phaseHeight + 'px'}><div class="legend"><span>Time to first</span><span>Active evacuation</span><span>Wrap-up</span></div>
      <ChartFrame title="Session timing" build={frame => phasePlot(frame, series)}
        summary={'Most recent ' + series.captured.size + ' sessions with timing (derived). Select a phase to open the session. ' +
          (series.completeMedian === null ? 'No session has every phase recorded.' : 'Median sum of fully recorded phases: ' + fmtDuration(series.completeMedian) + ' (derived).')}
        headers={['Local start (derived)', 'Phase', 'Duration and provenance', 'Session']} rows={series.phaseRows} />
    </div>
  {:else}<EmptyState title="Session timing" detail="No stool session contains a recorded phase duration." />{/if}
</div>

<style>
  .pair :global(.plot) { min-height: 205px; }
  .phase-plot :global(.plot) { min-height: var(--plot-height); }
  .charts { display: grid; gap: 1.1rem; min-width: 0; }
  .pair { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 1rem; align-items: start; }
  .legend { display: flex; flex-wrap: wrap; align-items: center; gap: .3rem 1rem; margin-bottom: .5rem; color: var(--muted); font-size: .75rem; }
  .legend span::before { content: ''; display: inline-block; width: .8rem; height: .4rem; margin-right: .35rem; background: var(--muted); }
  .legend span:nth-child(2)::before { background: var(--accent); }.legend span:nth-child(3)::before { background: var(--derived); }
  @media(max-width: 1040px) { .pair { grid-template-columns: minmax(0,1fr); } }
</style>
