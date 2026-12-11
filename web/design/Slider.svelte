<script lang="ts">
  let { label, value = $bindable(), min = 0, max = 1, step = .01, format = String, disabled = false }: {
    label: string; value: number; min?: number; max?: number; step?: number; format?: (v: number) => string; disabled?: boolean
  } = $props()
  const id = $props.id()
</script>
<div class="slider">
  <label for={id}>{label}</label>
  <output for={id} aria-hidden="true">{format(value)}</output>
  <input {id} type="range" {min} {max} {step} {disabled} aria-valuetext={format(value)} bind:value />
</div>
<style>
  .slider { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: baseline; gap: .25rem .65rem; font-size: .85rem; }
  output { color: var(--muted); font-family: var(--mono); }
  input { grid-column: 1/-1; width: 100%; min-width: 0; margin: 0; }
</style>
