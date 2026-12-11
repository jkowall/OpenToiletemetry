<script lang="ts">
  import { onMount } from 'svelte'
  import { dayMetricChoices, defaultDayMetric, guardDemoContext, loadContext, type ContextLoad } from '#source/ui-core/lib/context.ts'
  import type { ViewProps } from '../../routes.ts'
  import EmptyState from '../../design/EmptyState.svelte'
  import ErrorState from '../../design/ErrorState.svelte'
  import Comparison from './Comparison.svelte'
  import Sources from './Sources.svelte'
  import { contextSeries, contextZone } from './series.ts'

  let { dataset, query }: ViewProps = $props()
  let loaded = $state.raw<ContextLoad | null>(null)
  let active: AbortController | undefined
  async function read() {
    active?.abort()
    const controller = new AbortController()
    active = controller
    loaded = null
    const result = await loadContext(undefined, (url, init) => fetch(url, {
      ...init, mode: 'same-origin', redirect: 'error', signal: controller.signal,
    }))
    if (!controller.signal.aborted) loaded = result
  }
  onMount(() => {
    void read()
    return () => active?.abort()
  })

  const guarded = $derived(loaded?.status === 'ok' ? guardDemoContext(loaded.bundle, dataset.demo) : null)
  const bundle = $derived(guarded?.bundle ?? null)
  const tz = $derived(contextZone(dataset.settings.timezone))
  const series = $derived(bundle && tz ? contextSeries(bundle, tz) : [])
  const choices = $derived(dayMetricChoices(dataset.registry))
  let localMetric = $state<{ from?: string; id: string } | null>(null)
  let selectedSeries = $state('')
  const defaultId = $derived(defaultDayMetric(choices))
  const toilet = $derived(choices.find(c => c.id === (localMetric && localMetric.from === query.m ? localMetric.id : query.m)) ??
    choices.find(c => c.id === defaultId))
  const context = $derived(series.find(m => m.key === selectedSeries) ?? series.find(m => m.id === 'weather.temperature') ?? series[0])
  const reason = $derived(loaded?.status === 'none' ? loaded.reason : '')
  const absent = $derived(reason === 'No context file was found.' || reason === 'The context file has no data in it.')
</script>

<div class="context">
  <header class="intro">
    <div><h1>Context</h1><p>Weather, sleep and activity alongside your daily toilet readings.</p>
      <p>This is exploratory viewing, not an analysis: two lines moving together on a chart is often chance or a shared third thing.</p>
    </div>
    <div class="zone"><span>Local day boundary</span><code>{tz ?? 'Timezone unavailable'}</code></div>
  </header>
  {#if !loaded}
    <p role="status" class="muted">Reading local context…</p>
  {:else}
    {#if guarded?.droppedSources.length}
      <p class="notice">Synthetic sources excluded from this personal dataset: {guarded.droppedSources.join(', ')}.</p>
    {/if}
    {#if !bundle}
      {#if absent}
        <EmptyState title="No context connectors configured" detail="Context connectors are optional and off by default. Run a connector to add its readings to this dashboard." />
      {:else if guarded}
        <EmptyState title="No compatible context sources" detail="The local bundle contains only synthetic sources." />
      {:else}
        <ErrorState title="Context bundle unavailable" detail={reason} retry={read} />
      {/if}
    {:else if !tz}
      <EmptyState title="Local day boundary unavailable" detail="The dataset does not supply a usable timezone for matching context readings to toilet days." />
    {:else if !context || !toilet}
      <EmptyState title="Nothing to compare yet" detail={!toilet ? 'This dataset has no trendable numeric day metric.' : 'No context readings could be assigned to a day in the dataset timezone.'} />
    {:else}
      <section class="selector" aria-label="Daily series selection">
        <div class="control"><label for="toilet-metric">Daily toilet metric</label>
          <select id="toilet-metric" value={toilet.id} onchange={e => localMetric = { from: query.m, id: e.currentTarget.value }}>
            {#each choices as c (c.id)}<option value={c.id}>{c.label}</option>{/each}
          </select>
        </div>
        <div class="control external"><label for="context-metric">Context metric</label>
          <select id="context-metric" value={context.key} onchange={e => selectedSeries = e.currentTarget.value}>
            {#each series as m (m.key)}<option value={m.key}>{m.label} ({m.source}, {m.unit})</option>{/each}
          </select>
        </div>
        <p>Sleep intervals use the wake day. Other intervals use their midpoint. Both charts share the same calendar window.</p>
      </section>
      <Comparison {dataset} {toilet} {context} />
    {/if}
    <Sources {bundle} />
  {/if}
</div>

<style>
  .context { display: grid; min-width: 0; gap: clamp(1rem,2.2vw,2rem); overflow-wrap: anywhere; }
  .intro { display: flex; align-items: end; justify-content: space-between; flex-wrap: wrap; gap: .8rem; }
  .intro p { margin-top: .55rem; color: var(--muted); }
  .zone { border-left: 2px solid var(--line); padding-left: .75rem; font-size: .77rem; }
  .zone span { display: block; color: var(--muted); }
  .selector { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); column-gap: var(--space); row-gap: 1rem; padding: var(--space); border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
  .control { display: grid; gap: .45rem; min-width: 0; }
  .control label { display: flex; align-items: center; gap: .55rem; font-size: .88rem; font-weight: 600; }
  .control label::before { display: block; content: ''; height: .55rem; width: .55rem; border-radius: 50%; background: var(--accent); }
  .external label::before { background: var(--derived); }
  select { width: 100%; min-width: 0; text-overflow: ellipsis; background: var(--raised); }
  .selector p { grid-column: 1/-1; padding-top: .7rem; border-top: 1px solid var(--line-soft); }
  .selector p,.notice { font-size: .82rem; color: var(--muted); }
  @media(max-width: 680px) { .selector { grid-template-columns: minmax(0,1fr); } }
</style>
