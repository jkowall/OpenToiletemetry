import { vitePreprocess } from '@sveltejs/vite-plugin-svelte'

/** Svelte 5 compiler config for the dashboard in web/. */
export default {
  preprocess: vitePreprocess(),
  compilerOptions: {
    runes: true,
  },
}
