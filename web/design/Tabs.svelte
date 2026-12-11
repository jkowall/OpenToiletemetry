<script lang="ts">
  import type { Snippet } from 'svelte'
  import { nextTab, type Choice } from './controls.ts'
  let { label, options, value = $bindable(), children }: {
    label: string; options: Choice[]; value: string; children: Snippet<[string]>
  } = $props()
  const uid = $props.id()
  const index = $derived(Math.max(0, options.findIndex((option) => option.value === value)))
  let tabs: HTMLDivElement
  function handleKey(event: KeyboardEvent, i: number) {
    const target = nextTab(event.key, i, options.length)
    if (target === null) return
    event.preventDefault()
    value = options[target]!.value
    tabs.querySelectorAll('button')[target]?.focus()
  }
</script>
<div class="tabs" role="tablist" aria-label={label} bind:this={tabs}>
  {#each options as option, i (option.value)}
    <button type="button" role="tab" id={uid + '-tab-' + i} aria-selected={i === index} aria-controls={uid + '-panel'}
      tabindex={i === index ? 0 : -1} onkeydown={(e) => handleKey(e, i)} onclick={() => value = option.value}>{option.label}</button>
  {/each}
</div>
{#if options[index]}
  <div role="tabpanel" id={uid + '-panel'} aria-labelledby={uid + '-tab-' + index} tabindex="0">{@render children(options[index]!.value)}</div>
{/if}
<style>
  .tabs { display: flex; flex-wrap: wrap; gap: .3rem; border-bottom: 1px solid var(--line); margin-bottom: 1rem; }
  button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; color: var(--muted); }
  button[aria-selected=true] { border-color: var(--accent); color: var(--text); }
</style>
