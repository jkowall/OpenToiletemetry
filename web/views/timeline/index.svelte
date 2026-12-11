<script lang="ts">
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { fmtDay, fmtHour } from '#source/ui-core/lib/format.ts'
  import { registryIndex } from '#source/ui-core/lib/shape.ts'
  import { sessionHref } from '#source/ui-core/lib/route.ts'
  import Badge from '../../design/Badge.svelte'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import DataTable from '../../design/DataTable.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import { sessionCell } from '../../lib/table.ts'
  import { coverageNote, dayTotal, hourWindow, kindLabels, traceDays, windowSpans } from './trace.ts'
  import { tracePlot } from './plot.ts'

  let { dataset }: { dataset: DerivedDataset } = $props()
  let filter = $state('all')
  let hour = $state(-1)
  const hours = Array.from({ length: 24 }, (_, i) => i)
  let size = $state(14)
  let page = $state(0)
  let selected = $state('')
  const days = $derived(traceDays(dataset))
  const perPage = $derived(size || Math.max(1, days.length))
  const pages = $derived(Array.from({ length: Math.ceil(days.length / perPage) }, (_, i) => days.slice(i * perPage, (i + 1) * perPage)))
  const visible = $derived(pages[page] ?? [])
  const matchingSpans = $derived(windowSpans(visible, filter, dataset.settings.timezone))
  const spans = $derived(hourWindow(matchingSpans, hour))
  const byDay = $derived.by(() => {
    const groups = new Map<string, typeof spans>()
    for (const span of spans) {
      const group = groups.get(span.day) ?? []
      group.push(span)
      groups.set(span.day, group)
    }
    return groups
  })
  const selectedDay = $derived(visible.find(d => d.day === selected) ?? visible[0])
  const daySessions = $derived(byDay.get(selectedDay?.day ?? '') ?? [])
  const counts = $derived([
    ['Recorded sessions', dataset.sessions.length],
    ['Local days', dataset.days.length],
    ['Observed gap days', dataset.days.filter(d => d.inGap).length],
    ['Late updates', dataset.sessions.filter(s => s.lateUpdate).length],
  ] as const)
  const chartRows = $derived(visible.flatMap(day => {
    const records = byDay.get(day.day)
    if (!records?.length) return [[day.day, '', day.coverage === 'Observed gap' ? coverageNote(day) : 'No matching records', '', day.coverage, '']]
    return records.map(s => [s.day, s.startText, kindLabels[s.kind], s.durationText + (s.durationKind ? ` (${s.durationKind})` : ''), day.coverage, s.late ? 'Record updated late' : '', sessionCell(s.id)])
  }))
  const defs = $derived(registryIndex(dataset.registry))
  const dailyRows = $derived(visible.map(d => [d.day, ...[M.daySessionCount, M.dayVoidCount, M.dayStoolCount].map(id =>
    dayTotal(d, id, defs.get(id))), coverageNote(d), d.epoch ? 'Records updated late' : '']))
</script>

