<script lang="ts">
  import { NON_AFFILIATION } from '../../../src/contracts/legal.ts'

  let { retry, loading }: { retry: () => void; loading: boolean } = $props()
</script>

<div class="setup">
  <h1>No data yet</h1>
  <p class="intro">This console reads <code>./data/derived.json</code> from its own server. Sync your sessions, run <code>opentoiletemetry serve</code> and open the URL it prints.</p>

  <p>{NON_AFFILIATION}</p>

  <section aria-labelledby="connect">
    <h2 id="connect">Load your sessions</h2>
    <ol>
      <li><strong>Configure your API token</strong><p>Follow the CLI instructions for storing your Throne Personal API token locally.</p><pre><code>node bin/opentoiletemetry.js token</code></pre></li>
      <li><strong>Sync the device history</strong><p>Sync writes the raw store and derives the dataset on your machine.</p><pre><code>node bin/opentoiletemetry.js sync</code></pre></li>
      <li><strong>Build the dashboard</strong><p>From the repository root, build the files the local server serves.</p><pre><code>npm run build:ui</code></pre></li>
      <li><strong>Start the web console</strong><p>Run this from the repository root. Open the URL it prints with the one-time access key.</p><pre><code>opentoiletemetry serve</code></pre></li>
    </ol>
  </section>

  <section class="demo-option" aria-labelledby="demo-option">
    <h2 id="demo-option">Explore the synthetic demo</h2>
    <p>After building the dashboard, start the bundled sessions and open the printed URL. The demo works without a device or token.</p>
    <pre><code>opentoiletemetry serve --demo</code></pre>
  </section>
  <button type="button" disabled={loading} onclick={retry}>Check for a dataset again</button>
</div>

<style>
  .setup { max-width: 52rem; }
  .intro { max-width: 60ch; font-size: 1.08rem; }
  p { color: var(--muted); }
  section { margin-block: 2.25rem; }
  h2 { margin-bottom: 1rem; }
  ol { padding-left: 1.75rem; }
  li { padding: 0 0 1.35rem .5rem; }
  li::marker { color: var(--accent); font: 600 .87rem var(--mono); }
  li > p, .demo-option p { margin: .35rem 0 .8rem; }
  pre { color: var(--text); background: var(--surface); border-inline-start: 2px solid var(--accent); padding: .8rem 1rem; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: .87rem/1.6 var(--mono); }
  .demo-option { border-block-start: 1px solid var(--line); padding-block-start: 1.5rem; }
</style>
