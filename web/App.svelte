<script lang="ts">
  import { onMount } from 'svelte'
  import { loadWebDataset, type DatasetResult } from './lib/dataset.ts'
  import { LOCKED_MESSAGE } from '#source/ui-core/lib/data.ts'
  import { route } from '#source/ui-core/lib/stores.ts'
  import { routes, routeTitle } from './routes.ts'
  import AppFrame from './design/AppFrame.svelte'
  import ErrorState from './design/ErrorState.svelte'
  import FirstRun from './views/firstrun/index.svelte'

  let result = $state.raw<DatasetResult | null>(null)
  let loading = $state(false)
  const lifetime = new AbortController()
  const dataset = $derived(result?.status === 'ready' ? result.dataset : null)
  const name = $derived($route.notFound === '/firstrun' ? 'firstrun' : $route.notFound === undefined ? $route.name : null)
  const view = $derived(dataset && name && name !== 'firstrun' && routes[name]())

  async function readDataset() {
    if (loading) return
    loading = true
    try {
      const next = await loadWebDataset(lifetime.signal)
      if (!lifetime.signal.aborted) result = next
    } finally {
      loading = false
    }
  }

  async function retrySetup() {
    await readDataset()
    if (name === 'firstrun' && result?.status === 'ready') location.hash = '/'
  }

  onMount(() => {
    void readDataset()
    return () => lifetime.abort()
  })
</script>
<svelte:head><title>{routeTitle(name)} · OpenToiletemetry</title></svelte:head>
<AppFrame {name} demo={dataset?.demo === true}>
  {#if name === null}
    <h1>Page not found</h1>
    <p><a href="#/">Go to Overview</a></p>
  {:else if result?.status === 'locked'}
    <h1>Open the server URL</h1>
    <p data-testid="locked-message">{LOCKED_MESSAGE}</p>
    <button type="button" disabled={loading} onclick={readDataset}>Check access again</button>
  {:else if result?.status === 'missing' || name === 'firstrun'}
    <FirstRun retry={retrySetup} {loading} />
  {:else if result?.status === 'failed'}
    <h1>No data yet</h1>
    <ErrorState title="Dataset unavailable" detail={result.detail} retry={readDataset} {loading} />
  {:else if dataset && view}
    {#if result?.status === 'ready' && result.notices.length}
      <div role="status" aria-label="Dataset notices">
        <ul>{#each result.notices as note}<li>{note}</li>{/each}</ul>
      </div>
    {/if}
    {#key name + '/' + ($route.id ?? '')}
      {#await view}<p class="muted" role="status">Opening view…</p>
      {:then loaded}
        <svelte:boundary>
          <loaded.default {dataset} id={$route.id} query={$route.query} />
          {#snippet failed(_error, reset)}
            <ErrorState title="View unavailable" detail="This view could not display the supplied data." retry={reset} />
          {/snippet}
        </svelte:boundary>
      {:catch}
        <ErrorState title="View unavailable" detail="The view could not be loaded. Reload the page to try again." />
      {/await}
    {/key}
  {:else}<p class="muted" role="status">Reading local dataset…</p>{/if}
</AppFrame>
