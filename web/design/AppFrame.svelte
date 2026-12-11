<script lang="ts">
  import type { Snippet } from 'svelte'
  import { onMount, tick } from 'svelte'
  import { navigation, routeTitle } from '../routes.ts'
  import type { RouteName } from '#source/ui-core/lib/route.ts'
  import Icon from './Icon.svelte'
  import DemoBanner from './DemoBanner.svelte'
  import Footer from './Footer.svelte'
  import ThemePicker from './ThemePicker.svelte'

  let { name, demo, children }: { name: RouteName | 'firstrun' | null; demo: boolean; children: Snippet } = $props()
  let menuOpen = $state(false)
  let main: HTMLElement
  let menuButton: HTMLButtonElement
  const mark = import.meta.env.BASE_URL + 'mark.svg'

  async function navigate() {
    menuOpen = false
    await tick()
    main?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }
  function dismiss(event: KeyboardEvent) {
    if (event.key === 'Escape' && menuOpen) {
      menuOpen = false
      menuButton?.focus()
    }
  }
  onMount(() => {
    window.addEventListener('hashchange', navigate)
    window.addEventListener('keydown', dismiss)
    return () => {
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('keydown', dismiss)
    }
  })
</script>
<a class="skip" href="#main" onclick={(e) => { e.preventDefault(); main.focus(); main.scrollIntoView() }}>Skip to content</a>
<div class="shell">
  <header class="rail">
    <div class="brand-line">
      <a class="brand" href="#/" aria-label="OpenToiletemetry overview">
        <img src={mark} alt="" width="34" height="34" />
        <span>OpenToiletemetry</span>
      </a>
      <button type="button" class="menu" aria-label="Navigation menu" aria-expanded={menuOpen} aria-controls="navigation" bind:this={menuButton} onclick={() => menuOpen = !menuOpen}>
        <Icon name={menuOpen ? 'close' : 'menu'} />
      </button>
    </div>
    <div class="nav-wrap" class:open={menuOpen}>
      <nav id="navigation" aria-label="Main">
        {#each navigation as group (group.label)}
          <div class="nav-group">
            <p>{group.label}</p>
            {#each group.links as link (link.name)}
              <a href={'#' + link.path} aria-current={name === link.name ? 'page' : undefined}
                onclick={() => { if (menuOpen && name === link.name) void navigate() }}>
                <Icon name={link.name} size={17} /><span>{link.label}</span>
              </a>
            {/each}
          </div>
        {/each}
      </nav>
      <div class="rail-foot"><Icon name="terminal" size={17} /><span>Local workspace</span></div>
    </div>
  </header>
  <div class="workspace" class:replay-page={name === 'session' || name === 'overview'}>
    <div class="toolbar">
      <div class="crumb"><span>Console</span><Icon name="chevron" size={12} /><strong>{routeTitle(name)}</strong></div>
      <ThemePicker />
    </div>
    <div class="content">
      {#if demo}<DemoBanner />{/if}
      <main id="main" tabindex="-1" bind:this={main}>{@render children()}</main>
      <Footer />
    </div>
  </div>
</div>
<style>
  .skip { position: fixed; z-index: 20; left: .75rem; top: -9rem; padding: .6rem 1rem; background: var(--text); color: var(--bg); }
  .skip:focus { top: .75rem; }
  .shell { display: grid; min-height: 100dvh; grid-template-columns: clamp(195px,16vw,236px) minmax(0,1fr); }
  .rail { position: sticky; top: 0; align-self: start; height: 100dvh; display: flex; flex-direction: column; background: var(--rail); border-right: 1px solid var(--line-soft); z-index: 3; }
  .brand-line { display: flex; align-items: center; min-height: 4.2rem; padding: .8rem 1rem; }
  .brand { display: flex; align-items: center; gap: .55rem; color: var(--text); text-decoration: none; font-size: clamp(.94rem,1.15vw,1.15rem); font-weight: 650; letter-spacing: -.045em; }
  .brand img { flex: none; }
  .menu { display: none; }
  .nav-wrap { display: flex; flex-direction: column; flex: 1; min-height: 0; }
  nav { overflow-y: auto; padding: 1rem .7rem 1rem; }
  .nav-group + .nav-group { margin-top: 1.4rem; }
  .nav-group p { color: var(--muted); font: 600 .65rem var(--mono); text-transform: uppercase; letter-spacing: .12em; padding: .45rem .8rem; }
  nav a { display: flex; align-items: center; gap: .7rem; padding: .47rem .8rem; min-height: 36px; margin: .13rem 0; border-radius: 5px; font-size: .87rem; color: var(--muted); text-decoration: none; }
  nav a:hover { background: var(--raised); color: var(--text); }
  nav a[aria-current=page] { color: var(--accent); background: var(--accent-soft); }
  .rail-foot { display: flex; align-items: center; gap: .65rem; color: var(--muted); margin: auto 1rem 0; padding: 1.2rem .35rem; border-top: 1px solid var(--line-soft); font: .72rem var(--mono); }
  .workspace { min-width: 0; }
  .toolbar { border-bottom: 1px solid var(--line-soft); display: flex; align-items: center; justify-content: space-between; padding: .55rem var(--space); min-height: 3.25rem; }
  .crumb { display: flex; gap: .6rem; align-items: center; color: var(--muted); font-size: .8rem; }
  .crumb strong { color: var(--text); font-weight: 500; }
  .content { width: 100%; max-width: 1720px; margin-inline: auto; padding: var(--space) var(--space) 0; }
  main { min-height: 56vh; min-width: 0; }
  .content :global(.demo-banner) { margin-bottom: clamp(1rem,1.8vw,1.7rem); }
  main:focus { outline: 0; }
  @media (min-width: 781px) {
    .replay-page .toolbar { min-height: 2.35rem; padding-block: .15rem; }
    .replay-page .content { padding-top: .5rem; }
    .replay-page .content :global(.demo-banner) { padding-block: .3rem; margin-bottom: .3rem; }
  }
  @media (forced-colors: active) {
    nav a[aria-current=page] { outline: 2px solid Highlight; outline-offset: -2px; text-decoration: underline; font-weight: 700; }
  }
  @media(max-width: 780px) {
    .shell { display: block; }
    .rail { height: auto; position: relative; border-right: 0; border-bottom: 1px solid var(--line-soft); }
    .brand-line { min-height: 3.7rem; justify-content: space-between; }
    .brand { font-size: 1.05rem; }
    .menu { display: grid; place-items: center; width: 38px; height: 38px; }
    .nav-wrap { display: none; }
    .nav-wrap.open { display: block; }
    nav { padding-top: 0; display: grid; gap: .35rem; grid-template-columns: repeat(3,minmax(0,1fr)); overflow: visible; }
    .nav-group + .nav-group { margin-top: 0; }
    nav a { padding: .5rem .35rem; font-size: .78rem; gap: .35rem; }
    nav a :global(svg) { flex: none; }
    .nav-group p { padding-left: .35rem; }
    .rail-foot { display: none; }
    .toolbar { min-height: 2.4rem; padding-block: .1rem; }
  }
  @media (max-width: 650px) {
    .shell:has(.replay-page) .brand-line { min-height: 3.15rem; padding-block: .35rem; }
    .replay-page .toolbar { position: absolute; z-index: 4; top: .32rem; right: 4.1rem; padding: 0; border: 0; }
    .replay-page .crumb { display: none; }
    .replay-page .content { padding-top: .45rem; }
    .replay-page .content :global(.demo-banner) { display: block; padding: .38rem .55rem; margin-bottom: .45rem; line-height: 1.35; }
    .replay-page .content :global(.demo-banner strong) { margin-inline-end: .4rem; }
  }
</style>
