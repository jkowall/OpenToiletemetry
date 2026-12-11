<script lang="ts">
  import { NON_AFFILIATION, WELLNESS_NOTE } from '../../src/contracts/legal.ts'
</script>
<footer>
  <span>{NON_AFFILIATION}</span>
  <span>{WELLNESS_NOTE}</span>
  <a href="./THIRD_PARTY_NOTICES.txt">Third-party notices</a>
</footer>
<style>
  footer { margin-top: clamp(2.2rem,5vw,5rem); padding: 1.1rem 0 1.8rem; border-top: 1px solid var(--line); font-size: .77rem; color: var(--muted); }
  span { display: block; }
</style>
