<script lang="ts">
  import type { Choice } from './controls.ts'
  let { label, options, value = $bindable() }: { label: string; options: Choice[]; value: string } = $props()
  const id = $props.id()
</script>
<fieldset><legend>{label}</legend><div>
  {#each options as option (option.value)}
    <label><input type="radio" name={id} value={option.value} bind:group={value} /><span>{option.label}</span></label>
  {/each}
</div></fieldset>
<style>
  fieldset { min-width: 0; border: 0; padding: 0; margin: 0; }
  legend { padding: 0; margin-bottom: .3rem; font-size: .8rem; color: var(--muted); }
  div { display: inline-flex; flex-wrap: wrap; padding: 3px; gap: 2px; border: 1px solid var(--line); border-radius: 6px; }
  label { position: relative; }
  input { position: absolute; opacity: 0; pointer-events: none; }
  span { display: block; border-radius: 3px; padding: .35rem .55rem; cursor: pointer; font: .8rem var(--sans); }
  input:checked + span { background: var(--accent-soft); color: var(--accent); }
  input:focus-visible + span { outline: 2px solid var(--accent); }
  @media (forced-colors: active) {
    input:checked + span { outline: 1px solid Highlight; font-weight: 700; text-decoration: underline; }
    input:focus-visible + span { outline: 2px dashed Highlight; outline-offset: 1px; }
  }
</style>
