<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { typedInputIds } from '#source/ui-core/replay/playground.ts'
  import Icon from '../../design/Icon.svelte'
  import ErrorState from '../../design/ErrorState.svelte'
  import { compileLab, editInput, presetInputs, PRESETS, previewTime, type EditInput, type LabInputs } from './lab.ts'
  import InputPanel from './InputPanel.svelte'
  import LabReplay from './LabReplay.svelte'

  let { dataset, query = {} }: { dataset: DerivedDataset; query?: Record<string,string> } = $props()
  const initial = presetInputs()
  let draft = $state.raw<LabInputs>(initial)
  let committed = $state.raw<LabInputs>(initial)
  // Sample the latest draft each interval. Continuous dragging updates the stage too.
  let timer: ReturnType<typeof setTimeout> | undefined
  const edit: EditInput = (key, value) => {
    const next = editInput(draft, key, value)
    if (next === draft) return
    draft = next
    timer ??= setTimeout(() => { committed = draft; timer = undefined }, 120)
  }
  function apply(preset = PRESETS[0]!) {
    if (draft.preset === preset.name) return
    clearTimeout(timer)
    timer = undefined
    committed = draft = presetInputs(preset)
  }
  function reset() { apply() }
  onDestroy(() => clearTimeout(timer))
  const result = $derived(compileLab(committed, dataset.registry))
  const editedIds = $derived(typedInputIds(committed.touched))
</script>

<div class="lab">
  <header><strong class="flag">MADE-UP INPUTS</strong><h1>What-if playground</h1>
    <p>Build an imaginary bathroom visit. Adjust the inputs, inspect the reconstruction and export the replay.</p>
  </header>
  <section aria-label="Made-up presets" class="presets">
    {#each PRESETS as preset (preset.name)}
      <button type="button" aria-pressed={draft.preset === preset.name} onclick={() => apply(preset)}>
        <Icon name={preset.icon} size={19}/><span><strong>{preset.name}</strong><small>{preset.detail}</small></span>
      </button>
    {/each}
  </section>
  {#snippet controls()}<InputPanel inputs={draft.inputs} {edit} {reset} />{/snippet}
  {#if result.ok}
    <LabReplay script={result.script} start={previewTime(result.script, committed.focus)} {editedIds}
      editing={draft !== committed} {query} {controls} />
  {:else}
    {@render controls()}
    <ErrorState title="Replay unavailable" detail={'These inputs could not be compiled. ' + result.error} retry={reset} />
  {/if}
</div>

<style>
  .lab { display:grid; gap:clamp(1rem,2vw,1.75rem); min-width:0; }
  .flag { display: inline-block; margin-bottom: .45rem; color: var(--accent); font: 650 .75rem var(--mono); letter-spacing: .07em; }
  header p { color:var(--muted); margin-top:.55rem; font-size:.94rem; }
  .presets { display:grid; gap:.5rem; grid-template-columns:repeat(4,minmax(0,1fr)); }
  .presets button { display:flex; min-width:0; align-items:center; gap:.7rem; padding:.8rem; text-align:left; border-radius:var(--radius); }
  .presets :global(svg) { flex-shrink:0; color:var(--muted); }
  .presets button[aria-pressed=true] :global(svg) { color:var(--accent); }
  strong,small { display:block; overflow-wrap:anywhere; }
  strong { font-size:.89rem; line-height:1.3; } small { color:var(--muted); font-size:.76rem; margin-top:.13rem; }
  @media(max-width:1100px) { .presets button { gap:.4rem; padding:.65rem; } }
  @media(max-width:940px) { .presets { grid-template-columns:repeat(2,minmax(0,1fr)); } }
  @media(max-width:430px) { .presets { gap:.35rem; } .presets button { padding:.55rem; align-items:baseline; } .presets :global(svg) { display:none; } small { font-size:.72rem; } }
</style>
