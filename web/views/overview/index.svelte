<script lang="ts">
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { fmtPercent } from '#source/ui-core/lib/format.ts'
  import { droppedSessionsText, lifetimeNotes, registryIndex } from '#source/ui-core/lib/shape.ts'
  import { sessionHref } from '#source/ui-core/lib/route.ts'
  import Duration from '../session/Duration.svelte'
  import Badge from '../../design/Badge.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import Panel from '../../design/Panel.svelte'
  import Value from '../../design/Value.svelte'
  import Replay from '../../replay/Replay.svelte'
  import { latestReadouts, sessionStamp, sessionType } from '../session/records.ts'
  import Activity from './Activity.svelte'
  import { coverageCounts, NO_FLOW_WITH_STOOL, stoolFreeFlowCoverage } from '../../lib/coverage.ts'

  let { dataset }: { dataset: DerivedDataset; id?: string } = $props()

  const defs = $derived(registryIndex(dataset.registry))
  const latest = $derived(dataset.sessions.at(-1))
  const recent = $derived(dataset.sessions.slice(-8).reverse())
  const readouts = $derived(latest ? latestReadouts(latest) : [])
  const dropped = $derived(droppedSessionsText(dataset.coverage))
  const lifetime = [
    [M.lifetimeUrineVolume, 'Captured urine', 'L'],
    [M.lifetimeVoidCount, 'Recorded voids', '{void}'],
    [M.lifetimeStoolCount, 'Stool sessions', '{session}'],
    [M.lifetimeSeatedTime, 'Time on the toilet', 'h'],
    [M.lifetimeTpWads, 'Paper uses', '{wad}'],
    [M.lifetimeStoolLength, 'Estimated stool length', 'm'],
  ] as const
  const counts = $derived(coverageCounts(dataset.days))
  const stoolFree = $derived(stoolFreeFlowCoverage(dataset.sessions))
  // Release C4: coverageOk is a timing check, not field completeness; both are reported.
  const coverage = $derived<(readonly [string, string | null])[]>([
    ['Days with sessions', `${dataset.coverage.daysWithSessions} of ${dataset.coverage.daysTotal}`],
    ['Days meeting timing coverage', String(counts.met)],
    ['Of those, days with a volume for every void', `${counts.withVolumes} of ${counts.met}`],
    ['Days in observed gaps', String(dataset.days.filter(d => d.inGap).length)],
    // flowCoverage counts the pair only; avgFlowCoverage counts a usable average with or
    // without a peak (H3). A file written before avgFlowCoverage existed omits that row.
    ['Voids with average and peak flow', dataset.coverage.flowCoverage === null ? null : fmtPercent(dataset.coverage.flowCoverage)],
    ...(dataset.coverage.avgFlowCoverage === undefined ? [] : [
      ['Voids with average flow',
        dataset.coverage.avgFlowCoverage === null ? null : fmtPercent(dataset.coverage.avgFlowCoverage)] as const,
    ]),
    // H8: the device reports no flow when stool is present, so the share is also given
    // over voids from sessions without stool (only when there are voids with stool). Each
    // label names what it counts: the average and peak pair, and a usable average with or
    // without a peak (H3: about 18% of real flow voids have no peak).
    ...(stoolFree.withStool ? [
      ['Of voids in sessions without stool, with average and peak flow',
        stoolFree.share === null ? null : fmtPercent(stoolFree.share)] as const,
      ['Of voids in sessions without stool, with average flow',
        stoolFree.avgShare === null ? null : fmtPercent(stoolFree.avgShare)] as const,
    ] : []),
  ])
</script>

