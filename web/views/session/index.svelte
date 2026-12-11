<script lang="ts">
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { registryIndex } from '#source/ui-core/lib/shape.ts'
  import { sessionHref } from '#source/ui-core/lib/route.ts'
  import Duration from './Duration.svelte'
  import Replay from '../../replay/Replay.svelte'
  import RecordDetail from './RecordDetail.svelte'
  import AllMetrics from './AllMetrics.svelte'
  import { sessionStamp, sessionType } from './records.ts'

  let { dataset, id }: { dataset: DerivedDataset; id?: string } = $props()
  const index = $derived(dataset.sessions.findIndex(s => s.id === id))
  const session = $derived(dataset.sessions[index])
  const previous = $derived(index > 0 ? dataset.sessions[index - 1] : undefined)
  const next = $derived(index >= 0 ? dataset.sessions[index + 1] : undefined)
  const defs = $derived(registryIndex(dataset.registry))
</script>

{#if session}
  <div class="session">
    <header class="session-head">
      <div class="title">
        <h1>Session detail</h1>
        <nav aria-label="Neighbouring sessions">
          {#if previous}<a href={sessionHref(previous.id)}><span aria-hidden="true">←</span> Previous</a>{/if}
          {#if next}<a href={sessionHref(next.id)}>Next <span aria-hidden="true">→</span></a>{/if}
        </nav>
      </div>
      <div class="summary">
        <strong>{sessionType(session)}</strong>
        <time datetime={session.start}>{sessionStamp(session, dataset.settings.timezone)}</time>
        <span class="session-duration"><Duration {session} def={defs.get(M.sessionDuration)} /></span>
      </div>
      {#if session.lateUpdate}<p class="late">The record changed more than an hour after creation. The affected fields are unknown.</p>{/if}
    </header>

    {#key session.id}
      <Replay {dataset} {session} />
      <RecordDetail {session} {defs} timezone={dataset.settings.timezone} demo={dataset.demo === true} />
      <AllMetrics {session} {defs} />
    {/key}

    <details class="metadata">
      <summary>Session metadata</summary>
      <dl>
        <div><dt>ID</dt><dd><code>{session.id}</code></dd></div>
        <div><dt>Record type</dt><dd>{session.type}</dd></div>
        <div><dt>Local time zone</dt><dd>{dataset.settings.timezone}</dd></div>
        <div><dt>Inside the sleep window</dt><dd>{session.night ? 'Yes' : 'No'}</dd></div>
        {#if session.tags.length}<div><dt>Tags</dt><dd>{session.tags.join(', ')}</dd></div>{/if}
      </dl>
    </details>
  </div>
{:else}
  <h1>Session not found</h1>
  <p>This dataset contains no session matching this link.</p>
  <a href="#/">Back to overview</a>
{/if}

<style>
  .session { display: grid; min-width: 0; gap: clamp(1.15rem,2.3vw,2rem); }
  .session :global(.viewport) { width: 100%; }
  @media(max-width: 1600px) {
    .session :global(.visual.rail:not(:fullscreen, :popover-open)) { grid-template-areas: 'stage' 'transport' 'hud'; grid-template-columns: minmax(0, 1fr); }
    .session :global(.visual.rail:not(:fullscreen, :popover-open) .hud) { contain: none; border: 0; border-top: 1px solid var(--line); padding: 0 1rem; overflow: visible; }
    .session :global(.visual.rail:not(:fullscreen, :popover-open) .facts) { grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); }
  }
  h1,dl,dd { margin: 0; }
  .title,.summary,nav { display: flex; flex-wrap: wrap; align-items: center; }
  .title { justify-content: space-between; gap: .75rem; }
  nav { gap: .4rem; }
  nav a { display: inline-flex; gap: .45rem; align-items: center; min-height: 2.2rem; border: 1px solid var(--line); border-radius: var(--radius); color: var(--text); background: var(--surface); padding: .35rem .75rem; font-size: .82rem; text-decoration: none; }
  nav a:hover { border-color: var(--accent); }
  .summary { gap: .45rem 1rem; margin-top: .7rem; font-size: .9rem; }
  .summary time,.session-duration { font: .82rem var(--mono); color: var(--muted); }
  .session-duration { display: inline-flex; align-items: center; gap: .45rem; }
  .late { font-size: .85rem; margin: .65rem 0 0; color: var(--muted); }
  @media (max-width: 650px) {
    .session { row-gap: .6rem; }
    .title { gap: .3rem; }
    .title h1 { font-size: clamp(1.32rem, 6vw, 1.65rem); }
    nav { gap: .25rem; }
    nav a { gap: .2rem; padding-inline: .4rem; }
    .summary { margin-top: .25rem; gap: .14rem .65rem; }
  }
  @media (min-width: 781px) {
    .session { row-gap: .45rem; --replay-chrome: 14rem; }
    .session:has(.late) { --replay-chrome: 15.7rem; }
    .session-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: .35rem 1rem; }
    .title { display: contents; }
    .title h1 { font-size: clamp(1.55rem, 2.1vw, 2rem); }
    nav { grid-column: 3; grid-row: 1; }
    .summary { grid-column: 2; grid-row: 1; margin-top: 0; gap: .2rem .8rem; }
    .late { grid-column: 1 / -1; margin: 0; }
    .session :global(.visual:not(.expanded) .viewport) {
      height: min(72cqi, calc(100dvh - var(--replay-chrome)));
      min-height: min(26.25rem, 52dvh);
      max-height: none;
    }
  }
  .metadata { border-block-end: 1px solid var(--line); padding-bottom: .75rem; }
  .metadata summary { font-size: .85rem; color: var(--muted); cursor: pointer; }
  .metadata dl { display: grid; gap: .5rem; padding: 1rem 0 .25rem; }
  .metadata dl > div { display: grid; grid-template-columns: minmax(6rem,25%) minmax(0,1fr); gap: .75rem; font-size: .82rem; }
  .metadata dt { color: var(--muted); } .metadata dd { overflow-wrap: anywhere; }
</style>
