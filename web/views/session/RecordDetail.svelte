<script lang="ts">
  import type { DerivedSession, MetricDef } from '../../../src/contracts/derived.ts'
  import { M } from '../../../src/contracts/metric-ids.ts'
  import Panel from '../../design/Panel.svelte'
  import Value from '../../design/Value.svelte'
  import { bristolSourceText, NO_STOOL_OBSERVATION, observation, recordedStool, recordedVoid, scores, stoolFields, stoolObservation, voidFields, voidFlowNote, voidStamp } from './records.ts'

  let { session, defs, timezone, demo = false }: { session: DerivedSession; defs: Map<string, MetricDef>; timezone: string; demo?: boolean } = $props()
  // Release C3: name who supplied the Bristol type; a user entry is never a device reading.
  const bristolSource = $derived(typeof session.metrics[M.stoolBristol]?.v === 'number'
    ? bristolSourceText(session.metrics[M.stoolBristol], session.stool?.bristolSource) : null)
  // H1: only a stool session under the shared rule has a stool observation; a record that
  // holds only zero or timing rows is not shown as one.
  const stool = $derived(stoolObservation(session))
</script>

<section aria-labelledby="scores-title">
  <h2 id="scores-title">Scores</h2>
  <dl class="scores">
    {#each scores as [id, label] (id)}
      <div data-score={id}>
        <dt>{label}</dt>
        <dd><Value value={session.metrics[id]} def={defs.get(id)} kind="measured" />
          {#if id === M.stoolBristol && bristolSource}<span class="source" data-testid="bristol-source">{bristolSource}</span>{/if}</dd>
      </div>
    {/each}
  </dl>
</section>

<details class="record-detail">
  <summary>Record detail</summary>
  <div class="records">
<Panel title="Voids">
  {#each session.voids as v, index (v.key)}
    {@const stamp = voidStamp(session, v, timezone)}
    {@const color = v.colorHex && /^#[0-9a-f]{6}$/i.test(v.colorHex) ? v.colorHex : null}
    <article class="void">
      <header><h3>Void {index + 1}</h3>
        {#if stamp}<p>Recorded at <time datetime={v.t ?? undefined}>{stamp}</time></p>{/if}
      </header>
      <dl class="observations">
        {#each voidFields as field (field.id)}
          <div><dt>{field.label}</dt><dd><Value def={defs.get(field.id)} value={recordedVoid(v, field)} unit={field.unit} kind="measured" /></dd></div>
        {/each}
        <div><dt>Colour</dt><dd class="colour">
          {#if color}<span class="swatch" aria-hidden="true" style:background-color={color}></span>{/if}
          <Value value={observation(undefined, color)} kind="measured" />
        </dd></div>
      </dl>
      <p class="note">
        {voidFlowNote(session, v)}
        The optical osmolality unit is unverified.
      </p>
    </article>
  {:else}
    <p class="note">No voids recorded in this session.</p>
  {/each}
</Panel>

<Panel title="Stool record">
  {#if stool}
    {@const st = stool}
    <dl class="observations">
      <div><dt>Bristol type</dt><dd>
        <Value value={session.metrics[M.stoolBristol]} def={defs.get(M.stoolBristol)} kind="measured" />
        {#if bristolSource}<span class="source">{bristolSource}</span>{/if}
      </dd></div>
      {#each stoolFields as field (field.id)}
        <div><dt>{field.label}</dt><dd><Value def={defs.get(field.id)} value={recordedStool(session, st, field)} kind="measured" unit={field.unit} /></dd></div>
      {/each}
    </dl>
    {#if st.userFeatures.length || st.userSymptoms.length}
      <h3 class="entries">Your entries</h3>
      <ul>{#each [...st.userFeatures, ...st.userSymptoms] as entry}<li>{entry}</li>{/each}</ul>
    {/if}
  {:else}
    <p class="note">{NO_STOOL_OBSERVATION}</p>
  {/if}
</Panel>

  </div>
</details>

{#if Object.keys(session.insights).length}
  <Panel title={demo ? 'Synthetic example insights' : 'Insights from the app'}>
    <dl class="insights">
      {#each Object.entries(session.insights) as [key, text] (key)}
        <div><dt>{key.replaceAll('_', ' ')}</dt><dd>{text}</dd></div>
      {/each}
    </dl>
  </Panel>
{/if}

<style>
  .record-detail { border-block:1px solid var(--line); }
  .record-detail > summary { padding:.85rem .2rem; font-weight:600; }
  .records { display:grid; gap:1rem; padding-block-end:1rem; }
  h2,h3,p,dl,dd { margin: 0; }
  .scores { margin-top: .85rem; display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); border-block: 1px solid var(--line); }
  .scores :global(.amount) { font-size: 1.7rem; }
  .scores > div { padding: 1rem .9rem 1rem 0; }
  dt,.note,.source { color: var(--muted); font-size: .8rem; }
  dt { margin-bottom: .35rem; }
  dd,.note,.source { overflow-wrap: anywhere; }
  .observations { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,14rem),1fr)); gap: 1.15rem 1.5rem; }
  .void + .void { border-block-start: 1px solid var(--line); margin-top: 1.25rem; padding-top: 1.25rem; }
  .void header { display: flex; flex-wrap: wrap; align-items: baseline; gap: .6rem; margin-bottom: .9rem; }
  .void header p { font: .73rem var(--mono); color: var(--muted); }
  h3 { font-size: 1rem; }
  .note { line-height: 1.55; }
  .void .note { margin-top: 1.1rem; }
  .colour { display: flex; gap: .45rem; align-items: center; }
  .swatch { width: .95rem; height: .95rem; border-radius: 50%; box-shadow: inset 0 0 0 1px #8888; flex: none; }
  .entries { margin-top: 1.1rem; }
  .source { display: block; }
  .insights > div { display: grid; grid-template-columns: minmax(5rem,15%) minmax(0,1fr); gap: 1rem; padding-block: .5rem; }
  .insights dt { text-transform: capitalize; margin: 0; }
  .insights dd { font-size: .92rem; }
  @media(max-width: 900px) { .scores { grid-template-columns: repeat(2,minmax(0,1fr)); } }
  @media(max-width: 490px) { .scores { grid-template-columns: minmax(0,1fr); } .scores > div + div { border-top: 1px solid var(--line); } }
</style>