<div class="timeline">
  <header><h1>Timeline</h1><p>Explore session traces by local start time, elapsed duration and recording coverage.</p></header>
  <dl class="counts">{#each counts as [label, n]}
    <div><dt>{label}</dt><dd>{n.toLocaleString('en-US')} <Badge kind="derived" /></dd></div>
  {/each}</dl>

  {#if days.length}
    <div class="console" style:--trace-height={(44 + Math.max(4, visible.length) * 25) + 'px'}>
      <div class="toolbar">
        <label>Session kind<select bind:value={filter}><option value="all">All kinds</option>
          {#each Object.entries(kindLabels) as [key, label]}<option value={key}>{label}</option>{/each}
        </select></label>
        <label>Clock window<select bind:value={hour}><option value={-1}>Full day</option>
          {#each hours as h}<option value={h}>{fmtHour(h)} to {h === 23 ? '24:00' : fmtHour(h + 1)}</option>{/each}
        </select></label>
        <label>Days per page<select bind:value={size} onchange={() => page = 0}>
          {#each [14, 30, 60, 90] as n}<option value={n}>{n}</option>{/each}<option value={0}>All days</option>
        </select></label>
        <div class="paging"><label>Local date window<select bind:value={page}>
          {#each pages as part, i}<option value={i}>{part.at(-1)?.day} to {part[0]?.day}</option>{/each}
        </select></label>
        <button type="button" aria-label="Older dates" disabled={page >= pages.length - 1} onclick={() => page++}>←</button>
        <button type="button" aria-label="Newer dates" disabled={page === 0} onclick={() => page--}>→</button></div>
      </div>
      <div class="key" aria-label="Trace legend">
        <span class="urine"><b>●</b> Urination</span><span class="stool"><b>■</b> Bowel movement</span>
        <span class="both"><b>◆</b> Combined</span><span><b>+</b> Other</span><span><b>◯</b> Late update</span>
        <span><i></i> Timing coverage not met</span>
      </div>
      <ChartFrame title="Session traces" kind="derived" build={ctx => tracePlot(visible, spans, hour, ctx)}
        summary="Each symbol marks a local start. Choose a clock hour to inspect shorter spans. Span lengths show elapsed time within the window. Select a span to open its session. A ring marks a late update. A dashed row marks an update epoch."
        headers={['Local day', 'Local start (derived)', 'Session kind', 'Elapsed', 'Coverage', 'Update', 'Session']}
        rows={chartRows} caption="Session traces in this window" />
    </div>

    <section class="index" aria-label="Session index">
      <div class="index-head"><div><h2>Session index</h2><p>Individual records for the selected local day.</p></div>
        <label>Inspect day<select value={selectedDay?.day} onchange={e => selected = e.currentTarget.value}>
          {#each visible as d}<option value={d.day}>{d.day}</option>{/each}
        </select></label>
      </div>
      {#if selectedDay}
        <div class="day-head"><strong>{fmtDay(selectedDay.day)}</strong><span>{selectedDay.coverage}</span>
          {#if selectedDay.epoch}<span>Records updated late</span>{/if}
        </div>
        {#if coverageNote(selectedDay) !== selectedDay.coverage}<p class="reason">{coverageNote(selectedDay)}</p>{/if}
      {/if}
      {#if daySessions.length}
        <ul>{#each daySessions as s}
          <li><a href={sessionHref(s.id)}><time>{s.startText}{#if s.hour !== null} <Badge kind="derived" />{/if}</time><strong>{kindLabels[s.kind]}</strong>
            <span class="elapsed">{s.durationText}{#if s.durationKind} <Badge kind={s.durationKind} />{/if}</span>
            <small>{s.late ? 'Record updated late' : ''}</small><b aria-hidden="true">↗</b></a></li>
        {/each}</ul>
      {:else}<p class="reason">{selectedDay?.summary?.inGap ? 'No sessions recorded during this observed gap.' : 'No sessions match this selection.'}</p>{/if}
      <details><summary>Day coverage and totals</summary>
        <DataTable caption="Day totals in this window (derived unless otherwise marked)" headers={['Day', 'Sessions', 'Voids', 'Stools', 'Coverage', 'Updates']} rows={dailyRows} />
      </details>
    </section>
  {:else}<EmptyState title="No session traces" detail="This dataset contains no sessions or local day summaries." />{/if}
</div>

<style>
  .timeline { display: grid; gap: clamp(1rem, 2vw, 2rem); min-width: 0; }
  header p,.index-head p,.reason { color: var(--muted); font-size: .9rem; margin-top: .45rem; }
  .counts { margin: 0; display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); border-block: 1px solid var(--line); }
  .counts div { padding: .9rem .8rem .9rem 0; }
  .counts dt,label { color: var(--muted); font-size: .78rem; }
  dd { margin: .2rem 0 0; display: flex; gap: .3rem .55rem; align-items: baseline; flex-wrap: wrap; font: clamp(1.35rem,2.6vw,2.6rem)/1.15 var(--mono); letter-spacing: -.05em; }
  .console :global(.plot) { min-height: var(--trace-height); }
  .console,.index { min-width: 0; }
  .toolbar,.key,.paging,.index-head,.day-head { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem 1rem; }
  label { display: grid; gap: .2rem; min-width: 0; }
  select,button { color: var(--text); max-width: 100%; font-size: .82rem; min-height: 2.15rem; }
  .paging { margin-left: auto; gap: .3rem; }
  .key { align-items: center; margin: 1rem 0 .65rem; color: var(--muted); gap: .3rem 1rem; font-size: .75rem; }
  .key span { display: inline-flex; align-items: center; gap: .34rem; }
  .key b { font-family: var(--mono); color: var(--text); min-width: .8em; }
  .urine b { color: var(--accent); }.stool b { color: var(--modeled); }.both b { color: var(--derived); }
  .key i { width: .85rem; height: .65rem; border: 1px solid var(--muted); background: repeating-linear-gradient(45deg,transparent 0 2px,var(--muted) 2px 3px); }
  .index-head { justify-content: space-between; margin-bottom: 1rem; }
  .day-head { align-items: center; border-block: 1px solid var(--line); padding: .65rem .3rem; gap: .4rem .8rem; }
  .day-head strong,time { font: .83rem var(--mono); }.day-head span,small { font-size: .75rem; color: var(--muted); }
  ul { padding: 0; margin: 0; list-style: none; } li { border-bottom: 1px solid var(--line-soft); }
  li a { display: grid; grid-template-columns: 7rem 1fr 1.3fr 1fr 1rem; align-items: center; gap: .5rem; text-decoration: none; color: var(--text); font-size: .83rem; padding: .7rem .3rem; }
  li a:hover { background: var(--surface); } li b { color: var(--accent); } li strong { font-weight: 500; }
  li time, .elapsed { display: flex; align-items: baseline; gap: .2rem .45rem; flex-wrap: wrap; }
  details { margin-top: .8rem; min-width: 0; font-size: .85rem; }
  @media(max-width: 740px) {
    .paging { margin-left: 0; }
    .counts { grid-template-columns: 1fr 1fr; }.counts div { padding-block: .65rem; }
    li a { grid-template-columns: 3.65rem 1fr 1fr .75rem; } small:empty { display: none; }
    li small:not(:empty) { grid-column: 2/4; grid-row: 2; } li b { grid-column: 4; grid-row: 1; }
  }
</style>