<div class="overview">
  <header class="page-top">
    <h1>Overview</h1>
    {#if dataset.coverage.firstDay && dataset.coverage.lastDay}
      <p class="range">Coverage period <Badge kind="derived" /><time>{dataset.coverage.firstDay} / {dataset.coverage.lastDay}</time></p>
    {/if}
  </header>
  {#if latest}
    <section aria-labelledby="latest-title" class="latest">
      <div class="latest-head">
        <div class="latest-title"><span class="target" aria-hidden="true"></span><h2 id="latest-title">Latest session</h2></div>
        <a href={sessionHref(latest.id)} class="open">Open session <span aria-hidden="true">↗</span></a>
      </div>
      <div class="hero">
        <div class="stage-wrap">
          <Replay {dataset} session={latest} compact preview />
        </div>
        <section class="inspector" aria-label="Latest session readouts">
          <h3>Latest session readouts</h3>
          <div class="readouts">
            <div class="session-meta"><h3>{sessionType(latest)}</h3><p><Badge kind="derived" /> <time datetime={latest.start}>{sessionStamp(latest, dataset.settings.timezone)}</time></p></div>
            {#if latest.voids.length > 1}<p class="sub">Showing the first void</p>{/if}
            {#each readouts as r (r.id)}
              <div class="readout">
                <div class="readout-label">{r.label}</div>
                <Value def={defs.get(r.id)} value={r.value} kind={r.kind} unit={r.unit} />
              </div>
            {:else}
              <p class="sub">This session has no recorded void or stool observations.</p>
            {/each}
          </div>
        </section>
      </div>
    </section>
  {:else}
    <EmptyState title="No sessions recorded" detail="The dataset loaded. It contains no session records to replay." />
  {/if}

  <section class="lifetime" aria-labelledby="lifetime-title">
    <h2 id="lifetime-title">Lifetime</h2>
    <dl class="ledger">
      {#each lifetime as [id, label, unit] (id)}
        {@const value = dataset.lifetime[id]}
        <div>
          <dt>{label}</dt>
          <dd><Value def={defs.get(id)} {value} {unit} kind={id === M.lifetimeStoolLength ? 'modeled' : 'derived'} /></dd>
          {#if id === M.lifetimeStoolLength}<dd class="source">Bristol 1 to 5 only, with reported size classes. Loose stool (Bristol 6 to 7), sessions without a Bristol type and sessions without size classes are not modeled. Bristol 1 pieces count end to end.</dd>{/if}
          {#each lifetimeNotes(id, undefined) as note}
            <dd class="source">{note}</dd>
          {/each}
          {#if value?.src}<dd class="source" data-testid="lifetime-src">{value.src}</dd>{/if}
        </div>
      {/each}
    </dl>
  </section>

  <div class="window">
    {#if dataset.days.length}
      <Activity {dataset} def={defs.get(M.daySessionCount)} />
    {:else}
      <EmptyState title="Last 14 days" detail="No daily summaries are present in this dataset." />
    {/if}
    <Panel title="Coverage">
      <dl class="facts">
        {#each coverage as [label, text]}
          <div><dt>{label}</dt><dd>{#if text !== null}<span>{text}</span> <Badge kind="derived" />{:else}<span>No voids with coverage data.</span>{/if}</dd></div>
        {/each}
      </dl>
      {#if stoolFree.withStool}<p class="dropped" data-testid="flow-with-stool-note">{NO_FLOW_WITH_STOOL}</p>{/if}
      {#if dropped}<p class="dropped" data-testid="sessions-dropped"><Badge kind="derived" /> {dropped}</p>{/if}
    </Panel>
  </div>

  <section aria-labelledby="recent-title" class="recent">
    <div class="recent-head"><h2 id="recent-title">Recent sessions</h2>
      {#if recent.length}<p>Local start time <Badge kind="derived" /></p>{/if}
    </div>
    {#if recent.length}
      <ul>
        {#each recent as s (s.id)}
          <li><a href={sessionHref(s.id)}>
            <time datetime={s.start}>{sessionStamp(s, dataset.settings.timezone)}</time>
            <span class="category">{sessionType(s)}</span>
            <span class="duration"><Duration session={s} def={defs.get(M.sessionDuration)} /></span>
            <span class="arrow" aria-hidden="true">↗</span>
          </a></li>
        {/each}
      </ul>
    {:else}
      <p class="sub">No sessions are present in this dataset.</p>
    {/if}
  </section>
</div>

<style>
  .overview { display: grid; min-width: 0; gap: clamp(1.25rem, 2.7vw, 2.75rem); }
  .page-top,.latest-head,.latest-title { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
  .latest-title { justify-content: start; gap: .65rem; }
  h1,h2,h3,dl,dt,dd,p { margin: 0; }
  .range { color: var(--muted); text-align: end; font-size: .75rem; }
  .range time { display: block; font: .76rem/1.6 var(--mono); color: var(--text); }
  .latest { border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface); min-width: 0; overflow: clip; }
  .latest-head { min-height: 3.3rem; padding: .7rem clamp(.85rem,2vw,1.4rem); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
  .latest-head h2 { font-size: 1rem; letter-spacing: -.02em; }
  .target { width: 11px; height: 11px; border-radius: 50%; border: 1px solid var(--accent); display: grid; place-items: center; }
  .target::after { content: ''; width: 3px; height: 3px; background: var(--accent); border-radius: 50%; }
  .open { display: inline-flex; gap: .5rem; align-items: center; text-decoration: none; font-size: .84rem; font-weight: 600; }
  .hero { display: grid; grid-template-columns: minmax(0,1fr) minmax(12.5rem,23%); }
  .stage-wrap,.inspector { min-width: 0; }
  .stage-wrap :global(.viewport) { width: 100%; }
  .stage-wrap :global(.deck),.stage-wrap :global(.stage) { border: 0; border-radius: 0; }
  .inspector { border-inline-start: 1px solid var(--line); padding: clamp(.8rem,1.8vw,1.7rem); }
  .inspector > h3 { font-size:.9rem; font-weight:600; }
  .readouts { padding-block: .5rem; }
  .session-meta { padding-bottom: .85rem; }
  .session-meta h3 { font-size: 1.16rem; }
  .session-meta p,.sub { color: var(--muted); font-size: .8rem; }
  .session-meta p { font: .75rem/1.65 var(--mono); margin-top: .15rem; }
  .readout { border-top: 1px solid var(--line); padding: .77rem 0; }
  .readout:last-child { padding-bottom: 0; }
  .readout-label,.ledger dt { font-size: .8rem; color: var(--muted); margin-bottom: .3rem; }
  .ledger { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); border-top: 2px solid var(--line); margin-top: .9rem; }
  .ledger > div { border-bottom: 1px solid var(--line); padding: 1.1rem 1.25rem 1.15rem 0; min-width: 0; }
  .readout :global(.amount) { font-size: clamp(1.3rem,1.9vw,2.1rem); line-height: 1.15; }
  .ledger :global(.amount) { font-size: clamp(1.45rem,2.2vw,2.5rem); line-height: 1.2; }
  .readout :global(.value small),.ledger :global(.value small) { flex-basis: 100%; }
  .source { font-size: .75rem; color: var(--muted); line-height: 1.4; margin-top: .3rem; overflow-wrap: anywhere; }
  .window { display: grid; grid-template-columns: minmax(0,1.35fr) minmax(0,1fr); gap: 1rem; align-items: start; }
  .facts > div { display: flex; justify-content: space-between; align-items: baseline; gap: .75rem; padding: .6rem 0; border-bottom: 1px solid var(--line); }
  .facts > div:last-child { border-bottom: 0; }
  .facts dt { font-size: .82rem; color: var(--muted); }
  .facts dd { display: flex; align-items: center; justify-content: end; gap: .5rem; font: .85rem var(--mono); flex-wrap: wrap; text-align: end; }
  .dropped { margin-top: 1rem; color: var(--muted); font-size: .85rem; }
  .recent-head { display: flex; gap: .5rem 1rem; justify-content: space-between; align-items: baseline; flex-wrap: wrap; }
  .recent-head p { color: var(--muted); font-size: .77rem; }
  .recent ul { padding: 0; list-style: none; border-top: 1px solid var(--line); }
  .recent li { border-bottom: 1px solid var(--line); }
  .recent a { display: grid; grid-template-columns: minmax(10rem,1fr) minmax(8rem,1fr) minmax(10rem,1fr) 1.5rem; gap: 1rem; align-items: center; padding: .85rem .4rem; text-decoration: none; color: var(--text); }
  .recent a:hover { background: var(--surface); }
  time,.duration { font: .83rem var(--mono); }
  .category,.duration { font-size: .83rem; }
  .duration { display: flex; align-items: center; gap: .6rem; flex-wrap: wrap; }
  .arrow { color: var(--accent); justify-self: end; }
  @media (min-width: 781px) {
    .overview { row-gap: .8rem; }
    .page-top h1 { font-size: clamp(1.55rem, 2.1vw, 2rem); }
    .range { display: flex; align-items: baseline; flex-wrap: wrap; gap: .55rem; }
    .latest-head { min-height: 2.35rem; padding-block: .3rem; }
    .hero { grid-template-columns: minmax(0, 1fr) clamp(12.5rem, 18%, 16rem); }
    .stage-wrap :global(.visual:not(.expanded) .viewport) {
      height: min(76cqi, calc(100dvh - 17.5rem));
      min-height: min(26.25rem, 52dvh);
      max-height: none;
    }
  }
  @media(max-width: 1050px) {
    .hero { grid-template-columns: minmax(0,1fr); }
    .inspector { border-inline-start: 0; border-top: 1px solid var(--line); padding: .25rem 1rem; }
    .readouts { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,10rem),1fr)); gap: .75rem; }
    .readout,.session-meta { padding: 0; border: 0; }
  }
  @media(max-width: 1090px) {
    .window { grid-template-columns: minmax(0,1fr); }
  }
  @media(max-width: 650px) {
    .page-top { flex-wrap: wrap; gap: .35rem; align-items: baseline; }
    .range { display: flex; flex-wrap: wrap; align-items: baseline; gap: .25rem .55rem; text-align: start; }
    .ledger { grid-template-columns: repeat(2,minmax(0,1fr)); }
    .ledger > div { padding-right: .6rem; }
    .recent a { grid-template-columns: minmax(0,1fr) minmax(0,1fr) 1rem; gap: .2rem .6rem; }
    .recent time { grid-column: 1 / 3; }
    .duration { grid-column: 2; }
    .arrow { grid-column: 3; grid-row: 1 / 3; }
  }
</style>
