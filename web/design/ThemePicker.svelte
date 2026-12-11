<script lang="ts">
  import { onMount } from 'svelte'
  import Icon from './Icon.svelte'
  type Mode = 'system' | 'dark' | 'light'
  let mode = $state<Mode>('system')
  let prefersLight = $state(false)
  onMount(() => {
    const mq = matchMedia('(prefers-color-scheme: light)')
    const sync = () => { prefersLight = mq.matches }
    sync()
    try {
      const saved = localStorage.getItem('otm-web-theme')
      if (saved === 'light' || saved === 'dark') mode = saved
    } catch { /* Storage is optional. */ }
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  })
  $effect(() => {
    document.documentElement.dataset.theme = mode === 'system' ? (prefersLight ? 'light' : 'dark') : mode
  })
  function saveMode(event: Event) {
    mode = (event.currentTarget as HTMLSelectElement).value as Mode
    try { localStorage.setItem('otm-web-theme', mode) } catch { /* Private browsing. */ }
  }
</script>
<label>
  <Icon name={mode} size={15} />
  <select aria-label="Appearance" value={mode} onchange={saveMode}>
    <option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option>
  </select>
</label>
<style>
  label { display: flex; align-items: center; gap: .3rem; padding: .1rem .4rem; color: var(--muted); }
  select { background: var(--rail); color: var(--muted); font-weight: 500; font-size: .8rem; border: 0; padding: .33rem 0; }
</style>
